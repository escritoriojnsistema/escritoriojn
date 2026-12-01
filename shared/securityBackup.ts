export type BackupFrequency = 'daily' | 'weekly' | 'manual';

export type CleanupCategoryId =
  | 'expired_invitations'
  | 'old_read_notifications'
  | 'archived_temp_logs';

export const CLEANUP_CATEGORY_IDS: readonly CleanupCategoryId[] = [
  'expired_invitations',
  'old_read_notifications',
  'archived_temp_logs',
] as const;

export type SecurityBackupPolicy = {
  session_idle_minutes: number;
  max_failed_logins: number;
  lockout_minutes: number;
  require_reauth_sensitive: boolean;
  enforce_ip_rate_limit: boolean;
  block_suspicious_uploads: boolean;
  audit_retention_days: number;
  auto_backup_enabled: boolean;
  backup_frequency: BackupFrequency;
  backup_retention_copies: number;
  encrypt_backups: boolean;
  export_folder_name: string;
  require_admin_password_export: boolean;
  cleanup_min_age_days: number;
  require_verified_backup_before_cleanup: boolean;
};

export const defaultSecurityBackupPolicy: SecurityBackupPolicy = {
  session_idle_minutes: 60,
  max_failed_logins: 5,
  lockout_minutes: 15,
  require_reauth_sensitive: true,
  enforce_ip_rate_limit: true,
  block_suspicious_uploads: true,
  audit_retention_days: 365,
  auto_backup_enabled: true,
  backup_frequency: 'daily',
  backup_retention_copies: 14,
  encrypt_backups: true,
  export_folder_name: 'Escritorio JN - Backups',
  require_admin_password_export: true,
  cleanup_min_age_days: 90,
  require_verified_backup_before_cleanup: true,
};

export type SecurityCheckTone = 'ok' | 'warning' | 'critical';

export type SecurityPostureCheck = {
  id: string;
  title: string;
  detail: string;
  status: SecurityCheckTone;
  weight: number;
};

export type SecurityAlertEvent = {
  id: string;
  occurred_at: string;
  severity: 'info' | 'warning' | 'critical';
  category: 'auth' | 'rate_limit' | 'payload' | 'backup' | 'cleanup' | 'policy';
  summary: string;
  archived_at?: string | null;
  archived_by_name?: string | null;
};

export type BackupRunRecord = {
  id: string;
  trigger: 'manual' | 'pre_cleanup' | 'scheduled' | 'pre_restore';
  status: 'verified' | 'uploaded' | 'failed';
  storage_target: 'database' | 'legacy_drive';
  file_name: string;
  sha256: string;
  plaintext_bytes: number;
  stored_bytes: number;
  encrypted: boolean;
  records_count: number;
  files_count: number;
  tables_included: string[];
  has_vault_payload: boolean;
  exported_count: number;
  last_exported_at: string | null;
  verified_at: string | null;
  created_at: string;
  created_by_name: string | null;
  error_message: string | null;
  archived_at?: string | null;
  archived_by_name?: string | null;
};

export type RestoreTableEstimate = {
  key: string;
  table_name: string;
  rows_in_file: number;
  rows_current: number;
};

export type RestorePreview = {
  observed_at: string;
  tables_in_file: number;
  rows_in_file: number;
  rows_current: number;
  rows_foreign_office: number;
  tables_missing_from_file: string[];
  tables: RestoreTableEstimate[];
};

export type CleanupCategoryEstimate = {
  id: CleanupCategoryId;
  label: string;
  description: string;
  count: number;
  reclaimable_bytes: number;
  requires_backup: boolean;
  protected_summary: string;
};

export type CleanupPreview = {
  observed_at: string;
  min_age_days: number;
  total_items: number;
  total_reclaimable_bytes: number;
  protected_domains: string[];
  categories: CleanupCategoryEstimate[];
};

export type CleanupRunRecord = {
  id: string;
  created_at: string;
  created_by_name: string | null;
  categories: CleanupCategoryId[];
  removed_items: number;
  freed_bytes: number;
  verified_backup_id: string | null;
  verified_backup_sha256: string | null;
  status: 'completed' | 'partial' | 'blocked';
  archived_at?: string | null;
  archived_by_name?: string | null;
};

