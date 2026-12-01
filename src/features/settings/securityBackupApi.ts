import type {
  CleanupCategoryId,
  CleanupPreview,
  RestorePreview,
  SecurityBackupArchivedState,
  SecurityBackupPolicy,
  SecurityBackupState,
} from '../../../shared/securityBackup';
import { authenticatedFetch } from '../auth/authenticatedFetch';
import { supabase } from '../auth/browser';
import { sessionScope } from '../auth/sessionScope';

export class SecurityBackupApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function defaultMessageForStatus(status: number): string {
  if (status === 401) return 'Sua sessão foi encerrada ou a senha não conferiu.';
  if (status === 403) return 'Seu acesso não permite gerenciar segurança e backup.';
  if (status === 404) return 'Registro de backup não encontrado.';
  if (status === 409) return 'Os dados mudaram ou exigem conferência antes de continuar.';
  if (status === 422) return 'Confira os dados informados antes de continuar.';
  if (status === 429) return 'Muitas tentativas em sequência. Aguarde alguns minutos.';
  return 'Serviço temporariamente indisponível. Repita a tentativa.';
}

async function securityBackupRequest<T>(
  path: string,
  body: unknown,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<T> {
  if (!supabase) {
    throw new SecurityBackupApiError(503, 'SUPABASE_UNAVAILABLE', defaultMessageForStatus(503));
  }
  const controller = new AbortController();
  let changed = false;
  let unsubscribe: (() => void) | undefined;

  try {
    options?.signal?.throwIfAborted();
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session) {
      throw new SecurityBackupApiError(401, 'AUTH_REQUIRED', defaultMessageForStatus(401));
    }
    const session = data.session;
    const scope = sessionScope(session);

    const listener = supabase.auth.onAuthStateChange((_event, next) => {
      if (!next || sessionScope(next) !== scope) {
        changed = true;
        controller.abort();
      }
    });
    unsubscribe = () => listener.data.subscription.unsubscribe();

    const res = await authenticatedFetch(
      `/api/security-backup${path}`,
      {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(options?.timeoutMs ?? 60_000),
          ...(options?.signal ? [options.signal] : []),
        ]),
      },
      session,
    );

    const payload = (await res.json().catch(() => null)) as
      | { data?: T; error?: { code?: string; message?: string } }
      | null;

    options?.signal?.throwIfAborted();
    const current = await supabase.auth.getSession();
    if (changed || current.error || !current.data.session || sessionScope(current.data.session) !== scope) {
      throw new SecurityBackupApiError(401, 'AUTH_CHANGED', defaultMessageForStatus(401));
    }

    if (!res.ok) {
      const code = payload?.error?.code ?? `HTTP_${res.status}`;
      const message = payload?.error?.message ?? defaultMessageForStatus(res.status);
      throw new SecurityBackupApiError(res.status, code, message);
    }

    if (!payload || !('data' in payload) || payload.data === undefined) {
      throw new SecurityBackupApiError(503, 'INVALID_RESPONSE', defaultMessageForStatus(503));
    }
    return payload.data;
  } catch (err) {
    if (options?.signal?.aborted) throw err;
    if (changed) {
      throw new SecurityBackupApiError(401, 'AUTH_CHANGED', defaultMessageForStatus(401));
    }
    if (err instanceof SecurityBackupApiError) throw err;
    throw new SecurityBackupApiError(503, 'NETWORK_UNAVAILABLE', defaultMessageForStatus(503));
  } finally {
    unsubscribe?.();
  }
}

export type BackupRunResponse = {
  run_id: string;
  file_name: string;
  sha256: string;
  verified: boolean;
  state: SecurityBackupState;
};

export type BackupExportResponse = {
  file_name: string;
  sha256: string;
  plaintext_bytes: number;
  stored_bytes: number;
  records_count: number;
  files_count: number;
  storage_objects_included: boolean;
  exported_at: string;
  archive_base64: string;
  readme_text: string;
  state: SecurityBackupState;
};

export type ExportVerifyResponse = {
  valid: boolean;
  office_name: string;
  exported_at: string;
  sha256: string;
  records_count: number;
  files_count: number;
  tables_included: string[];
};

