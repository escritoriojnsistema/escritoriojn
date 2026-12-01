import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { Router, json, type Request, type Response } from 'express';
import {
  computeSecurityPosture,
  defaultSecurityBackupPolicy,
  validCleanupCategories,
  validOptionalUuidArray,
  validSecurityBackupPolicy,
  type BackupRunRecord,
  type CleanupPreview,
  type SecurityAlertEvent,
  type SecurityBackupArchivedState,
  type SecurityBackupPolicy,
  type SecurityBackupState,
} from '../../../shared/securityBackup.js';
import { authenticatedClient } from '../auth/client.js';
import { fields, uuid } from '../team/validation.js';
import { errorResponse } from '../../errors.js';
import {
  clearRecentSecurityEvents,
  getRecentSecurityEvents,
  payloadIntegrityShield,
  recordSecurityEvent,
} from '../../security/shield.js';
import {
  isBackupEncryptionConfigured,
  packBackupForVault,
  packBackupWithPassword,
  unpackBackupFromVault,
  unpackBackupWithPassword,
  type BackupSnapshotPayload,
} from './cryptoBackup.js';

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
    vault_backup_bytes?: number;
    vault_backup_count?: number;
    reclaimable_bytes: number;
  };
  alerts: SecurityAlertEvent[];
  archived_events_count?: number;
  backups: BackupRunRecord[];
  backups_total: number;
  archived_backups_count?: number;
  cleanups: SecurityBackupState['cleanups'];
  cleanups_total: number;
  archived_cleanups_count?: number;
  last_verified_backup: BackupRunRecord | null;
};

type VaultArchiveRow = {
  run_id: string;
  file_name: string;
  sha256: string;
  encrypted: boolean;
  format: string;
  archive_base64: string;
  created_at: string;
};

const MAX_PASSWORD_FAILURES = 5;
const PASSWORD_LOCKOUT_MS = 15 * 60_000;
const passwordFailures = new Map<string, { count: number; resetAt: number }>();

function passwordRateKey(req: Request, userId: string): string {
  const fwd = req.get('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = fwd || req.ip || 'unknown';
  return `${userId}:${ip}`;
}

function checkPasswordLockout(key: string): boolean {
  const now = Date.now();
  const entry = passwordFailures.get(key);
  if (!entry) return false;
  if (now >= entry.resetAt) {
    passwordFailures.delete(key);
    return false;
  }
  return entry.count >= MAX_PASSWORD_FAILURES;
}

function registerPasswordFailure(key: string): number {
  const now = Date.now();
  const prev = passwordFailures.get(key);
  if (!prev || now >= prev.resetAt) {
    const next = { count: 1, resetAt: now + PASSWORD_LOCKOUT_MS };
    passwordFailures.set(key, next);
    return 1;
  }
  prev.count += 1;
  return prev.count;
}

function clearPasswordFailure(key: string): void {
  passwordFailures.delete(key);
}

/**
 * Verifies the Super Administrator's own Supabase login password using a completely
 * ephemeral, non-persisted Supabase Auth client so the caller's session is untouched.
 */
async function verifySuperAdminLoginPassword(
  auth: AuthContext,
  password: string,
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  if (!auth.email) {
    return {
      ok: false,
      status: 422,
      code: 'ADMIN_EMAIL_MISSING',
      message: 'Sua conta não possui e-mail de login configurado para confirmar a senha.',
    };
  }
  try {
    const verifier = createClient(auth.url, auth.key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: AbortSignal.any([
              AbortSignal.timeout(8000),
              ...(init?.signal ? [init.signal] : []),
            ]),
          }),
      },
    });
    const { data, error } = await verifier.auth.signInWithPassword({
      email: auth.email,
      password,
    });
    if (error) {
      const unavailable = !error.status || error.status >= 500;
      if (unavailable) {
        return {
          ok: false,
          status: 503,
          code: 'AUTH_VERIFY_UNAVAILABLE',
          message: 'Não foi possível confirmar sua senha agora. Tente novamente.',
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_ADMIN_PASSWORD',
        message: 'Senha incorreta. Informe a mesma senha de login do super administrador.',
      };
    }
    if (!data.user || data.user.id !== auth.userId) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_ADMIN_PASSWORD',
        message: 'Senha incorreta. Informe a mesma senha de login do super administrador.',
      };
    }
    // Discard ephemeral verification session cleanly without affecting caller's JWT
    if (data.session?.access_token) {
      await verifier.auth.signOut({ scope: 'local' }).catch(() => undefined);
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_VERIFY_UNAVAILABLE',
      message: 'Não foi possível confirmar sua senha agora. Tente novamente.',
    };
  }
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
      'Gere ou confirme um backup verificado no cofre do banco de dados antes de limpar o sistema.',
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
    errorResponse(
      res,
      status,
      `SECURITY_BACKUP_${status}`,
      'Seu acesso não permite gerenciar segurança e backup.',
    );
    return;
  }
  if (status === 404) {
    errorResponse(res, 404, 'SECURITY_BACKUP_NOT_FOUND', 'Cópia de backup não encontrada no cofre do banco.');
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
      vault_backup_bytes: Number(raw.usage?.vault_backup_bytes ?? 0),
      vault_backup_count: Number(raw.usage?.vault_backup_count ?? 0),
      reclaimable_bytes: Number(raw.usage?.reclaimable_bytes ?? 0),
      encryption_key_configured: encryptionKeyConfigured,
    },
    alerts: mergedAlerts,
    archived_events_count: Number(raw.archived_events_count ?? 0),
    backups: raw.backups ?? [],
    backups_total: Number(raw.backups_total ?? raw.backups?.length ?? 0),
    archived_backups_count: Number(raw.archived_backups_count ?? 0),
    cleanups: raw.cleanups ?? [],
    cleanups_total: Number(raw.cleanups_total ?? raw.cleanups?.length ?? 0),
    archived_cleanups_count: Number(raw.archived_cleanups_count ?? 0),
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
  const expected =
    process.env.SECURITY_BACKUP_CRON_SECRET?.trim() ||
    process.env.CRON_SECRET?.trim() ||
    '';
  const authHeader = req.get('authorization') ?? '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!expected || !timingSafeSecretMatch(bearer, expected)) {
    errorResponse(res, 401, 'CRON_UNAUTHORIZED', 'Acesso não autorizado.');
    return;
  }
  recordSecurityEvent('info', 'backup', 'Verificação agendada da rotina de segurança e cofre do banco concluída.');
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