export type ServerUsageSnapshot = {
  customers: number;
  requests: number;
  files: number;
  declared_file_bytes: number;
  vault_backup_bytes: number;
  vault_backup_count: number;
  reclaimable_bytes: number;
  encryption_key_configured: boolean;
};

export type SecurityBackupState = {
  revision: number;
  observed_at: string;
  policy: SecurityBackupPolicy;
  score: number;
  checks: SecurityPostureCheck[];
  usage: ServerUsageSnapshot;
  alerts: SecurityAlertEvent[];
  archived_events_count?: number;
  backups: BackupRunRecord[];
  backups_total: number;
  archived_backups_count?: number;
  cleanups: CleanupRunRecord[];
  cleanups_total: number;
  archived_cleanups_count?: number;
  last_verified_backup: BackupRunRecord | null;
};

export type SecurityBackupArchivedState = {
  observed_at: string;
  events: SecurityAlertEvent[];
  events_total: number;
  cleanups: CleanupRunRecord[];
  cleanups_total: number;
  backups: BackupRunRecord[];
  backups_total: number;
};

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isSafeIntRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function validSecurityBackupPolicy(value: unknown): value is SecurityBackupPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const expectedKeys = Object.keys(defaultSecurityBackupPolicy).sort();
  const keys = Object.keys(v).sort();
  if (keys.length !== expectedKeys.length || !keys.every((k, i) => k === expectedKeys[i])) {
    return false;
  }
  if (!isSafeIntRange(v.session_idle_minutes, 15, 480)) return false;
  if (!isSafeIntRange(v.max_failed_logins, 3, 15)) return false;
  if (!isSafeIntRange(v.lockout_minutes, 5, 120)) return false;
  if (typeof v.require_reauth_sensitive !== 'boolean') return false;
  if (typeof v.enforce_ip_rate_limit !== 'boolean') return false;
  if (typeof v.block_suspicious_uploads !== 'boolean') return false;
  if (!isSafeIntRange(v.audit_retention_days, 90, 1825)) return false;
  if (typeof v.auto_backup_enabled !== 'boolean') return false;
  if (!['daily', 'weekly', 'manual'].includes(String(v.backup_frequency))) return false;
  if (!isSafeIntRange(v.backup_retention_copies, 3, 60)) return false;
  if (typeof v.encrypt_backups !== 'boolean') return false;
  if (
    typeof v.export_folder_name !== 'string' ||
    v.export_folder_name.trim().length < 3 ||
    v.export_folder_name.length > 80 ||
    CONTROL_CHARS.test(v.export_folder_name)
  ) {
    return false;
  }
  if (typeof v.require_admin_password_export !== 'boolean') return false;
  if (!isSafeIntRange(v.cleanup_min_age_days, 30, 365)) return false;
  if (typeof v.require_verified_backup_before_cleanup !== 'boolean') return false;
  return true;
}

