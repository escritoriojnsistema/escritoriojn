export type BackupFrequency = 'daily' | 'weekly' | 'manual';

export type CleanupCategoryId =
  | 'expired_invitations'
  | 'old_read_notifications'
  | 'quarantined_rejected_files'
  | 'archived_temp_logs'
  | 'archived_closed_records';

export const CLEANUP_CATEGORY_IDS: readonly CleanupCategoryId[] = [
  'expired_invitations',
  'old_read_notifications',
  'quarantined_rejected_files',
  'archived_temp_logs',
  'archived_closed_records',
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
  drive_folder_id: string;
  drive_folder_name: string;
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
  drive_folder_id: '',
  drive_folder_name: 'Escritorio JN - Backups',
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
};

export type BackupRunRecord = {
  id: string;
  trigger: 'manual' | 'pre_cleanup' | 'scheduled';
  status: 'verified' | 'uploaded' | 'failed';
  drive_file_id: string | null;
  drive_file_name: string;
  drive_folder_id: string | null;
  sha256: string;
  plaintext_bytes: number;
  stored_bytes: number;
  encrypted: boolean;
  records_count: number;
  files_count: number;
  tables_included: string[];
  verified_at: string | null;
  created_at: string;
  created_by_name: string | null;
  error_message: string | null;
};

export type CleanupCategoryEstimate = {
  id: CleanupCategoryId;
  label: string;
  description: string;
  count: number;
  reclaimable_bytes: number;
  requires_drive_backup: boolean;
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
};

export type ServerUsageSnapshot = {
  customers: number;
  requests: number;
  files: number;
  declared_file_bytes: number;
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
  backups: BackupRunRecord[];
  backups_total: number;
  cleanups: CleanupRunRecord[];
  cleanups_total: number;
  last_verified_backup: BackupRunRecord | null;
};

export type DriveConnectionStatus = {
  connected: boolean;
  account_email: string | null;
  account_name: string | null;
  folder_id: string | null;
  folder_name: string;
  quota_limit_bytes: number | null;
  quota_used_bytes: number | null;
  files: Array<{
    id: string;
    name: string;
    size_bytes: number;
    created_time: string;
    sha256_checksum: string | null;
  }>;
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
    typeof v.drive_folder_id !== 'string' ||
    v.drive_folder_id.length > 160 ||
    (v.drive_folder_id.length > 0 && !/^[A-Za-z0-9_-]{8,160}$/.test(v.drive_folder_id))
  ) {
    return false;
  }
  if (
    typeof v.drive_folder_name !== 'string' ||
    v.drive_folder_name.trim().length < 3 ||
    v.drive_folder_name.length > 80 ||
    CONTROL_CHARS.test(v.drive_folder_name)
  ) {
    return false;
  }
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
          ? `Inatividade de ${policy.session_idle_minutes} min, bloqueio após ${policy.max_failed_logins} tentativas e confirmação em ações sensíveis.`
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
      id: 'drive-backup-freshness',
      title: 'Backup verificado no Google Drive',
      detail: Number.isFinite(backupAgeHours)
        ? backupAgeHours <= maxHealthyHours
          ? `Último backup verificado com SHA-256 há ${Math.round(backupAgeHours)}h.`
          : `Último backup verificado há ${Math.round(backupAgeHours / 24)} dias — execute uma nova cópia.`
        : 'Nenhum backup verificado no Google Drive ainda. Conecte sua conta Google e gere a primeira cópia.',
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
      title: 'Criptografia AES-256-GCM dos backups',
      detail:
        policy.encrypt_backups && encryptionKeyConfigured
          ? 'Pacotes de backup são comprimidos e cifrados no servidor com AES-256-GCM antes do envio ao Drive.'
          : !policy.encrypt_backups
            ? 'A criptografia está desativada na política. Ative para proteger dados sensíveis no Drive.'
            : 'Política ativa, aguardando variável BACKUP_ENCRYPTION_KEY no servidor (Vercel).',
      status: policy.encrypt_backups && encryptionKeyConfigured ? 'ok' : 'warning',
      weight: 15,
    },
    {
      id: 'safe-cleanup-guard',
      title: 'Trava de segurança para limpeza do servidor',
      detail: policy.require_verified_backup_before_cleanup
        ? 'A limpeza só libera espaço após confirmação de backup verificado no Google Drive.'
        : 'Ative a exigência de backup verificado antes de limpar dados arquivados do servidor.',
      status: policy.require_verified_backup_before_cleanup ? 'ok' : 'critical',
      weight: 15,
    },
    {
      id: 'server-health-alerts',
      title: 'Alertas de segurança e volume recuperável',
      detail:
        recentCriticalAlerts > 0
          ? `${recentCriticalAlerts} alerta(s) crítico(s) registrados recentemente. Revise os eventos abaixo.`
          : reclaimableBytes > 25 * 1024 * 1024
            ? `Há ${formatBytesPtBr(reclaimableBytes)} elegíveis para limpeza segura após backup.`
            : 'Sem alertas críticos recentes e uso de servidor equilibrado.',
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