// Route with larger JSON body limit strictly for verifying an exported .jnbak file
securityBackupRouter.post(
  '/backup/verify-export',
  (req, res, next) => {
    if (!req.is('application/json')) {
      errorResponse(res, 415, 'SECURITY_BACKUP_MEDIA', 'Envie um corpo JSON.');
      return;
    }
    next();
  },
  json({ limit: '12mb' }),
  payloadIntegrityShield,
  async (req, res) => {
    const b = req.body as Record<string, unknown>;
    if (
      Object.keys(req.query).length ||
      !fields(b, ['office_id', 'password', 'archive_base64']) ||
      !uuid(b.office_id) ||
      typeof b.password !== 'string' ||
      b.password.length < 1 ||
      b.password.length > 256 ||
      typeof b.archive_base64 !== 'string' ||
      b.archive_base64.length < 32
    ) {
      errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Selecione um arquivo .jnbak e informe a senha.');
      return;
    }
    const auth = res.locals.secBackupAuth as AuthContext;
    try {
      // Confirm caller is authorized Super Admin for this office
      const { error } = await auth.client.rpc('security_backup_state', { p_office_id: b.office_id });
      if (error) {
        mapRpcError(res, error, 'Seu acesso não permite validar arquivos de backup.');
        return;
      }
      const rawBuffer = Buffer.from(b.archive_base64, 'base64');
      const { snapshot, sha256 } = unpackBackupWithPassword(rawBuffer, b.password);
      res.json({
        data: {
          valid: true,
          office_name: snapshot.office_name,
          exported_at: snapshot.exported_at,
          sha256,
          records_count: snapshot.summary.records_count,
          files_count: snapshot.summary.files_count,
          tables_included: snapshot.summary.tables_included,
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'BACKUP_WRONG_PASSWORD') {
        errorResponse(
          res,
          401,
          'BACKUP_WRONG_PASSWORD',
          'Senha incorreta para este arquivo de backup ou arquivo corrompido.',
        );
        return;
      }
      if (
        err instanceof Error &&
        ['BACKUP_INVALID_FORMAT', 'BACKUP_INNER_HASH_MISMATCH', 'BACKUP_HASH_MISMATCH'].includes(
          err.message,
        )
      ) {
        errorResponse(
          res,
          422,
          'BACKUP_INVALID_FILE',
          'O arquivo selecionado não é um backup protegido válido do Escritório JN.',
        );
        return;
      }
      errorResponse(res, 503, 'VERIFY_EXPORT_FAILED', 'Não foi possível validar o arquivo de backup.');
    }
  },
);

type RestoreBody = {
  office_id: string;
  password: string;
  archive_base64: string;
  confirmed?: boolean;
};

function readRestoreBody(
  req: Request,
  res: Response,
  options: { requireConfirmed: boolean },
): RestoreBody | null {
  const b = req.body as Record<string, unknown>;
  const allowedFields = options.requireConfirmed
    ? ['office_id', 'password', 'archive_base64', 'confirmed']
    : ['office_id', 'password', 'archive_base64'];
  if (
    Object.keys(req.query).length ||
    !fields(b, allowedFields) ||
    !uuid(b.office_id) ||
    typeof b.password !== 'string' ||
    b.password.length < 4 ||
    b.password.length > 256 ||
    typeof b.archive_base64 !== 'string' ||
    b.archive_base64.length < 32 ||
    (options.requireConfirmed && b.confirmed !== true)
  ) {
    errorResponse(
      res,
      422,
      'SECURITY_BACKUP_VALIDATION',
      options.requireConfirmed
        ? 'Selecione o arquivo .jnbak, informe a senha e confirme a restauração.'
        : 'Selecione o arquivo .jnbak e informe a senha usada na exportação.',
    );
    return null;
  }
  return b as RestoreBody;
}

function restoreFailure(res: Response, err: unknown) {
  if (err instanceof Error && err.message === 'BACKUP_WRONG_PASSWORD') {
    errorResponse(res, 401, 'BACKUP_WRONG_PASSWORD', 'Senha incorreta para este arquivo de backup.');
    return;
  }
  if (
    err instanceof Error &&
    ['BACKUP_INVALID_FORMAT', 'BACKUP_INNER_HASH_MISMATCH', 'BACKUP_HASH_MISMATCH'].includes(
      err.message,
    )
  ) {
    errorResponse(
      res,
      422,
      'BACKUP_INVALID_FILE',
      'O arquivo selecionado não é um backup protegido válido do Escritório JN.',
    );
    return;
  }
  if (err && typeof err === 'object' && 'code' in err) {
    const rpcError = err as { code?: string; message?: string };
    if (rpcError.message?.includes('PRE_RESTORE_BACKUP_REQUIRED')) {
      errorResponse(
        res,
        409,
        'PRE_RESTORE_BACKUP_REQUIRED',
        'Não foi possível gravar a cópia de segurança do estado atual antes de restaurar. Tente novamente.',
      );
      return;
    }
    if (rpcError.message?.includes('RESTORE_IN_PROGRESS')) {
      errorResponse(
        res,
        409,
        'RESTORE_IN_PROGRESS',
        'Outra restauração está em andamento para este escritório. Aguarde alguns instantes.',
      );
      return;
    }
    if (rpcError.message?.includes('RESTORE_SCOPE_MISMATCH')) {
      errorResponse(
        res,
        422,
        'RESTORE_SCOPE_MISMATCH',
        'O arquivo contém registros de outro escritório. A restauração foi cancelada sem alterar dados.',
      );
      return;
    }
    mapRpcError(res, rpcError, 'Não foi possível restaurar o banco a partir do arquivo.');
    return;
  }
  errorResponse(res, 503, 'RESTORE_FAILED', 'Não foi possível restaurar o banco a partir do arquivo.');
}

// Restore routes accept a larger body because they receive the encrypted .jnbak file
securityBackupRouter.post(
  '/backup/restore/preview',
  (req, res, next) => {
    if (!req.is('application/json')) {
      errorResponse(res, 415, 'SECURITY_BACKUP_MEDIA', 'Envie um corpo JSON.');
      return;
    }
    next();
  },
  json({ limit: '32mb' }),
  payloadIntegrityShield,
  async (req, res) => {
    const body = readRestoreBody(req, res, { requireConfirmed: false });
    if (!body) return;
    const auth = res.locals.secBackupAuth as AuthContext;
    const rateKey = passwordRateKey(req, auth.userId);
    if (checkPasswordLockout(rateKey)) {
      errorResponse(
        res,
        429,
        'ADMIN_PASSWORD_LOCKED',
        'Muitas tentativas incorretas de senha. Aguarde 15 minutos antes de tentar novamente.',
      );
      return;
    }
    try {
      const rawBuffer = Buffer.from(body.archive_base64, 'base64');
      const { snapshot, sha256 } = unpackBackupWithPassword(rawBuffer, body.password);
      if (snapshot.office_id !== body.office_id) {
        errorResponse(
          res,
          422,
          'BACKUP_OFFICE_MISMATCH',
          'Este arquivo pertence a outro escritório e não pode ser restaurado aqui.',
        );
        return;
      }
      clearPasswordFailure(rateKey);
      const normalized = normalizeRestoreSnapshot(snapshot);
      const { data, error } = await auth.client.rpc('security_backup_restore_preview', {
        p_office_id: body.office_id,
        p_snapshot: normalized,
      });
      if (error) {
        mapRpcError(res, error, 'Não foi possível conferir o arquivo de restauração.');
        return;
      }
      res.json({
        data: {
          sha256,
          office_name: normalized.office_name,
          exported_at: normalized.exported_at,
          records_count: normalized.summary.records_count,
          files_count: normalized.summary.files_count,
          tables_included: normalized.summary.tables_included ?? [],
          storage_objects_included: normalized.summary.storage_objects_included === true,
          preview: data,
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'BACKUP_WRONG_PASSWORD') {
        const failures = registerPasswordFailure(rateKey);
        try {
          await auth.client.rpc('security_backup_log_event', {
            p_office_id: body.office_id,
            p_severity: failures >= 3 ? 'critical' : 'warning',
            p_category: 'auth',
            p_summary: `Prévia de restauração bloqueada: senha incorreta do arquivo (${failures}/${MAX_PASSWORD_FAILURES}).`,
          });
        } catch {
          // Non-blocking audit persistence
        }
      }
      restoreFailure(res, err);
    }
  },
);

securityBackupRouter.post(
  '/backup/restore',
  (req, res, next) => {
    if (!req.is('application/json')) {
      errorResponse(res, 415, 'SECURITY_BACKUP_MEDIA', 'Envie um corpo JSON.');
      return;
    }
    next();
  },
  json({ limit: '32mb' }),
  payloadIntegrityShield,
  async (req, res) => {
    const body = readRestoreBody(req, res, { requireConfirmed: true });
    if (!body) return;
    const auth = res.locals.secBackupAuth as AuthContext;
    const rateKey = passwordRateKey(req, auth.userId);
    if (checkPasswordLockout(rateKey)) {
      errorResponse(
        res,
        429,
        'ADMIN_PASSWORD_LOCKED',
        'Muitas tentativas incorretas de senha. Aguarde 15 minutos antes de tentar novamente.',
      );
      return;
    }
    try {
      const rawBuffer = Buffer.from(body.archive_base64, 'base64');
      const { snapshot, sha256 } = unpackBackupWithPassword(rawBuffer, body.password);
      if (snapshot.office_id !== body.office_id) {
        errorResponse(
          res,
          422,
          'BACKUP_OFFICE_MISMATCH',
          'Este arquivo pertence a outro escritório e não pode ser restaurado aqui.',
        );
        return;
      }
      clearPasswordFailure(rateKey);
      const normalized = normalizeRestoreSnapshot(snapshot);

      // Snapshot of the current state is stored in the vault before any destructive step
      const preRestore = await runDatabaseVaultBackup(auth, body.office_id, 'pre_restore');

      const { data, error } = await auth.client.rpc('security_backup_restore_snapshot', {
        p_office_id: body.office_id,
        p_snapshot: normalized,
        p_source_sha256: sha256,
        p_pre_restore_backup_id: preRestore.run_id,
      });
      if (error) {
        restoreFailure(res, error);
        return;
      }
      const result = data as {
        run_id: string;
        tables_restored: number;
        rows_deleted: number;
        rows_inserted: number;
        skipped_tables: string[];
        ignored_tables: string[];
        pre_restore_backup_id: string;
        state: RawRpcState;
      };
      recordSecurityEvent(
        'warning',
        'backup',
        `Banco de dados restaurado a partir do arquivo protegido: ${result.rows_inserted} registro(s) recuperado(s) em ${result.tables_restored} tabela(s).`,
      );
      res.json({
        data: {
          run_id: result.run_id,
          tables_restored: result.tables_restored,
          rows_deleted: result.rows_deleted,
          rows_inserted: result.rows_inserted,
          skipped_tables: result.skipped_tables ?? [],
          ignored_tables: result.ignored_tables ?? [],
          pre_restore_backup_id: result.pre_restore_backup_id,
          pre_restore_file_name: preRestore.file_name,
          state: enrichState(result.state),
        },
      });
    } catch (err) {
      restoreFailure(res, err);
    }
  },
);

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
    res.json({ data: enrichState(data as RawRpcState) });
  } catch {
    errorResponse(res, 503, 'SECURITY_BACKUP_UNAVAILABLE', 'Serviço indisponível. Preserve os dados e tente novamente.');
  }
});

const LEGACY_SNAPSHOT_TABLE_MAP: Record<string, string> = {
  customers: 'public.customers',
  services: 'public.services',
  requests: 'public.requests',
  files_manifest: 'public.files',
  charges: 'private.charges',
  cash_sessions: 'private.cash_sessions',
  request_archives: 'private.request_archives',
};

/**
 * Normalizes a legacy version-1 snapshot (7 tables, no schema prefix) into the version-2
 * layout used by the full restore engine, so arquivos .jnbak exportados antes da
 * migração continue restauráveis.
 */
function normalizeRestoreSnapshot(snapshot: BackupSnapshotPayload): BackupSnapshotPayload {
  if (snapshot.version === 2) return snapshot;
  const tables: Record<string, unknown[]> = {};
  for (const [legacyKey, target] of Object.entries(LEGACY_SNAPSHOT_TABLE_MAP)) {
    const rows = (snapshot.tables ?? {})[legacyKey];
    if (Array.isArray(rows)) tables[target] = rows;
  }
  return {
    ...snapshot,
    version: 2,
    tables,
    summary: { ...snapshot.summary, tables_count: Object.keys(tables).length },
  };
}

async function runDatabaseVaultBackup(
  auth: AuthContext,
  officeId: string,
  trigger: 'manual' | 'pre_cleanup' | 'pre_restore',
): Promise<{
  run_id: string;
  file_name: string;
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
  const packed = packBackupForVault(snapshot, policy.encrypt_backups);

  // Immediate round-trip integrity check before storing in DB vault
  unpackBackupFromVault(packed.buffer, packed.sha256);

  const storeRes = await auth.client.rpc('security_backup_store_db_backup', {
    p_office_id: officeId,
    p_trigger: trigger,
    p_file_name: packed.fileName,
    p_format: packed.format,
    p_archive_base64: packed.buffer.toString('base64'),
    p_sha256: packed.sha256,
    p_plaintext_bytes: packed.plaintextBytes,
    p_stored_bytes: packed.storedBytes,
    p_encrypted: packed.encrypted,
    p_records_count: snapshot.summary.records_count,
    p_files_count: snapshot.summary.files_count,
    p_tables_included: snapshot.summary.tables_included,
  });
  if (storeRes.error) {
    throw storeRes.error;
  }
  const stored = storeRes.data as { run_id: string; state: RawRpcState };
  return {
    run_id: stored.run_id,
    file_name: packed.fileName,
    sha256: packed.sha256,
    verified: true,
    state: enrichState(stored.state),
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
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const result = await runDatabaseVaultBackup(
      auth,
      b.office_id as string,
      b.trigger as 'manual' | 'pre_cleanup',
    );
    res.json({ data: result });
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) {
      mapRpcError(res, err as { code?: string; message?: string }, 'Não foi possível gerar o backup no banco.');
      return;
    }
    errorResponse(res, 503, 'BACKUP_FAILED', 'Não foi possível gravar o backup no cofre do banco de dados.');
  }
});

