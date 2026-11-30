import { timingSafeEqual } from 'node:crypto';
import { Router, json, type Request, type Response } from 'express';
import {
  computeSecurityPosture,
  defaultSecurityBackupPolicy,
  validCleanupCategories,
  validSecurityBackupPolicy,
  type BackupRunRecord,
  type CleanupPreview,
  type SecurityAlertEvent,
  type SecurityBackupPolicy,
  type SecurityBackupState,
} from '../../../shared/securityBackup.js';
import { authenticatedClient } from '../auth/client.js';
import { fields, uuid } from '../team/validation.js';
import { errorResponse } from '../../errors.js';
import {
  getRecentSecurityEvents,
  payloadIntegrityShield,
  recordSecurityEvent,
} from '../../security/shield.js';
import {
  isBackupEncryptionConfigured,
  packBackupForDrive,
  type BackupSnapshotPayload,
} from './cryptoBackup.js';
import {
  deleteDriveBackupFile,
  ensureDriveBackupFolder,
  GoogleDriveError,
  inspectDriveConnection,
  uploadAndVerifyDriveBackup,
  verifyDriveFileHash,
} from './googleDrive.js';

export const securityBackupRouter = Router();

type AuthContext = NonNullable<Awaited<ReturnType<typeof authenticatedClient>>>;

type RawRpcState = {
  revision: number;
  observed_at: string;
  policy: SecurityBackupPolicy;
  usage: {
    customers: number;
    requests: number;
    files: number;
    declared_file_bytes: number;
    reclaimable_bytes: number;
  };
  alerts: SecurityAlertEvent[];
  backups: BackupRunRecord[];
  backups_total: number;
  cleanups: SecurityBackupState['cleanups'];
  cleanups_total: number;
  last_verified_backup: BackupRunRecord | null;
};

function driveTokenFromRequest(req: Request): string | null {
  const token = req.get('x-google-drive-token')?.trim();
  if (!token || token.length > 4096 || /\s/.test(token)) return null;
  return token;
}

function mapRpcError(res: Response, error: { code?: string; message?: string }, fallback: string) {
  const code = error.code ?? '';
  const statusMatch = /^PT(401|403|404|409|422)$/.exec(code);
  const status = statusMatch ? Number(statusMatch[1]) : 503;
  if (error.message?.includes('BACKUP_REQUIRED_BEFORE_CLEANUP')) {
    errorResponse(
      res,
      409,
      'BACKUP_REQUIRED_BEFORE_CLEANUP',
      'Execute ou confirme um backup verificado no Google Drive antes de limpar o servidor.',
    );
    return;
  }
  if (status === 409) {
    errorResponse(
      res,
      409,
      'SECURITY_BACKUP_CONFLICT',
      'A configuração mudou em outra sessão. Atualize e confira antes de salvar novamente.',
    );
    return;
  }
  if (status === 401 || status === 403) {
    errorResponse(res, status, `SECURITY_BACKUP_${status}`, 'Seu acesso não permite gerenciar segurança e backup.');
    return;
  }
  if (status === 404) {
    errorResponse(res, 404, 'SECURITY_BACKUP_NOT_FOUND', 'Registro de backup não encontrado.');
    return;
  }
  if (status === 422) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Confira os parâmetros informados.');
    return;
  }
  errorResponse(res, 503, 'SECURITY_BACKUP_UNAVAILABLE', fallback);
}

