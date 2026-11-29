import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  CLEANUP_CATEGORY_IDS,
  defaultSecurityBackupPolicy,
  formatBytesPtBr,
  validSecurityBackupPolicy,
  type BackupRunRecord,
  type CleanupCategoryId,
  type CleanupPreview,
  type DriveConnectionStatus,
  type SecurityBackupPolicy,
  type SecurityBackupState,
} from '../../../shared/securityBackup';
import { usePendingNavigation33 } from '../portalIntake/usePendingNavigation33';
import {
  clearCachedDriveToken,
  connectGoogleDrive,
  disconnectGoogleDrive,
  getCachedDriveSession,
  type DriveAuthSession,
} from './googleDriveAuth';
import { securityBackupApi, SecurityBackupApiError } from './securityBackupApi';
import './securityBackup.css';

type TabKey = 'overview' | 'backup' | 'cleanup' | 'policy';

type PolicyAttempt = {
  office_id: string;
  expected_revision: number;
  policy: SecurityBackupPolicy;
  key: string;
};

type ConfirmDialogState =
  | { kind: 'delete_backup'; backup: BackupRunRecord }
  | { kind: 'execute_cleanup'; createBackupFirst: boolean }
  | null;

function formatDatePtBr(iso: string | null | undefined): string {
  if (!iso) return 'Não registrado';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Não registrado';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(ms));
}

function GoogleLogoSvg() {
  return (
    <span className="gsi-material-button-icon" aria-hidden="true">
      <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
        <path
          fill="#EA4335"
          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
        />
        <path
          fill="#4285F4"
          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
        />
        <path
          fill="#FBBC05"
          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
        />
        <path
          fill="#34A853"
          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
        />
      </svg>
    </span>
  );
}