securityBackupRouter.post('/backup/verify', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'run_id']) ||
    !uuid(b.office_id) ||
    !uuid(b.run_id)
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Dados inválidos para verificação do backup.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const vaultRes = await auth.client.rpc('security_backup_get_vault_archive', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
    });
    if (vaultRes.error) {
      mapRpcError(res, vaultRes.error, 'Não foi possível carregar o backup do cofre.');
      return;
    }
    const row = vaultRes.data as VaultArchiveRow;
    let ok = false;
    let recordsCount = 0;
    let filesCount = 0;
    try {
      const buf = Buffer.from(row.archive_base64, 'base64');
      const snap = unpackBackupFromVault(buf, row.sha256);
      recordsCount = snap.summary.records_count;
      filesCount = snap.summary.files_count;
      ok = true;
    } catch {
      ok = false;
    }

    const { data, error } = await auth.client.rpc('security_backup_mark_verified', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
      p_ok: ok,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível atualizar o resultado da verificação.');
      return;
    }
    res.json({
      data: {
        verified: ok,
        records_count: recordsCount,
        files_count: filesCount,
        state: enrichState(data as RawRpcState),
      },
    });
  } catch {
    errorResponse(res, 503, 'VERIFY_UNAVAILABLE', 'Não foi possível verificar o backup no cofre do banco.');
  }
});