function enrichState(raw: RawRpcState): SecurityBackupState {
  const policy = validSecurityBackupPolicy(raw.policy)
    ? raw.policy
    : { ...defaultSecurityBackupPolicy };
  const encryptionKeyConfigured = isBackupEncryptionConfigured();
  const mergedAlerts = [...(raw.alerts ?? []), ...getRecentSecurityEvents(20)]
    .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
    .slice(0, 30);
  const recentCriticalAlerts = mergedAlerts.filter(
    a => a.severity === 'critical' && Date.now() - Date.parse(a.occurred_at) < 7 * 86_400_000,
  ).length;
  const lastVerifiedBackupAt =
    raw.last_verified_backup?.verified_at ?? raw.last_verified_backup?.created_at ?? null;

  const { score, checks } = computeSecurityPosture({
    policy,
    lastVerifiedBackupAt,
    encryptionKeyConfigured,
    reclaimableBytes: Number(raw.usage?.reclaimable_bytes ?? 0),
    recentCriticalAlerts,
  });

  return {
    revision: Number(raw.revision ?? 0),
    observed_at: raw.observed_at ?? new Date().toISOString(),
    policy,
    score,
    checks,
    usage: {
      customers: Number(raw.usage?.customers ?? 0),
      requests: Number(raw.usage?.requests ?? 0),
      files: Number(raw.usage?.files ?? 0),
      declared_file_bytes: Number(raw.usage?.declared_file_bytes ?? 0),
      reclaimable_bytes: Number(raw.usage?.reclaimable_bytes ?? 0),
      encryption_key_configured: encryptionKeyConfigured,
    },
    alerts: mergedAlerts,
    backups: raw.backups ?? [],
    backups_total: Number(raw.backups_total ?? raw.backups?.length ?? 0),
    cleanups: raw.cleanups ?? [],
    cleanups_total: Number(raw.cleanups_total ?? raw.cleanups?.length ?? 0),
    last_verified_backup: raw.last_verified_backup ?? null,
  };
}

function timingSafeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

// Vercel Cron / Scheduled health ping (verified strictly via server-side secret)
function handleScheduledCron(req: Request, res: Response) {
  // A Vercel envia `Authorization: Bearer ${CRON_SECRET}` nas próprias chamadas de cron, enquanto
  // SECURITY_BACKUP_CRON_SECRET é o segredo dedicado ao disparo manual. Aceita qualquer um dos dois
  // configurados; comparar só o primeiro definido rejeitaria o cron da Vercel quando os valores diferem.
  const expectedSecrets = [process.env.SECURITY_BACKUP_CRON_SECRET, process.env.CRON_SECRET]
    .map(value => value?.trim() ?? '')
    .filter(value => value.length > 0);
  const authHeader = req.get('authorization') ?? '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const authorized = expectedSecrets.map(secret => timingSafeSecretMatch(bearer, secret)).includes(true);
  if (!authorized) {
    errorResponse(res, 401, 'CRON_UNAUTHORIZED', 'Acesso não autorizado.');
    return;
  }
  recordSecurityEvent('info', 'backup', 'Verificação agendada da rotina de segurança e backup concluída.');
  res.json({
    data: {
      status: 'ok',
      checked_at: new Date().toISOString(),
      encryption_configured: isBackupEncryptionConfigured(),
    },
  });
}

securityBackupRouter.get('/cron/scheduled', handleScheduledCron);
securityBackupRouter.post('/cron/scheduled', handleScheduledCron);

securityBackupRouter.use(async (req, res, next) => {
  const auth = await authenticatedClient(req, res);
  if (auth) {
    res.locals.secBackupAuth = auth;
    next();
  }
});

securityBackupRouter.use(
  (req, res, next) => {
    if (!req.is('application/json')) {
      errorResponse(res, 415, 'SECURITY_BACKUP_MEDIA', 'Envie um corpo JSON.');
      return;
    }
    next();
  },
  json({ limit: '32kb' }),
  payloadIntegrityShield,
);

securityBackupRouter.post('/state', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (Object.keys(req.query).length || !fields(b, ['office_id']) || !uuid(b.office_id)) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Escritório inválido.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_state', {
      p_office_id: b.office_id,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível carregar o painel de segurança e backup.');
      return;
    }
    res.json({ data: enrichState(data as RawRpcState) });
  } catch {
    errorResponse(res, 503, 'SECURITY_BACKUP_UNAVAILABLE', 'Painel de segurança indisponível no momento.');
  }
});

