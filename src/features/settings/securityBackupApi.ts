import type {
  CleanupCategoryId,
  CleanupPreview,
  DriveConnectionStatus,
  SecurityBackupPolicy,
  SecurityBackupState,
} from '../../../shared/securityBackup';
import { authenticatedFetch } from '../auth/authenticatedFetch';
import { supabase } from '../auth/browser';
import { sessionScope } from '../auth/sessionScope';
import { clearCachedDriveToken } from './googleDriveAuth';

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
  if (status === 401) return 'Sua sessão foi encerrada. Entre novamente.';
  if (status === 403) return 'Seu acesso não permite gerenciar segurança e backup.';
  if (status === 404) return 'Registro não encontrado.';
  if (status === 409) return 'Os dados mudaram ou exigem conferência antes de continuar.';
  if (status === 422) return 'Confira os dados informados antes de continuar.';
  if (status === 429) return 'Muitas requisições em sequência. Tente novamente em instantes.';
  return 'Serviço temporariamente indisponível. Repita a tentativa.';
}

async function securityBackupRequest<T>(
  path: string,
  body: unknown,
  options?: { signal?: AbortSignal; driveToken?: string | null; timeoutMs?: number },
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

    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
    };
    if (options?.driveToken) {
      headers['X-Google-Drive-Token'] = options.driveToken;
    }

    const res = await authenticatedFetch(
      `/api/security-backup${path}`,
      {
        method: 'POST',
        cache: 'no-store',
        headers,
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
      if (code === 'DRIVE_AUTH_EXPIRED' || code === 'DRIVE_TOKEN_INVALID') {
        clearCachedDriveToken();
      }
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
  drive_file_id: string;
  drive_file_name: string;
  sha256: string;
  verified: boolean;
  state: SecurityBackupState;
};

export type CleanupExecuteResponse = {
  run_id: string;
  removed_items: number;
  freed_bytes: number;
  verified_backup_id: string | null;
  verified_backup_sha256: string | null;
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

  getDriveStatus: (office_id: string, driveToken: string, signal?: AbortSignal) =>
    securityBackupRequest<DriveConnectionStatus>(
      '/drive/status',
      { office_id },
      { signal, driveToken },
    ),

  runBackup: (
    office_id: string,
    driveToken: string,
    trigger: 'manual' | 'pre_cleanup' = 'manual',
  ) =>
    securityBackupRequest<BackupRunResponse>(
      '/backup/run',
      { office_id, trigger },
      { driveToken, timeoutMs: 90_000 },
    ),

  verifyBackup: (
    payload: {
      office_id: string;
      run_id: string;
      drive_file_id: string;
      expected_sha256: string;
    },
    driveToken: string,
  ) =>
    securityBackupRequest<{ verified: boolean; state: SecurityBackupState }>(
      '/backup/verify',
      payload,
      { driveToken, timeoutMs: 60_000 },
    ),

  deleteBackup: (
    payload: {
      office_id: string;
      run_id: string;
      drive_file_id: string;
      confirmed: true;
    },
    driveToken: string,
  ) =>
    securityBackupRequest<SecurityBackupState>('/backup/delete', payload, { driveToken }),

  previewCleanup: (office_id: string, min_age_days?: number, signal?: AbortSignal) =>
    securityBackupRequest<CleanupPreview>(
      '/cleanup/preview',
      min_age_days !== undefined ? { office_id, min_age_days } : { office_id },
      { signal },
    ),

  executeCleanup: (
    payload: {
      office_id: string;
      categories: CleanupCategoryId[];
      min_age_days: number;
      create_backup_first: boolean;
      confirmed: true;
    },
    driveToken?: string | null,
  ) =>
    securityBackupRequest<CleanupExecuteResponse>('/cleanup/execute', payload, {
      driveToken,
      timeoutMs: 90_000,
    }),
};