securityBackupRouter.post('/backup/export', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const hasFolder = 'folder_label' in b && b.folder_label !== undefined && b.folder_label !== null;
  if (
    Object.keys(req.query).length ||
    !(fields(b, ['office_id', 'run_id', 'password']) || fields(b, ['office_id', 'run_id', 'password', 'folder_label'])) ||
    !uuid(b.office_id) ||
    !uuid(b.run_id) ||
    typeof b.password !== 'string' ||
    b.password.length < 4 ||
    b.password.length > 256 ||
    (hasFolder && (typeof b.folder_label !== 'string' || b.folder_label.length > 80))
  ) {
    errorResponse(
      res,
      422,
      'SECURITY_BACKUP_VALIDATION',
      'Informe sua senha de login do super administrador para exportar o backup protegido.',
    );
    return;
  }

  const auth = res.locals.secBackupAuth as AuthContext;
  const rateKey = passwordRateKey(req, auth.userId);
  if (checkPasswordLockout(rateKey)) {
    errorResponse(
      res,
      429,
      'ADMIN_PASSWORD_LOCKED',
      'Muitas tentativas incorretas de senha. Aguarde 15 minutos antes de tentar exportar novamente.',
    );
    return;
  }

  try {
    // 1. Verify Super Admin authorization & fetch vault copy first
    const vaultRes = await auth.client.rpc('security_backup_get_vault_archive', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
    });
    if (vaultRes.error) {
      mapRpcError(res, vaultRes.error, 'Não foi possível acessar a cópia de backup no cofre.');
      return;
    }
    const row = vaultRes.data as VaultArchiveRow;

    // 2. Re-authenticate using the Super Administrator's exact Supabase login password
    const pwdCheck = await verifySuperAdminLoginPassword(auth, b.password);
    if (!pwdCheck.ok) {
      if (pwdCheck.status === 401) {
        const failures = registerPasswordFailure(rateKey);
        recordSecurityEvent(
          failures >= 3 ? 'critical' : 'warning',
          'auth',
          `Tentativa de exportação de backup bloqueada por senha incorreta do super administrador (${failures}/${MAX_PASSWORD_FAILURES}).`,
        );
        try {
          await auth.client.rpc('security_backup_log_event', {
            p_office_id: b.office_id,
            p_severity: failures >= 3 ? 'critical' : 'warning',
            p_category: 'auth',
            p_summary: `Exportação de backup bloqueada: senha de login do super administrador incorreta (${failures}/${MAX_PASSWORD_FAILURES}).`,
          });
        } catch {
          // Non-blocking audit persistence
        }
      }
      errorResponse(res, pwdCheck.status, pwdCheck.code, pwdCheck.message);
      return;
    }
    clearPasswordFailure(rateKey);

    // 3. Unpack verified DB vault backup & re-encrypt with the Super Admin's login password
    const vaultBuf = Buffer.from(row.archive_base64, 'base64');
    const snapshot = unpackBackupFromVault(vaultBuf, row.sha256);
    const exported = packBackupWithPassword(snapshot, b.password);

    const folderLabel = hasFolder ? String(b.folder_label).trim() : null;
    const recRes = await auth.client.rpc('security_backup_record_export', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
      p_folder_label: folderLabel,
    });
    if (recRes.error) {
      mapRpcError(res, recRes.error, 'Backup cifrado, mas não foi possível registrar a auditoria da exportação.');
      return;
    }

    res.json({
      data: {
        file_name: exported.fileName,
        sha256: exported.sha256,
        plaintext_bytes: exported.plaintextBytes,
        stored_bytes: exported.storedBytes,
        records_count: snapshot.summary.records_count,
        files_count: snapshot.summary.files_count,
        storage_objects_included: snapshot.summary.storage_objects_included === true,
        exported_at: snapshot.exported_at,
        archive_base64: exported.buffer.toString('base64'),
        readme_text: exported.readmeText,
        state: enrichState(recRes.data as RawRpcState),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'BACKUP_KEY_MISSING') {
      errorResponse(
        res,
        503,
        'BACKUP_KEY_MISSING',
        'A chave de criptografia do servidor não está configurada para abrir esta cópia cifrada.',
      );
      return;
    }
    errorResponse(res, 503, 'BACKUP_EXPORT_FAILED', 'Não foi possível preparar o backup protegido por senha.');
  }
});