securityBackupRouter.post('/policy', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'expected_revision', 'policy', 'key']) ||
    !uuid(b.office_id) ||
    !uuid(b.key) ||
    !Number.isSafeInteger(b.expected_revision) ||
    Number(b.expected_revision) < 0 ||
    !validSecurityBackupPolicy(b.policy)
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Confira os campos da política de segurança e backup.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_save_policy', {
      p_office_id: b.office_id,
      p_expected_revision: b.expected_revision,
      p_policy: b.policy,
      p_key: b.key,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível salvar a política de segurança.');
      return;
    }
    recordSecurityEvent('info', 'policy', 'Política de segurança e backup salva pelo super administrador.');
    res.json({ data: enrichState(data as RawRpcState) });
  } catch {
    errorResponse(res, 503, 'SECURITY_BACKUP_UNAVAILABLE', 'Serviço indisponível. Preserve os dados e tente novamente.');
  }
});

securityBackupRouter.post('/drive/status', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (Object.keys(req.query).length || !fields(b, ['office_id']) || !uuid(b.office_id)) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Escritório inválido.');
    return;
  }
  const driveToken = driveTokenFromRequest(req);
  if (!driveToken) {
    errorResponse(res, 401, 'DRIVE_NOT_CONNECTED', 'Conecte sua conta Google Drive para verificar a pasta de backups.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_state', { p_office_id: b.office_id });
    if (error) {
      mapRpcError(res, error, 'Não foi possível validar acesso ao escritório.');
      return;
    }
    const raw = data as RawRpcState;
    const status = await inspectDriveConnection(
      driveToken,
      raw.policy?.drive_folder_id ?? '',
      raw.policy?.drive_folder_name ?? defaultSecurityBackupPolicy.drive_folder_name,
    );
    res.json({ data: status });
  } catch (err) {
    if (err instanceof GoogleDriveError) {
      errorResponse(res, err.status, err.code, err.message);
      return;
    }
    errorResponse(res, 503, 'DRIVE_UNAVAILABLE', 'Não foi possível consultar o Google Drive no momento.');
  }
});

async function runFullDriveBackup(
  auth: AuthContext,
  officeId: string,
  driveToken: string,
  trigger: 'manual' | 'pre_cleanup',
): Promise<{
  run_id: string;
  drive_file_id: string;
  drive_file_name: string;
  sha256: string;
  verified: boolean;
  state: SecurityBackupState;
}> {
  const stateRes = await auth.client.rpc('security_backup_state', { p_office_id: officeId });
  if (stateRes.error) {
    throw stateRes.error;
  }
  const rawState = stateRes.data as RawRpcState;
  const policy = validSecurityBackupPolicy(rawState.policy)
    ? rawState.policy
    : { ...defaultSecurityBackupPolicy };

  const snapRes = await auth.client.rpc('security_backup_export_snapshot', { p_office_id: officeId });
  if (snapRes.error) {
    throw snapRes.error;
  }
  const snapshot = snapRes.data as BackupSnapshotPayload;
  const packed = packBackupForDrive(snapshot, policy.encrypt_backups);
  const folder = await ensureDriveBackupFolder(
    driveToken,
    policy.drive_folder_id,
    policy.drive_folder_name,
  );
  const uploaded = await uploadAndVerifyDriveBackup(
    driveToken,
    folder.id,
    packed.fileName,
    packed.mimeType,
    packed.buffer,
    packed.sha256,
  );

  const recordRes = await auth.client.rpc('security_backup_record_run', {
    p_office_id: officeId,
    p_trigger: trigger,
    p_status: uploaded.verified ? 'verified' : 'uploaded',
    p_drive_file_id: uploaded.fileId,
    p_drive_file_name: uploaded.fileName,
    p_drive_folder_id: folder.id,
    p_sha256: packed.sha256,
    p_plaintext_bytes: packed.plaintextBytes,
    p_stored_bytes: packed.storedBytes,
    p_encrypted: packed.encrypted,
    p_records_count: snapshot.summary.records_count,
    p_files_count: snapshot.summary.files_count,
    p_tables_included: snapshot.summary.tables_included,
    p_verified_at: uploaded.verified ? uploaded.verifiedAt : null,
    p_error_message: uploaded.verified ? null : 'Arquivo enviado, mas a verificação SHA-256 precisa ser repetida.',
  });
  if (recordRes.error) {
    throw recordRes.error;
  }
  const recorded = recordRes.data as { run_id: string; state: RawRpcState };
  recordSecurityEvent(
    uploaded.verified ? 'info' : 'warning',
    'backup',
    `Backup ${uploaded.fileName} enviado ao Google Drive (${uploaded.verified ? 'SHA-256 verificado' : 'verificação pendente'}).`,
  );
  return {
    run_id: recorded.run_id,
    drive_file_id: uploaded.fileId,
    drive_file_name: uploaded.fileName,
    sha256: packed.sha256,
    verified: uploaded.verified,
    state: enrichState(recorded.state),
  };
}