export function validCleanupCategories(value: unknown): value is CleanupCategoryId[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > CLEANUP_CATEGORY_IDS.length) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !CLEANUP_CATEGORY_IDS.includes(item as CleanupCategoryId)) {
      return false;
    }
    if (seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validOptionalUuidArray(value: unknown, maxLen = 100): value is string[] | undefined {
  if (value === undefined || value === null) return true;
  if (!Array.isArray(value) || value.length > maxLen) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !UUID_RE.test(item)) return false;
    if (seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

export function computeSecurityPosture(input: {
  policy: SecurityBackupPolicy;
  lastVerifiedBackupAt: string | null;
  encryptionKeyConfigured: boolean;
  reclaimableBytes: number;
  recentCriticalAlerts: number;
}): { score: number; checks: SecurityPostureCheck[] } {
  const { policy, lastVerifiedBackupAt, encryptionKeyConfigured, reclaimableBytes, recentCriticalAlerts } = input;
  const now = Date.now();
  const backupAgeHours = lastVerifiedBackupAt
    ? Math.max(0, (now - Date.parse(lastVerifiedBackupAt)) / 3_600_000)
    : Number.POSITIVE_INFINITY;
  const maxHealthyHours = policy.backup_frequency === 'weekly' ? 24 * 8 : 36;

  const checks: SecurityPostureCheck[] = [
    {
      id: 'auth-session',
      title: 'Sessões, bloqueio e reautenticação',
      detail:
        policy.require_reauth_sensitive && policy.max_failed_logins <= 6
          ? `Inatividade de ${policy.session_idle_minutes} min, bloqueio após ${policy.max_failed_logins} tentativas e confirmação por senha nas ações sensíveis.`
          : 'Recomenda-se exigir reautenticação em ações sensíveis e limitar falhas consecutivas a no máximo 6.',
      status: policy.require_reauth_sensitive && policy.max_failed_logins <= 6 ? 'ok' : 'warning',
      weight: 20,
    },
    {
      id: 'network-shield',
      title: 'Blindagem de API, cabeçalhos e taxa por IP',
      detail: policy.enforce_ip_rate_limit
        ? 'Proteção contra rajadas, saneamento contra poluição de objetos e cabeçalhos de segurança ativos.'
        : 'O limite por IP está desativado na política; ative para reduzir risco de força bruta.',
      status: policy.enforce_ip_rate_limit ? 'ok' : 'warning',
      weight: 15,
    },
    {
      id: 'db-backup-freshness',
      title: 'Backup verificado no cofre do banco',
      detail: Number.isFinite(backupAgeHours)
        ? backupAgeHours <= maxHealthyHours
          ? `Último backup completo verificado com SHA-256 no banco há ${Math.round(backupAgeHours)}h.`
          : `Último backup no banco há ${Math.round(backupAgeHours / 24)} dias — gere uma nova cópia.`
        : 'Nenhum backup salvo no cofre do banco de dados ainda. Gere a primeira cópia na aba Backup do Banco.',
      status:
        Number.isFinite(backupAgeHours) && backupAgeHours <= maxHealthyHours
          ? 'ok'
          : Number.isFinite(backupAgeHours)
            ? 'warning'
            : 'critical',
      weight: 25,
    },
    {
      id: 'backup-encryption',
      title: 'Criptografia AES-256-GCM e exportação com senha',
      detail:
        policy.encrypt_backups && encryptionKeyConfigured && policy.require_admin_password_export
          ? 'Cópias no banco usam AES-256-GCM e exportações para pasta exigem e cifram com a senha de login do super administrador.'
          : !policy.encrypt_backups
            ? 'A criptografia do cofre está desativada na política. Ative para proteger dados sensíveis.'
            : !policy.require_admin_password_export
              ? 'Ative a proteção por senha do super administrador para arquivos exportados em pasta.'
              : 'Exportação com senha ativa; configure BACKUP_ENCRYPTION_KEY no servidor para cifrar também o cofre interno.',
      status:
        policy.encrypt_backups && encryptionKeyConfigured && policy.require_admin_password_export
          ? 'ok'
          : 'warning',
      weight: 15,
    },
    {
      id: 'safe-cleanup-guard',
      title: 'Trava de segurança para limpeza do banco',
      detail: policy.require_verified_backup_before_cleanup
        ? 'A limpeza só libera espaço após confirmação de backup verificado no cofre do banco.'
        : 'Ative a exigência de backup verificado antes de limpar registros antigos do sistema.',
      status: policy.require_verified_backup_before_cleanup ? 'ok' : 'critical',
      weight: 15,
    },
    {
      id: 'server-health-alerts',
      title: 'Alertas de segurança e volume recuperável',
      detail:
        recentCriticalAlerts > 0
          ? `${recentCriticalAlerts} alerta(s) crítico(s) registrados recentemente. Revise os eventos ao lado.`
          : reclaimableBytes > 25 * 1024 * 1024
            ? `Há ${formatBytesPtBr(reclaimableBytes)} elegíveis para limpeza segura após backup.`
            : 'Sem alertas críticos recentes e uso do banco equilibrado.',
      status:
        recentCriticalAlerts > 0
          ? 'critical'
          : reclaimableBytes > 25 * 1024 * 1024
            ? 'warning'
            : 'ok',
      weight: 10,
    },
  ];

  const earned = checks.reduce((sum, check) => {
    if (check.status === 'ok') return sum + check.weight;
    if (check.status === 'warning') return sum + Math.round(check.weight * 0.5);
    return sum;
  }, 0);

  return { score: Math.max(0, Math.min(100, earned)), checks };
}

export function formatBytesPtBr(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const decimals = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: decimals })} ${units[idx]}`;
}