securityBackupRouter.post('/backup/delete', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (
    Object.keys(req.query).length ||
    !fields(b, ['office_id', 'run_id', 'confirmed']) ||
    !uuid(b.office_id) ||
    !uuid(b.run_id) ||
    b.confirmed !== true
  ) {
    errorResponse(
      res,
      422,
      'DELETE_CONFIRMATION_REQUIRED',
      'A exclusão da cópia no cofre do banco exige confirmação explícita.',
    );
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_delete_record', {
      p_office_id: b.office_id,
      p_run_id: b.run_id,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível excluir a cópia de backup do cofre.');
      return;
    }
    res.json({ data: enrichState(data as RawRpcState) });
  } catch {
    errorResponse(res, 503, 'DELETE_UNAVAILABLE', 'Não foi possível excluir a cópia de backup no momento.');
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
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Parâmetros inválidos para consultar os itens elegíveis.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_cleanup_preview', {
      p_office_id: b.office_id,
      p_min_age_days: hasAge ? Number(b.min_age_days) : null,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível consultar os itens elegíveis para limpeza.');
      return;
    }
    res.json({ data: data as CleanupPreview });
  } catch {
    errorResponse(res, 503, 'CLEANUP_PREVIEW_UNAVAILABLE', 'Consulta de limpeza indisponível no momento.');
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
      const backup = await runDatabaseVaultBackup(auth, b.office_id as string, 'pre_cleanup');
      if (!backup.verified) {
        errorResponse(
          res,
          409,
          'BACKUP_VERIFICATION_FAILED',
          'A limpeza foi bloqueada porque o backup no banco não passou na verificação SHA-256.',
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
      mapRpcError(res, error, 'Não foi possível concluir a limpeza do banco.');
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
    if (err && typeof err === 'object' && 'code' in err) {
      mapRpcError(res, err as { code?: string; message?: string }, 'Não foi possível concluir a limpeza.');
      return;
    }
    errorResponse(res, 503, 'CLEANUP_UNAVAILABLE', 'Limpeza do banco indisponível no momento.');
  }
});