securityBackupRouter.post('/backup/run', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'trigger']) ||
    !uuid(b.office_id) ||
    !['manual', 'pre_cleanup'].includes(String(b.trigger))
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Parâmetros de backup inválidos.');
    return;
  }
  const driveToken = driveTokenFromRequest(req);
  if (!driveToken) {
    errorResponse(res, 401, 'DRIVE_NOT_CONNECTED', 'Conecte sua conta Google Drive antes de executar o backup.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const result = await runFullDriveBackup(
      auth,
      b.office_id as string,
      driveToken,
      b.trigger as 'manual' | 'pre_cleanup',
    );
    res.json({ data: result });
  } catch (err) {
    if (err instanceof GoogleDriveError) {
      errorResponse(res, err.status, err.code, err.message);
      return;
    }
    if (err && typeof err === 'object' && 'code' in err) {
      mapRpcError(res, err as { code?: string; message?: string }, 'Não foi possível gerar o backup.');
      return;
    }
    errorResponse(res, 503, 'BACKUP_FAILED', 'Não foi possível concluir o envio do backup ao Google Drive.');
  }
});

securityBackupRouter.post('/backup/verify', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'run_id', 'drive_file_id', 'expected_sha256']) ||
    !uuid(b.office_id) ||
    !uuid(b.run_id) ||
    typeof b.drive_file_id !== 'string' ||
    typeof b.expected_sha256 !== 'string'
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Dados inválidos para verificação do backup.');
    return;
  }
  const driveToken = driveTokenFromRequest(req);
  if (!driveToken) {
    errorResponse(res, 401, 'DRIVE_NOT_CONNECTED', 'Conecte sua conta Google Drive para verificar o arquivo.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const ok = await verifyDriveFileHash(driveToken, b.drive_file_id, b.expected_sha256);
    const { data, error } = await auth.client.rpc('security_backup_mark_verified', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
      p_ok: ok,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível atualizar o resultado da verificação.');
      return;
    }
    res.json({ data: { verified: ok, state: enrichState(data as RawRpcState) } });
  } catch (err) {
    if (err instanceof GoogleDriveError) {
      errorResponse(res, err.status, err.code, err.message);
      return;
    }
    errorResponse(res, 503, 'VERIFY_UNAVAILABLE', 'Não foi possível verificar o arquivo no Google Drive.');
  }
});

securityBackupRouter.post('/backup/delete', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'run_id', 'drive_file_id', 'confirmed']) ||
    !uuid(b.office_id) ||
    !uuid(b.run_id) ||
    typeof b.drive_file_id !== 'string' ||
    b.confirmed !== true
  ) {
    errorResponse(
      res,
      422,
      'DELETE_CONFIRMATION_REQUIRED',
      'A exclusão do arquivo no Google Drive exige confirmação explícita.',
    );
    return;
  }
  const driveToken = driveTokenFromRequest(req);
  if (!driveToken) {
    errorResponse(res, 401, 'DRIVE_NOT_CONNECTED', 'Conecte sua conta Google Drive antes de excluir o arquivo.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    await deleteDriveBackupFile(driveToken, b.drive_file_id);
    const { data, error } = await auth.client.rpc('security_backup_delete_record', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
    });
    if (error) {
      mapRpcError(res, error, 'Arquivo removido do Drive, mas o registro não pôde ser atualizado.');
      return;
    }
    res.json({ data: enrichState(data as RawRpcState) });
  } catch (err) {
    if (err instanceof GoogleDriveError) {
      errorResponse(res, err.status, err.code, err.message);
      return;
    }
    errorResponse(res, 503, 'DELETE_UNAVAILABLE', 'Não foi possível excluir o backup do Google Drive.');
  }
});