export type CleanupExecuteResponse = {
  run_id: string;
  removed_items: number;
  freed_bytes: number;
  verified_backup_id: string | null;
  verified_backup_sha256: string | null;
  state: SecurityBackupState;
};

export type RestorePreviewResponse = {
  sha256: string;
  office_name: string;
  exported_at: string;
  records_count: number;
  files_count: number;
  tables_included: string[];
  storage_objects_included: boolean;
  preview: RestorePreview;
};

export type RestoreExecuteResponse = {
  run_id: string;
  tables_restored: number;
  rows_deleted: number;
  rows_inserted: number;
  skipped_tables: string[];
  ignored_tables: string[];
  pre_restore_backup_id: string;
  pre_restore_file_name: string;
  state: SecurityBackupState;
};

export const securityBackupApi = {
  getState: (office_id: string, signal?: AbortSignal) =>
    securityBackupRequest<SecurityBackupState>('/state', { office_id }, { signal }),

  savePolicy: (
    payload: {
      office_id: string;
      expected_revision: number;
      policy: SecurityBackupPolicy;
      key: string;
    },
    signal?: AbortSignal,
  ) => securityBackupRequest<SecurityBackupState>('/policy', payload, { signal }),

  runBackup: (office_id: string, trigger: 'manual' | 'pre_cleanup' = 'manual') =>
    securityBackupRequest<BackupRunResponse>(
      '/backup/run',
      { office_id, trigger },
      { timeoutMs: 90_000 },
    ),

  verifyBackup: (payload: { office_id: string; run_id: string }) =>
    securityBackupRequest<{
      verified: boolean;
      records_count: number;
      files_count: number;
      state: SecurityBackupState;
    }>('/backup/verify', payload, { timeoutMs: 60_000 }),

  exportBackupWithPassword: (payload: {
    office_id: string;
    run_id: string;
    password: string;
    folder_label?: string;
  }) =>
    securityBackupRequest<BackupExportResponse>('/backup/export', payload, { timeoutMs: 90_000 }),

  verifyExportedFile: (payload: {
    office_id: string;
    password: string;
    archive_base64: string;
  }) =>
    securityBackupRequest<ExportVerifyResponse>('/backup/verify-export', payload, {
      timeoutMs: 60_000,
    }),

  deleteBackup: (payload: { office_id: string; run_id: string; confirmed: true }) =>
    securityBackupRequest<SecurityBackupState>('/backup/delete', payload),

  previewRestore: (payload: {
    office_id: string;
    password: string;
    archive_base64: string;
  }) =>
    securityBackupRequest<RestorePreviewResponse>('/backup/restore/preview', payload, {
      timeoutMs: 120_000,
    }),

  restore: (payload: {
    office_id: string;
    password: string;
    archive_base64: string;
    confirmed: true;
  }) =>
    securityBackupRequest<RestoreExecuteResponse>('/backup/restore', payload, {
      timeoutMs: 180_000,
    }),

  previewCleanup: (office_id: string, min_age_days?: number, signal?: AbortSignal) =>
    securityBackupRequest<CleanupPreview>(
      '/cleanup/preview',
      min_age_days !== undefined ? { office_id, min_age_days } : { office_id },
      { signal },
    ),

  executeCleanup: (payload: {
    office_id: string;
    categories: CleanupCategoryId[];
    min_age_days: number;
    create_backup_first: boolean;
    confirmed: true;
  }) =>
    securityBackupRequest<CleanupExecuteResponse>('/cleanup/execute', payload, {
      timeoutMs: 90_000,
    }),

  archiveEvents: (payload: { office_id: string; event_ids?: string[] }) =>
    securityBackupRequest<{ archived_count: number; state: SecurityBackupState }>(
      '/events/archive',
      payload,
    ),

  archiveCleanups: (payload: { office_id: string; cleanup_ids?: string[] }) =>
    securityBackupRequest<{ archived_count: number; state: SecurityBackupState }>(
      '/cleanups/archive',
      payload,
    ),

  archiveBackups: (payload: { office_id: string; backup_ids?: string[] }) =>
    securityBackupRequest<{ archived_count: number; state: SecurityBackupState }>(
      '/backups/archive',
      payload,
    ),

  listArchived: (office_id: string, signal?: AbortSignal) =>
    securityBackupRequest<SecurityBackupArchivedState>('/archived/list', { office_id }, { signal }),
};