securityBackupRouter.post('/events/archive', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const hasIds = 'event_ids' in b && b.event_ids !== undefined && b.event_ids !== null;
  if (
    Object.keys(req.query).length ||
    !(fields(b, ['office_id']) || fields(b, ['office_id', 'event_ids'])) ||
    !uuid(b.office_id) ||
    !validOptionalUuidArray(b.event_ids)
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Parâmetros inválidos para arquivar eventos de segurança.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  const targetIds = hasIds ? (b.event_ids as string[]) : null;
  try {
    // When archiving all active events, persist any volatile in-memory runtime events first
    // so the subsequent archive UPDATE includes them cleanly in Arquivados.
    if (!targetIds || targetIds.length === 0) {
      const inMemory = getRecentSecurityEvents(30);
      for (const ev of inMemory) {
        try {
          await auth.client.rpc('security_backup_log_event', {
            p_office_id: b.office_id,
            p_severity: ev.severity,
            p_category: ev.category,
            p_summary: ev.summary,
          });
        } catch {
          // Non-blocking persistence before archiving
        }
      }
    }

    const { data, error } = await auth.client.rpc('security_backup_archive_events', {
      p_office_id: b.office_id,
      p_event_ids: targetIds && targetIds.length > 0 ? targetIds : null,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível enviar os eventos de segurança para Arquivados.');
      return;
    }
    const clearedMem = clearRecentSecurityEvents(targetIds ?? undefined);
    const result = data as { archived_count: number; state: RawRpcState };
    res.json({
      data: {
        archived_count: Math.max(Number(result.archived_count ?? 0), clearedMem),
        state: enrichState(result.state),
      },
    });
  } catch {
    errorResponse(res, 503, 'ARCHIVE_EVENTS_UNAVAILABLE', 'Não foi possível arquivar os eventos de segurança agora.');
  }
});

securityBackupRouter.post('/cleanups/archive', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const hasIds = 'cleanup_ids' in b && b.cleanup_ids !== undefined && b.cleanup_ids !== null;
  if (
    Object.keys(req.query).length ||
    !(fields(b, ['office_id']) || fields(b, ['office_id', 'cleanup_ids'])) ||
    !uuid(b.office_id) ||
    !validOptionalUuidArray(b.cleanup_ids)
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Parâmetros inválidos para arquivar o histórico de limpezas.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  const targetIds = hasIds ? (b.cleanup_ids as string[]) : null;
  try {
    const { data, error } = await auth.client.rpc('security_backup_archive_cleanups', {
      p_office_id: b.office_id,
      p_cleanup_ids: targetIds && targetIds.length > 0 ? targetIds : null,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível enviar o histórico de limpezas para Arquivados.');
      return;
    }
    const result = data as { archived_count: number; state: RawRpcState };
    res.json({
      data: {
        archived_count: Number(result.archived_count ?? 0),
        state: enrichState(result.state),
      },
    });
  } catch {
    errorResponse(res, 503, 'ARCHIVE_CLEANUPS_UNAVAILABLE', 'Não foi possível arquivar o histórico de limpezas agora.');
  }
});

securityBackupRouter.post('/backups/archive', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  const hasIds = 'backup_ids' in b && b.backup_ids !== undefined && b.backup_ids !== null;
  if (
    Object.keys(req.query).length ||
    !(fields(b, ['office_id']) || fields(b, ['office_id', 'backup_ids'])) ||
    !uuid(b.office_id) ||
    !validOptionalUuidArray(b.backup_ids)
  ) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Parâmetros inválidos para arquivar registros de backup.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  const targetIds = hasIds ? (b.backup_ids as string[]) : null;
  try {
    const { data, error } = await auth.client.rpc('security_backup_archive_backups', {
      p_office_id: b.office_id,
      p_backup_ids: targetIds && targetIds.length > 0 ? targetIds : null,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível enviar o registro de backup para Arquivados.');
      return;
    }
    const result = data as { archived_count: number; state: RawRpcState };
    res.json({
      data: {
        archived_count: Number(result.archived_count ?? 0),
        state: enrichState(result.state),
      },
    });
  } catch {
    errorResponse(res, 503, 'ARCHIVE_BACKUPS_UNAVAILABLE', 'Não foi possível arquivar os registros de backup agora.');
  }
});

securityBackupRouter.post('/archived/list', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (Object.keys(req.query).length || !fields(b, ['office_id']) || !uuid(b.office_id)) {
    errorResponse(res, 422, 'SECURITY_BACKUP_VALIDATION', 'Escritório inválido.');
    return;
  }
  const auth = res.locals.secBackupAuth as AuthContext;
  try {
    const { data, error } = await auth.client.rpc('security_backup_archived_list', {
      p_office_id: b.office_id,
    });
    if (error) {
      mapRpcError(res, error, 'Não foi possível consultar os arquivados de Segurança e Backup.');
      return;
    }
    res.json({ data: data as SecurityBackupArchivedState });
  } catch {
    errorResponse(res, 503, 'ARCHIVED_LIST_UNAVAILABLE', 'Consulta de arquivados de Segurança e Backup indisponível no momento.');
  }
});