export function SecurityBackupSettings({
  office,
  onPendingChange,
}: {
  office: string;
  onPendingChange: (v: boolean) => void;
}) {
  const [tab, setTab] = useState<TabKey>('overview');
  const [state, setState] = useState<SecurityBackupState>();
  const [policyForm, setPolicyForm] = useState<SecurityBackupPolicy>({
    ...defaultSecurityBackupPolicy,
  });
  const [policyAttempt, setPolicyAttempt] = useState<PolicyAttempt>();

  const [driveSession, setDriveSession] = useState<DriveAuthSession | null>(() =>
    getCachedDriveSession(),
  );
  const [driveStatus, setDriveStatus] = useState<DriveConnectionStatus | null>(null);

  const [cleanupPreview, setCleanupPreview] = useState<CleanupPreview | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<CleanupCategoryId[]>([
    'expired_invitations',
    'old_read_notifications',
    'quarantined_rejected_files',
    'archived_temp_logs',
  ]);
  const [cleanupAgeDays, setCleanupAgeDays] = useState<number>(90);

  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>(null);

  const dirtyPolicy =
    !!state && JSON.stringify(policyForm) !== JSON.stringify(state.policy);
  const locked = busy || !!policyAttempt;

  usePendingNavigation33(dirtyPolicy || locked);
  useEffect(() => {
    onPendingChange(dirtyPolicy || locked);
    return () => onPendingChange(false);
  }, [dirtyPolicy, locked, onPendingChange]);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setBlocked(false);
    void securityBackupApi
      .getState(office, controller.signal)
      .then(next => {
        if (controller.signal.aborted) return;
        setState(next);
        setPolicyForm(next.policy);
        setCleanupAgeDays(next.policy.cleanup_min_age_days);
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível consultar o painel.');
        if (err instanceof SecurityBackupApiError && [401, 403].includes(err.status)) {
          setBlocked(true);
          setState(undefined);
        }
      });
    return () => controller.abort();
  }, [office, reloadTick]);

  useEffect(() => {
    if (tab !== 'cleanup' || blocked || !state) return;
    const controller = new AbortController();
    void securityBackupApi
      .previewCleanup(office, cleanupAgeDays, controller.signal)
      .then(preview => {
        if (!controller.signal.aborted) setCleanupPreview(preview);
      })
      .catch(err => {
        if (!controller.signal.aborted && err instanceof Error) {
          setError(err.message);
        }
      });
    return () => controller.abort();
  }, [tab, office, cleanupAgeDays, blocked, state, reloadTick]);

  async function refreshDriveStatus(token: string) {
    try {
      const status = await securityBackupApi.getDriveStatus(office, token);
      setDriveStatus(status);
    } catch (err) {
      if (
        err instanceof SecurityBackupApiError &&
        ['DRIVE_AUTH_EXPIRED', 'DRIVE_TOKEN_INVALID'].includes(err.code)
      ) {
        clearCachedDriveToken();
        setDriveSession(null);
        setDriveStatus(null);
      }
      setError(err instanceof Error ? err.message : 'Não foi possível consultar o Google Drive.');
    }
  }

  async function handleConnectDrive() {
    if (busy || blocked) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const session = await connectGoogleDrive();
      setDriveSession(session);
      await refreshDriveStatus(session.accessToken);
      setNotice('Conta Google Drive conectada com permissão restrita aos arquivos de backup.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível conectar ao Google Drive.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnectDrive() {
    if (busy) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await disconnectGoogleDrive();
      setDriveSession(null);
      setDriveStatus(null);
      setNotice('Conexão com o Google Drive encerrada nesta sessão.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunBackup() {
    if (busy || blocked || !driveSession) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await securityBackupApi.runBackup(office, driveSession.accessToken, 'manual');
      setState(result.state);
      setPolicyForm(result.state.policy);
      await refreshDriveStatus(driveSession.accessToken);
      setNotice(
        result.verified
          ? `Backup ${result.drive_file_name} enviado e verificado com SHA-256 no Google Drive.`
          : `Backup ${result.drive_file_name} enviado. Repita a verificação de integridade.`,
      );
    } catch (err) {
      if (
        err instanceof SecurityBackupApiError &&
        ['DRIVE_AUTH_EXPIRED', 'DRIVE_TOKEN_INVALID'].includes(err.code)
      ) {
        setDriveSession(null);
        setDriveStatus(null);
      }
      setError(err instanceof Error ? err.message : 'Falha ao enviar o backup ao Google Drive.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyBackup(backup: BackupRunRecord) {
    if (busy || blocked || !driveSession || !backup.drive_file_id) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await securityBackupApi.verifyBackup(
        {
          office_id: office,
          run_id: backup.id,
          drive_file_id: backup.drive_file_id,
          expected_sha256: backup.sha256,
        },
        driveSession.accessToken,
      );
      setState(result.state);
      setNotice(
        result.verified
          ? `Integridade SHA-256 confirmada para ${backup.drive_file_name}.`
          : `Divergência detectada em ${backup.drive_file_name}. Gere um novo backup imediatamente.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível verificar o arquivo no Drive.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDeleteBackup(backup: BackupRunRecord) {
    if (busy || blocked || !driveSession || !backup.drive_file_id) return;
    setConfirmDialog(null);
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const next = await securityBackupApi.deleteBackup(
        {
          office_id: office,
          run_id: backup.id,
          drive_file_id: backup.drive_file_id,
          confirmed: true,
        },
        driveSession.accessToken,
      );
      setState(next);
      await refreshDriveStatus(driveSession.accessToken);
      setNotice(`Cópia ${backup.drive_file_name} excluída permanentemente do Google Drive.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível excluir a cópia do Drive.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRefreshCleanupPreview() {
    if (busy || blocked) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const preview = await securityBackupApi.previewCleanup(office, cleanupAgeDays);
      setCleanupPreview(preview);
      setNotice('Simulação de limpeza atualizada sem remover nenhum registro.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível simular a limpeza.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmExecuteCleanup(createBackupFirst: boolean) {
    if (busy || blocked || selectedCategories.length === 0) return;
    setConfirmDialog(null);
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await securityBackupApi.executeCleanup(
        {
          office_id: office,
          categories: selectedCategories,
          min_age_days: cleanupAgeDays,
          create_backup_first: createBackupFirst,
          confirmed: true,
        },
        driveSession?.accessToken ?? null,
      );
      setState(res.state);
      setReloadTick(n => n + 1);
      setNotice(
        `Limpeza segura concluída: ${res.removed_items} item(ns) removido(s) (${formatBytesPtBr(res.freed_bytes)} liberados). Dados ativos preservados.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir a limpeza segura.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePolicy(event: FormEvent) {
    event.preventDefault();
    if (busy || blocked || !state) return;
    setError('');
    setNotice('');
    if (!policyAttempt && !validSecurityBackupPolicy(policyForm)) {
      setError('Revise os intervalos numéricos e o nome da pasta de backup antes de salvar.');
      return;
    }
    const input =
      policyAttempt ?? {
        office_id: office,
        expected_revision: state.revision,
        policy: { ...policyForm },
        key: crypto.randomUUID(),
      };
    setPolicyAttempt(input);
    setBusy(true);
    try {
      const next = await securityBackupApi.savePolicy(input);
      setState(next);
      setPolicyForm(next.policy);
      setCleanupAgeDays(next.policy.cleanup_min_age_days);
      setPolicyAttempt(undefined);
      setNotice('Política de segurança, backup e limpeza salva com sucesso.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a política.');
      if (err instanceof SecurityBackupApiError && [401, 403].includes(err.status)) {
        setPolicyAttempt(undefined);
        setBlocked(true);
        setState(undefined);
      } else if (err instanceof SecurityBackupApiError && [409, 422].includes(err.status)) {
        setPolicyAttempt(undefined);
      }
    } finally {
      setBusy(false);
    }
  }

  function toggleCategory(id: CleanupCategoryId) {
    setSelectedCategories(prev =>
      prev.includes(id) ? prev.filter(c => c !== id) : [...prev, id],
    );
  }

  const scoreTone =
    !state ? '' : state.score >= 85 ? 'is-good' : state.score >= 60 ? 'is-warn' : 'is-danger';

  const selectedEstimates =
    cleanupPreview?.categories.filter(cat => selectedCategories.includes(cat.id)) ?? [];
  const selectedItemsTotal = selectedEstimates.reduce((sum, c) => sum + c.count, 0);
  const selectedBytesTotal = selectedEstimates.reduce((sum, c) => sum + c.reclaimable_bytes, 0);

  const hasRecentVerifiedBackup = Boolean(
    state?.last_verified_backup?.verified_at &&
      Date.now() - Date.parse(state.last_verified_backup.verified_at) < 72 * 3_600_000,
  );
  const needsBackupBeforeCleanup =
    Boolean(state?.policy.require_verified_backup_before_cleanup ?? true) ||
    selectedEstimates.some(c => c.requires_drive_backup);

  const quotaPct =
    driveStatus?.quota_limit_bytes && driveStatus.quota_used_bytes !== null
      ? Math.min(100, Math.round((driveStatus.quota_used_bytes / driveStatus.quota_limit_bytes) * 100))
      : null;

  return (
    <section aria-label="Segurança e Backup" className="sb-root">
      <div className="settings-tabs" role="tablist" aria-label="Áreas de segurança e backup">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          disabled={dirtyPolicy || locked}
          onClick={() => setTab('overview')}
        >
          Visão geral
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'backup'}
          disabled={dirtyPolicy || locked}
          onClick={() => setTab('backup')}
        >
          Backup Drive
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'cleanup'}
          disabled={dirtyPolicy || locked}
          onClick={() => setTab('cleanup')}
        >
          Limpeza segura
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'policy'}
          disabled={locked}
          onClick={() => setTab('policy')}
        >
          Políticas
        </button>
      </div>

      {error && (
        <p role="alert" className="form-feedback error">
          {error}
          {policyAttempt ? ' Repita a confirmação antes de sair desta tela.' : ''}
        </p>
      )}
      {notice && (
        <p role="status" className="form-feedback">
          {notice}
        </p>
      )}

      <div className="sb-body">
        {tab === 'overview' && (
          <>
            <div className="sb-kpi-grid">
              <div className="sb-kpi-card">
                <span className="sb-kpi-label">
                  <ShieldCheck size={14} aria-hidden="true" /> Índice de segurança
                </span>
                <strong className={`sb-kpi-value ${scoreTone}`}>
                  {state ? `${state.score}/100` : '—'}
                </strong>
                <span className="sb-kpi-sub">
                  {state
                    ? state.score >= 85
                      ? 'Proteção forte e ativa'
                      : 'Há recomendações pendentes'
                    : 'Sem diagnóstico ativo'}
                </span>
              </div>

              <div className="sb-kpi-card">
                <span className="sb-kpi-label">
                  <CloudUpload size={14} aria-hidden="true" /> Backup Google Drive
                </span>
                <strong className="sb-kpi-value">
                  {state?.last_verified_backup ? 'Verificado' : 'Pendente'}
                </strong>
                <span className="sb-kpi-sub">
                  {state?.last_verified_backup
                    ? formatDatePtBr(state.last_verified_backup.verified_at)
                    : 'Gere a primeira cópia no Drive'}
                </span>
              </div>

              <div className="sb-kpi-card">
                <span className="sb-kpi-label">
                  <Lock size={14} aria-hidden="true" /> Criptografia AES-256
                </span>
                <strong className="sb-kpi-value">
                  {state?.usage.encryption_key_configured ? 'Ativa' : 'Pendente'}
                </strong>
                <span className="sb-kpi-sub">
                  {state?.usage.encryption_key_configured
                    ? 'Pacotes cifrados com AES-256-GCM'
                    : 'Configurar chave no servidor'}
                </span>
              </div>

              <div className="sb-kpi-card">
                <span className="sb-kpi-label">
                  <Sparkles size={14} aria-hidden="true" /> Espaço recuperável
                </span>
                <strong className="sb-kpi-value">
                  {state ? formatBytesPtBr(state.usage.reclaimable_bytes) : '—'}
                </strong>
                <span className="sb-kpi-sub">
                  {state
                    ? `${state.usage.customers} clientes · ${state.usage.requests} solicitações preservados`
                    : 'Dados operacionais protegidos'}
                </span>
              </div>
            </div>

            <div className="sb-split-grid">
              <article className="sb-card">
                <div className="sb-card-head">
                  <h2>
                    <ShieldCheck size={18} aria-hidden="true" /> Blindagem do sistema
                  </h2>
                  <button
                    type="button"
                    className="team-text-button"
                    disabled={busy || blocked}
                    onClick={() => setReloadTick(n => n + 1)}
                  >
                    <RefreshCw size={14} aria-hidden="true" /> Atualizar
                  </button>
                </div>
                <ul className="sb-check-list">
                  {(state?.checks ?? []).map(check => (
                    <li key={check.id} className="sb-check-item">
                      <span className={`sb-check-dot is-${check.status}`} aria-hidden="true">
                        {check.status === 'ok' ? (
                          <CheckCircle2 size={14} />
                        ) : check.status === 'warning' ? (
                          <AlertTriangle size={14} />
                        ) : (
                          <ShieldAlert size={14} />
                        )}
                      </span>
                      <div className="sb-check-copy">
                        <strong>{check.title}</strong>
                        <span>{check.detail}</span>
                      </div>
                    </li>
                  ))}
                  {!state && (
                    <li className="sb-empty">
                      Nenhuma verificação de segurança disponível para este escritório.
                    </li>
                  )}
                </ul>
              </article>

              <article className="sb-card">
                <div className="sb-card-head">
                  <h2>
                    <ShieldAlert size={18} aria-hidden="true" /> Eventos de segurança
                  </h2>
                </div>
                <p className="sb-card-desc">
                  Monitoramento em tempo real de bloqueios por taxa de IP, integridade de requisições, backups e limpezas.
                </p>
                {state && state.alerts.length > 0 ? (
                  <>
                    <ul className="sb-event-list">
                      {state.alerts.map(alert => (
                        <li key={alert.id} className="sb-event-item">
                          <div className="sb-event-main">
                            <strong>{alert.summary}</strong>
                            <small>{formatDatePtBr(alert.occurred_at)}</small>
                          </div>
                          <span className={`sb-tag is-${alert.severity}`}>
                            {alert.severity === 'critical'
                              ? 'Crítico'
                              : alert.severity === 'warning'
                                ? 'Atenção'
                                : 'Registro'}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <div className="settings-list-footer">
                      {state.alerts.length} evento(s) recente(s) exibido(s)
                    </div>
                  </>
                ) : (
                  <p className="sb-empty">Nenhum evento de segurança registrado ainda.</p>
                )}
              </article>
            </div>
          </>
        )}

        {tab === 'backup' && (
          <>
            <article className="sb-card">
              <div className="sb-card-head">
                <h2>
                  <CloudUpload size={18} aria-hidden="true" /> Integração com Google Drive
                </h2>
                {driveSession && (
                  <span className="sb-tag is-verified">Conectado nesta sessão</span>
                )}
              </div>
              <p className="sb-card-desc">
                Os dados importantes do escritório (clientes, solicitações, serviços, cobranças, caixa, arquivados e manifesto de documentos) são compactados, cifrados com AES-256-GCM e verificados por hash SHA-256 diretamente na sua pasta do Google Drive.
              </p>

              <div className="sb-drive-bar">
                <div className="sb-drive-info">
                  {driveSession ? (
                    <>
                      <strong>
                        {driveStatus?.account_name || driveSession.displayName || 'Conta Google Drive'}
                        {driveStatus?.account_email || driveSession.email
                          ? ` (${driveStatus?.account_email || driveSession.email})`
                          : ''}
                      </strong>
                      <small>
                        Pasta de destino: {driveStatus?.folder_name || policyForm.drive_folder_name}
                        {quotaPct !== null &&
                        driveStatus &&
                        driveStatus.quota_used_bytes !== null &&
                        driveStatus.quota_limit_bytes !== null
                          ? ` · Armazenamento: ${formatBytesPtBr(driveStatus.quota_used_bytes)} de ${formatBytesPtBr(driveStatus.quota_limit_bytes)} (${quotaPct}%)`
                          : ''}
                      </small>
                    </>
                  ) : (
                    <>
                      <strong>Google Drive desconectado</strong>
                      <small>
                        Conecte sua conta Google para enviar, verificar ou remover cópias de backup com segurança (acesso limitado aos arquivos criados por este sistema).
                      </small>
                    </>
                  )}
                </div>

                <div className="sb-actions-row">
                  {!driveSession ? (
                    <button
                      type="button"
                      className="gsi-material-button"
                      disabled={busy || blocked}
                      onClick={() => void handleConnectDrive()}
                    >
                      <GoogleLogoSvg />
                      <span>Conectar com o Google</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="primary-button"
                        disabled={busy || blocked}
                        onClick={() => void handleRunBackup()}
                      >
                        Executar backup completo agora
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy || blocked}
                        onClick={() => void refreshDriveStatus(driveSession.accessToken)}
                      >
                        Sincronizar pasta
                      </button>
                      <button
                        type="button"
                        className="team-text-button"
                        disabled={busy}
                        onClick={() => void handleDisconnectDrive()}
                      >
                        Desconectar
                      </button>
                    </>
                  )}
                </div>
              </div>

              {quotaPct !== null && (
                <div className="sb-quota-track" aria-label={`Uso do Google Drive: ${quotaPct}%`}>
                  <div className="sb-quota-fill" style={{ width: `${quotaPct}%` }} />
                </div>
              )}
            </article>

            <article className="sb-card">
              <div className="sb-card-head">
                <h2>
                  <HardDrive size={18} aria-hidden="true" /> Histórico de backups verificados
                </h2>
              </div>

              {state && state.backups.length > 0 ? (
                <>
                  <ul className="sb-backup-list">
                    {state.backups.map(backup => (
                      <li key={backup.id} className="sb-backup-row">
                        <div className="sb-backup-meta">
                          <div className="sb-backup-title">
                            <strong>{backup.drive_file_name}</strong>
                            <span
                              className={`sb-tag ${
                                backup.status === 'verified'
                                  ? 'is-verified'
                                  : backup.status === 'uploaded'
                                    ? 'is-warning'
                                    : 'is-failed'
                              }`}
                            >
                              {backup.status === 'verified'
                                ? 'SHA-256 verificado'
                                : backup.status === 'uploaded'
                                  ? 'A verificar'
                                  : 'Falha'}
                            </span>
                            {backup.encrypted && <span className="sb-tag is-ok">AES-256</span>}
                          </div>
                          <span className="sb-backup-sub">
                            {formatDatePtBr(backup.created_at)} · {backup.records_count} registros ·{' '}
                            {backup.files_count} anexos · {formatBytesPtBr(backup.stored_bytes)} ·{' '}
                            <span className="sb-hash">SHA {backup.sha256.slice(0, 12)}</span>
                          </span>
                        </div>

                        {backup.drive_file_id && (
                          <div className="sb-actions-row">
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={busy || blocked || !driveSession}
                              onClick={() => void handleVerifyBackup(backup)}
                            >
                              Verificar integridade
                            </button>
                            <button
                              type="button"
                              className="team-text-button"
                              disabled={busy || blocked || !driveSession}
                              onClick={() =>
                                setConfirmDialog({ kind: 'delete_backup', backup })
                              }
                            >
                              <Trash2 size={14} aria-hidden="true" /> Excluir do Drive
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                  <div className="settings-list-footer">
                    {state.backups.length} de {state.backups_total} cópia(s) registrada(s)
                  </div>
                </>
              ) : (
                <p className="sb-empty">
                  Nenhuma cópia enviada ao Google Drive ainda. Conecte sua conta Google acima e gere o primeiro backup completo.
                </p>
              )}
            </article>
          </>
        )}

        {tab === 'cleanup' && (
          <>
            <div className="sb-protect-banner">
              <strong>
                <ShieldCheck size={16} aria-hidden="true" /> Proteção absoluta de dados importantes
              </strong>
              <ul className="sb-protect-list">
                {(
                  cleanupPreview?.protected_domains ?? [
                    'Clientes ativos e histórico cadastral',
                    'Solicitações abertas, em andamento e encerradas',
                    'Cobranças, caixa, pagamentos e recibos financeiros',
                    'Documentos válidos, assinaturas e arquivos protegidos',
                    'Usuários ativos, permissões e trilha de auditoria',
                  ]
                ).map(item => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>

            <div className="sb-split-grid">
              <article className="sb-card">
                <div className="sb-card-head">
                  <h2>
                    <Sparkles size={18} aria-hidden="true" /> Limpeza inteligente do servidor
                  </h2>
                </div>
                <p className="sb-card-desc">
                  Alivia o banco de dados e o armazenamento removendo apenas itens expirados, descartados ou auxiliares acima do prazo mínimo, sempre amparado por backup verificado no Google Drive.
                </p>

                <div className="sb-actions-row">
                  <label className="team-field" style={{ flex: '1 1 180px', margin: 0 }}>
                    Idade mínima (dias)
                    <input
                      type="number"
                      min={30}
                      max={365}
                      step={1}
                      value={cleanupAgeDays}
                      disabled={busy || blocked}
                      onChange={e =>
                        setCleanupAgeDays(
                          Math.max(30, Math.min(365, Number(e.target.value) || 90)),
                        )
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || blocked}
                    onClick={() => void handleRefreshCleanupPreview()}
                  >
                    Simular limpeza
                  </button>
                </div>

                <div className="sb-check-list">
                  {(cleanupPreview?.categories ?? []).map(cat => (
                    <label key={cat.id} className="sb-cleanup-cat">
                      <input
                        type="checkbox"
                        checked={selectedCategories.includes(cat.id)}
                        disabled={busy || blocked}
                        onChange={() => toggleCategory(cat.id)}
                      />
                      <span className="sb-cleanup-cat-body">
                        <span className="sb-cleanup-cat-head">
                          <strong>{cat.label}</strong>
                          <span className="sb-tag is-info">
                            {cat.count} item(ns) · {formatBytesPtBr(cat.reclaimable_bytes)}
                          </span>
                        </span>
                        <span>{cat.description}</span>
                        <small>{cat.protected_summary}</small>
                      </span>
                    </label>
                  ))}
                  {!cleanupPreview && (
                    <p className="sb-empty">
                      Clique em &ldquo;Simular limpeza&rdquo; para calcular os itens elegíveis sem alterar dados.
                    </p>
                  )}
                </div>

                <div className="sb-actions-row">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={
                      busy ||
                      blocked ||
                      selectedCategories.length === 0 ||
                      (needsBackupBeforeCleanup && !hasRecentVerifiedBackup && !driveSession)
                    }
                    onClick={() =>
                      setConfirmDialog({
                        kind: 'execute_cleanup',
                        createBackupFirst: !hasRecentVerifiedBackup && Boolean(driveSession),
                      })
                    }
                  >
                    {hasRecentVerifiedBackup
                      ? `Executar limpeza segura (${selectedItemsTotal} itens)`
                      : driveSession
                        ? `Fazer backup no Drive e limpar (${selectedItemsTotal} itens)`
                        : 'Conecte o Google Drive para liberar a limpeza'}
                  </button>
                  {!driveSession && needsBackupBeforeCleanup && !hasRecentVerifiedBackup && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy || blocked}
                      onClick={() => setTab('backup')}
                    >
                      Ir para Backup Drive
                    </button>
                  )}
                </div>
              </article>

              <article className="sb-card">
                <div className="sb-card-head">
                  <h2>
                    <HardDrive size={18} aria-hidden="true" /> Histórico de limpezas
                  </h2>
                </div>
                {state && state.cleanups.length > 0 ? (
                  <>
                    <ul className="sb-event-list">
                      {state.cleanups.map(run => (
                        <li key={run.id} className="sb-event-item">
                          <div className="sb-event-main">
                            <strong>
                              {run.removed_items} item(ns) · {formatBytesPtBr(run.freed_bytes)}{' '}
                              liberados
                            </strong>
                            <small>
                              {formatDatePtBr(run.created_at)}
                              {run.verified_backup_sha256
                                ? ` · Backup SHA ${run.verified_backup_sha256.slice(0, 10)}`
                                : ''}
                            </small>
                          </div>
                          <span className="sb-tag is-verified">Concluída</span>
                        </li>
                      ))}
                    </ul>
                    <div className="settings-list-footer">
                      {state.cleanups.length} de {state.cleanups_total} limpeza(s) registrada(s)
                    </div>
                  </>
                ) : (
                  <p className="sb-empty">Nenhuma limpeza executada ainda neste escritório.</p>
                )}
              </article>
            </div>
          </>
        )}

        {tab === 'policy' && (
          <form className="sb-card" onSubmit={handleSavePolicy}>
            <div className="sb-card-head">
              <h2>
                <Lock size={18} aria-hidden="true" /> Políticas de segurança, backup e limpeza
              </h2>
            </div>
            <p className="sb-card-desc">
              Defina os parâmetros oficiais de proteção de sessões, retenção de backups no Google Drive e janela segura de limpeza do servidor.
            </p>

            <fieldset
              disabled={!state || blocked || locked}
              style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
            >
              <div className="sb-policy-grid">
                <label className="team-field">
                  Inatividade máxima de sessão (minutos)
                  <input
                    type="number"
                    min={15}
                    max={480}
                    value={policyForm.session_idle_minutes}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        session_idle_minutes: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="team-field">
                  Tentativas de login antes do bloqueio
                  <input
                    type="number"
                    min={3}
                    max={15}
                    value={policyForm.max_failed_logins}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        max_failed_logins: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="team-field">
                  Tempo de bloqueio após falhas (minutos)
                  <input
                    type="number"
                    min={5}
                    max={120}
                    value={policyForm.lockout_minutes}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        lockout_minutes: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="team-field">
                  Retenção da trilha de auditoria (dias)
                  <input
                    type="number"
                    min={90}
                    max={1825}
                    value={policyForm.audit_retention_days}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        audit_retention_days: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="team-field">
                  Frequência recomendada de backup
                  <select
                    value={policyForm.backup_frequency}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        backup_frequency: e.target.value as SecurityBackupPolicy['backup_frequency'],
                      })
                    }
                  >
                    <option value="daily">Diário</option>
                    <option value="weekly">Semanal</option>
                    <option value="manual">Somente sob demanda</option>
                  </select>
                </label>

                <label className="team-field">
                  Cópias retidas no Google Drive
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={policyForm.backup_retention_copies}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        backup_retention_copies: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="team-field">
                  Nome da pasta no Google Drive
                  <input
                    type="text"
                    maxLength={80}
                    value={policyForm.drive_folder_name}
                    onChange={e =>
                      setPolicyForm({ ...policyForm, drive_folder_name: e.target.value })
                    }
                  />
                </label>

                <label className="team-field">
                  Idade mínima para limpeza segura (dias)
                  <input
                    type="number"
                    min={30}
                    max={365}
                    value={policyForm.cleanup_min_age_days}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        cleanup_min_age_days: Number(e.target.value),
                      })
                    }
                  />
                </label>

                <label className="sb-toggle-row">
                  <input
                    type="checkbox"
                    checked={policyForm.require_reauth_sensitive}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        require_reauth_sensitive: e.target.checked,
                      })
                    }
                  />
                  <span>Exigir reautenticação em ações administrativas sensíveis</span>
                </label>

                <label className="sb-toggle-row">
                  <input
                    type="checkbox"
                    checked={policyForm.enforce_ip_rate_limit}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        enforce_ip_rate_limit: e.target.checked,
                      })
                    }
                  />
                  <span>Ativar limite de requisições por IP contra força bruta</span>
                </label>

                <label className="sb-toggle-row">
                  <input
                    type="checkbox"
                    checked={policyForm.encrypt_backups}
                    onChange={e =>
                      setPolicyForm({ ...policyForm, encrypt_backups: e.target.checked })
                    }
                  />
                  <span>Criptografar backups com AES-256-GCM antes de enviar ao Drive</span>
                </label>

                <label className="sb-toggle-row">
                  <input
                    type="checkbox"
                    checked={policyForm.require_verified_backup_before_cleanup}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        require_verified_backup_before_cleanup: e.target.checked,
                      })
                    }
                  />
                  <span>Exigir backup verificado no Google Drive antes de qualquer limpeza</span>
                </label>
              </div>
            </fieldset>

            <div className="sb-actions-row">
              <button
                type="submit"
                className="primary-button"
                disabled={busy || blocked || !state || (!dirtyPolicy && !policyAttempt)}
              >
                {policyAttempt ? 'Repetir confirmação' : 'Salvar políticas'}
              </button>
              <button
                type="button"
                className="team-text-button"
                disabled={locked || !state}
                onClick={() => {
                  if (!state) return;
                  setPolicyForm(state.policy);
                  setError('');
                  setNotice('');
                }}
              >
                Descartar alterações
              </button>
            </div>
          </form>
        )}
      </div>

      {confirmDialog?.kind === 'delete_backup' && (
        <div
          className="sb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sb-confirm-delete-title"
        >
          <div className="sb-modal-card">
            <h2 id="sb-confirm-delete-title">Confirmar exclusão no Google Drive</h2>
            <p>
              Você está prestes a remover permanentemente este arquivo de backup da sua conta Google Drive. Essa ação não pode ser desfeita.
            </p>
            <div className="sb-modal-box">
              <strong>Arquivo: {confirmDialog.backup.drive_file_name}</strong>
              <span>Criado em: {formatDatePtBr(confirmDialog.backup.created_at)}</span>
              <span>Tamanho: {formatBytesPtBr(confirmDialog.backup.stored_bytes)}</span>
              <span>SHA-256: {confirmDialog.backup.sha256.slice(0, 24)}…</span>
            </div>
            <div className="sb-actions-row">
              <button
                type="button"
                className="sb-danger-button"
                disabled={busy}
                onClick={() => void handleConfirmDeleteBackup(confirmDialog.backup)}
              >
                Excluir definitivamente do Drive
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => setConfirmDialog(null)}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDialog?.kind === 'execute_cleanup' && (
        <div
          className="sb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sb-confirm-cleanup-title"
        >
          <div className="sb-modal-card">
            <h2 id="sb-confirm-cleanup-title">Confirmar limpeza segura do servidor</h2>
            <p>
              Somente os itens expirados/auxiliares abaixo serão limpos. Clientes ativos, solicitações, financeiro, documentos válidos e auditoria permanecem intactos.
            </p>
            <div className="sb-modal-box">
              <strong>
                Categorias selecionadas ({selectedCategories.length}/{CLEANUP_CATEGORY_IDS.length}):
              </strong>
              {selectedEstimates.map(cat => (
                <span key={cat.id}>
                  • {cat.label}: {cat.count} item(ns) ({formatBytesPtBr(cat.reclaimable_bytes)})
                </span>
              ))}
              <strong>
                Total estimado: {selectedItemsTotal} item(ns) ·{' '}
                {formatBytesPtBr(selectedBytesTotal)}
              </strong>
              <span>
                {confirmDialog.createBackupFirst
                  ? 'Um backup completo será enviado e verificado no Google Drive imediatamente antes da limpeza.'
                  : state?.last_verified_backup
                    ? `Amparado pelo backup verificado SHA-256 ${state.last_verified_backup.sha256.slice(0, 16)}…`
                    : 'Limpeza de itens temporários sem impacto em dados críticos.'}
              </span>
            </div>
            <div className="sb-actions-row">
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() =>
                  void handleConfirmExecuteCleanup(confirmDialog.createBackupFirst)
                }
              >
                Confirmar e executar limpeza segura
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => setConfirmDialog(null)}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