securityBackupRouter.post('/cleanup/preview', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const hasAge = 'min_age_days' in b && b.min_age_days !== undefined && b.min_age_days !== null;
  if (
    Object.keys(req.query).length ||
    !(fields(b, ['office_id']) || fields(b, ['office_id', 'min_age_days'])) ||
    !uuid(b.office_id) ||
    (hasAge && (!Number.isSafeInteger(b.min_age_days) || Number(b.min_age_days) < 30 || Number(b.min_age_days) > 365))
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Parâmetros inválidos para simulação de limpeza.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_cleanup_preview', {
      p_office_id: b.office_id,
      p_min_age_days: hasAge ? Number(b.min_age_days) : null,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível simular a limpeza do servidor.');
      return;
    }
    res.json({ data: data as CleanupPreview });
  } catch {
    errorResponse(res, 503, 'CLEANUP_PREVIEW_UNAVAILABLE', 'Simulação de limpeza indisponível no momento.');
  }
});

securityBackupRouter.post('/cleanup/execute', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'categories', 'min_age_days', 'create_backup_first', 'confirmed']) ||
    !uuid(b.office_id) ||
    !validCleanupCategories(b.categories) ||
    !Number.isSafeInteger(b.min_age_days) ||
    Number(b.min_age_days) < 30 ||
    Number(b.min_age_days) > 365 ||
    typeof b.create_backup_first !== 'boolean' ||
    b.confirmed !== true
  ) {
    errorResponse(res, 422, 'CLEANUP_CONFIRMATION_REQUIRED', 'Confirme explicitamente as categorias antes de limpar.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    let verifiedBackupId: string | null = null;
    if (b.create_backup_first) {
      const driveToken = driveTokenFromRequest(req);
      if (!driveToken) {
        errorResponse(
          res,
          401,
          'DRIVE_NOT_CONNECTED',
          'Conecte sua conta Google Drive para gerar o backup pré-limpeza obrigatório.',
        );
        return;
      }
      const backup = await runFullDriveBackup(auth, b.office_id as string, driveToken, 'pre_cleanup');
      if (!backup.verified) {
        errorResponse(
          res,
          409,
          'BACKUP_VERIFICATION_FAILED',
          'A limpeza foi bloqueada porque o backup no Google Drive não passou na verificação SHA-256.',
        );
        return;
      }
      verifiedBackupId = backup.run_id;
    }

    const { data, error } = await auth.client.rpc('security_backup_cleanup_execute', {
      p_office_id: b.office_id,
      p_categories: b.categories,
      p_min_age_days: Number(b.min_age_days),
      p_verified_backup_id: verifiedBackupId,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível concluir a limpeza segura.');
      return;
    }
    const result = data as {
      run_id: string;
      removed_items: number;
      freed_bytes: number;
      verified_backup_id: string | null;
      verified_backup_sha256: string | null;
      state: RawRpcState;
    };
    recordSecurityEvent(
      'info',
      'cleanup',
      `Limpeza segura concluída: ${result.removed_items} item(ns) removido(s) com dados importantes protegidos.`,
    );
    res.json({
      data: {
        run_id: result.run_id,
        removed_items: result.removed_items,
        freed_bytes: result.freed_bytes,
        verified_backup_id: result.verified_backup_id,
        verified_backup_sha256: result.verified_backup_sha256,
        state: enrichState(result.state),
      },
    });
  } catch (err) {
    if (err instanceof GoogleDriveError) {
      errorResponse(res, err.status, err.code, err.message);
      return;
    }
    if (err && typeof err === 'object' && 'code' in err) {
      mapRpcError(res, err as { code?: string; message?: string }, 'Não foi possível concluir a limpeza.');
      return;
    }
    errorResponse(res, 503, 'CLEANUP_UNAVAILABLE', 'Limpeza segura indisponível no momento.');
  }
});
