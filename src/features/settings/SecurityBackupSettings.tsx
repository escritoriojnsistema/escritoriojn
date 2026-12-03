import { useEffect, useState, type FormEvent } from 'react';
import { CrossLink } from '../operation/CrossLink';
import {
  consumePendingReturnPatch,
  useCrossNavigation,
} from '../operation/navigationHistory';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  FileCheck2,
  FolderDown,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  defaultSecurityBackupPolicy,
  formatBytesPtBr,
  validSecurityBackupPolicy,
  type BackupRunRecord,
  type CleanupCategoryId,
  type CleanupPreview,
  type CleanupRunRecord,
  type SecurityAlertEvent,
  type SecurityBackupPolicy,
  type SecurityBackupState,
} from '../../../shared/securityBackup';
import { paths } from '../../app/routes';
import { usePendingNavigation33 } from '../portalIntake/usePendingNavigation33';
import {
  base64ToUint8Array,
  downloadBackupFile,
  pickBackupFolder,
  readFileAsBase64,
  supportsLocalFolderPicker,
  type BackupFolder,
} from './backupFolderExport';
import {
  securityBackupApi,
  SecurityBackupApiError,
  type ExportVerifyResponse,
  type RestorePreviewResponse,
} from './securityBackupApi';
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
  | { kind: 'export_backup'; backup: BackupRunRecord }
  | { kind: 'verify_export' }
  | { kind: 'restore_backup' }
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

export function SecurityBackupSettings({
  office,
  onPendingChange,
}: {
  office: string;
  onPendingChange: (v: boolean) => void;
}) {
  const { syncCurrentState, location } = useCrossNavigation('team');
  const [tab, setTab] = useState<TabKey>(() => {
    const raw = (location.state as { tab?: unknown } | null)?.tab;
    return raw === 'backup' || raw === 'cleanup' || raw === 'policy'
      ? raw
      : 'overview';
  });
  useEffect(() => {
    const pendingPatch = consumePendingReturnPatch(location.pathname);
    const merged: Record<string, unknown> = {
      ...(location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : {}),
      ...(pendingPatch ?? {}),
    };
    const raw = merged.tab;
    if (
      raw === 'overview' ||
      raw === 'backup' ||
      raw === 'cleanup' ||
      raw === 'policy'
    ) {
      setTab(raw);
    }
  }, [location.key, location.pathname]);
  useEffect(() => {
    syncCurrentState({ office_id: office, tab });
  }, [office, tab, syncCurrentState]);
  const [state, setState] = useState<SecurityBackupState>();
  const [policyForm, setPolicyForm] = useState<SecurityBackupPolicy>({
    ...defaultSecurityBackupPolicy,
  });
  const [policyAttempt, setPolicyAttempt] = useState<PolicyAttempt>();

  const [cleanupEstimate, setCleanupEstimate] = useState<CleanupPreview | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<CleanupCategoryId[]>([
    'expired_invitations',
    'old_read_notifications',
    'archived_temp_logs',
  ]);
  const [cleanupAgeDays, setCleanupAgeDays] = useState<number>(90);

  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>(null);

  // Ephemeral in-memory password state (never persisted; cleared immediately on close/submit)
  const [adminPassword, setAdminPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [modalError, setModalError] = useState('');

  // Exported file verification modal state
  const [verifyFile, setVerifyFile] = useState<File | null>(null);
  const [verifyResult, setVerifyResult] = useState<ExportVerifyResponse | null>(null);

  // Restore-from-file modal state
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePreviewResult, setRestorePreviewResult] =
    useState<RestorePreviewResponse | null>(null);
  const [restoreConfirmChecked, setRestoreConfirmChecked] = useState(false);

  const canPickFolder = supportsLocalFolderPicker();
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
      .then(estimate => {
        if (!controller.signal.aborted) setCleanupEstimate(estimate);
      })
      .catch(err => {
        if (!controller.signal.aborted && err instanceof Error) {
          setError(err.message);
        }
      });
    return () => controller.abort();
  }, [tab, office, cleanupAgeDays, blocked, state, reloadTick]);

  function closeModal() {
    setConfirmDialog(null);
    setAdminPassword('');
    setShowPassword(false);
    setModalError('');
    setVerifyFile(null);
    setVerifyResult(null);
    setRestoreFile(null);
    setRestorePreviewResult(null);
    setRestoreConfirmChecked(false);
  }

  async function handleRunBackup() {
    if (busy || blocked) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await securityBackupApi.runBackup(office, 'manual');
      setState(result.state);
      setPolicyForm(result.state.policy);
      setNotice(
        `Backup do banco ${result.file_name} gravado e verificado com SHA-256 no cofre. Os objetos físicos do Storage não fazem parte desta cópia.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao gerar o backup no banco de dados.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyBackup(backup: BackupRunRecord) {
    if (busy || blocked || !backup.has_vault_payload) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await securityBackupApi.verifyBackup({
        office_id: office,
        run_id: backup.id,
      });
      setState(result.state);
      setNotice(
        result.verified
          ? `Integridade SHA-256 confirmada para ${backup.file_name} (${result.records_count} registros e ${result.files_count} anexos).`
          : `Divergência detectada em ${backup.file_name}. Gere um novo backup imediatamente.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível verificar a cópia no banco.');
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveEvents(event?: SecurityAlertEvent) {
    if (busy || blocked) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await securityBackupApi.archiveEvents(
        event ? { office_id: office, event_ids: [event.id] } : { office_id: office },
      );
      setState(res.state);
      setNotice(
        res.archived_count > 0
          ? `${res.archived_count} evento(s) de segurança enviado(s) para Arquivados.`
          : 'Nenhum evento pendente para arquivar.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar os eventos de segurança para Arquivados.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveCleanups(run?: CleanupRunRecord) {
    if (busy || blocked) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await securityBackupApi.archiveCleanups(
        run ? { office_id: office, cleanup_ids: [run.id] } : { office_id: office },
      );
      setState(res.state);
      setNotice(
        res.archived_count > 0
          ? `${res.archived_count} registro(s) do histórico de limpezas enviado(s) para Arquivados.`
          : 'Nenhum registro de limpeza pendente para arquivar.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o histórico de limpezas para Arquivados.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveBackups(backup?: BackupRunRecord) {
    if (busy || blocked) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await securityBackupApi.archiveBackups(
        backup ? { office_id: office, backup_ids: [backup.id] } : { office_id: office },
      );
      setState(res.state);
      setNotice(
        res.archived_count > 0
          ? `${res.archived_count} registro(s) de backup enviado(s) para Arquivados.`
          : 'Nenhum registro de backup pendente para arquivar.',
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o registro de backup para Arquivados.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmExportBackup(
    backup: BackupRunRecord,
    preferFolderPicker: boolean,
  ) {
    if (busy || blocked) return;
    const pwd = adminPassword;
    if (pwd.length < 4) {
      setModalError('Informe sua senha de login do super administrador para continuar.');
      return;
    }
    setModalError('');

    // Choose the root and create the configured subfolder before any network await.
    let folder: BackupFolder | null = null;
    let folderPickerUnavailable = false;
    if (preferFolderPicker) {
      const selection = await pickBackupFolder(policyForm.export_folder_name);
      if (selection.kind === 'cancelled') {
        setModalError('Seleção de pasta cancelada. O backup não foi exportado.');
        return;
      }
      if (selection.kind === 'error') {
        setModalError(selection.message);
        return;
      }
      if (selection.kind === 'picked') folder = selection.folder;
      else folderPickerUnavailable = true;
    }

    setError('');
    setNotice('');
    setBusy(true);
    try {
      const exported = await securityBackupApi.exportBackupWithPassword({
        office_id: office,
        run_id: backup.id,
        password: pwd,
        folder_label: folder ? folder.name : undefined,
      });
      const bytes = base64ToUint8Array(exported.archive_base64);
      if (folder) {
        await folder.writeFile(exported.file_name, bytes);
      } else {
        downloadBackupFile(exported.file_name, bytes);
      }
      setAdminPassword('');
      setShowPassword(false);
      setState(exported.state);
      closeModal();
      setNotice(
        folder
          ? `Arquivo único ${exported.file_name} salvo na subpasta "${folder.name}" dentro de "${folder.parentName}", já criptografado com a senha do super administrador. A pasta não tem senha própria.${exported.storage_objects_included ? '' : ' Os objetos físicos do Storage ainda não são incluídos nesta versão.'}`
          : folderPickerUnavailable
            ? `Arquivo único ${exported.file_name} baixado já criptografado com senha (SHA-256 ${exported.sha256.slice(0, 12)}). Este navegador não permite escolher pasta nesta tela; o arquivo não foi baixado sem proteção.${exported.storage_objects_included ? '' : ' Os objetos físicos do Storage ainda não são incluídos nesta versão.'}`
            : `Arquivo único ${exported.file_name} baixado já criptografado com senha (SHA-256 ${exported.sha256.slice(0, 12)}). Use-o em "Restaurar do arquivo .jnbak".${exported.storage_objects_included ? '' : ' Os objetos físicos do Storage ainda não são incluídos nesta versão.'}`,
      );
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Não foi possível exportar o backup com senha.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePreviewRestore() {
    if (busy || blocked) return;
    if (!restoreFile) {
      setModalError('Selecione o arquivo .jnbak exportado anteriormente.');
      return;
    }
    if (restoreFile.size > 24 * 1024 * 1024) {
      setModalError('Arquivo acima do limite de restauração (24 MB).');
      return;
    }
    if (adminPassword.length < 4) {
      setModalError('Informe a senha usada na exportação do arquivo.');
      return;
    }
    setModalError('');
    setRestorePreviewResult(null);
    setRestoreConfirmChecked(false);
    setBusy(true);
    try {
      const archive_base64 = await readFileAsBase64(restoreFile);
      const res = await securityBackupApi.previewRestore({
        office_id: office,
        password: adminPassword,
        archive_base64,
      });
      setRestorePreviewResult(res);
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Não foi possível conferir o arquivo de restauração.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmRestore() {
    if (busy || blocked || !restoreFile || !restorePreviewResult || !restoreConfirmChecked) return;
    setModalError('');
    setBusy(true);
    try {
      const archive_base64 = await readFileAsBase64(restoreFile);
      const res = await securityBackupApi.restore({
        office_id: office,
        password: adminPassword,
        archive_base64,
        confirmed: true,
      });
      setState(res.state);
      closeModal();
      setReloadTick(n => n + 1);
      setNotice(
        `Banco restaurado a partir do arquivo: ${res.rows_inserted} registro(s) recuperado(s) em ${res.tables_restored} tabela(s). Estado anterior guardado no cofre como ${res.pre_restore_file_name}.`,
      );
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Não foi possível restaurar o banco.');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyExportedFileSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || blocked) return;
    if (!verifyFile) {
      setModalError('Selecione um arquivo .jnbak exportado anteriormente.');
      return;
    }
    if (verifyFile.size > 9 * 1024 * 1024) {
      setModalError('Arquivo acima do limite suportado para conferência (9 MB).');
      return;
    }
    if (adminPassword.length < 4) {
      setModalError('Informe a senha do super administrador usada na exportação do arquivo.');
      return;
    }
    setModalError('');
    setVerifyResult(null);
    setBusy(true);
    try {
      const archive_base64 = await readFileAsBase64(verifyFile);
      const res = await securityBackupApi.verifyExportedFile({
        office_id: office,
        password: adminPassword,
        archive_base64,
      });
      setVerifyResult(res);
      setAdminPassword('');
      setShowPassword(false);
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Não foi possível validar o arquivo de backup.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDeleteBackup(backup: BackupRunRecord) {
    if (busy || blocked) return;
    closeModal();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const next = await securityBackupApi.deleteBackup({
        office_id: office,
        run_id: backup.id,
        confirmed: true,
      });
      setState(next);
      setNotice(`Cópia ${backup.file_name} removida do cofre do banco de dados.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível excluir a cópia do cofre.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmExecuteCleanup(createBackupFirst: boolean) {
    if (busy || blocked || selectedCategories.length === 0) return;
    if (selectedItemsTotal <= 0) {
      setError(
        'Nenhum registro elegível foi encontrado para o prazo informado. Ajuste a idade mínima em dias antes de executar a limpeza.',
      );
      return;
    }
    closeModal();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await securityBackupApi.executeCleanup({
        office_id: office,
        categories: selectedCategories,
        min_age_days: cleanupAgeDays,
        create_backup_first: createBackupFirst,
        confirmed: true,
      });
      setState(res.state);
      setReloadTick(n => n + 1);
      setNotice(
        res.removed_items > 0
          ? `Limpeza executada no banco: ${res.removed_items} registro(s) removido(s) (${formatBytesPtBr(res.freed_bytes)} em dados lógicos estimados).`
          : 'A execução foi concluída sem registros elegíveis para remoção.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir a limpeza do banco.');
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
      setError('Revise os intervalos numéricos e o nome da pasta de exportação antes de salvar.');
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
      setNotice('Política de segurança, cofre do banco e limpeza salva com sucesso.');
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
    const estimate = cleanupEstimate?.categories.find(cat => cat.id === id);
    if (!estimate || estimate.count <= 0) return;
    setSelectedCategories(prev =>
      prev.includes(id) ? prev.filter(c => c !== id) : [...prev, id],
    );
  }

  const scoreTone =
    !state ? '' : state.score >= 85 ? 'is-good' : state.score >= 60 ? 'is-warn' : 'is-danger';

  const selectedEstimates =
    cleanupEstimate?.categories.filter(cat => selectedCategories.includes(cat.id)) ?? [];
  const selectedItemsTotal = selectedEstimates.reduce((sum, c) => sum + c.count, 0);
  const selectedBytesTotal = selectedEstimates.reduce((sum, c) => sum + c.reclaimable_bytes, 0);

  const hasRecentVerifiedBackup = Boolean(
    state?.last_verified_backup?.verified_at &&
      state.last_verified_backup.has_vault_payload &&
      Date.now() - Date.parse(state.last_verified_backup.verified_at) < 72 * 3_600_000,
  );
  const needsBackupBeforeCleanup =
    Boolean(state?.policy.require_verified_backup_before_cleanup ?? true) ||
    selectedEstimates.some(c => c.requires_backup);

  const archivesOrigin = {
    office_id: office,
    tab,
    label: 'Voltar à segurança e backup',
  };
  const archivesTargetState = { office_id: office, tab: 'security-backup' };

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
          Backup do Banco
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'cleanup'}
          disabled={dirtyPolicy || locked}
          onClick={() => setTab('cleanup')}
        >
          Limpeza do banco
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
                  <ShieldCheck size={13} aria-hidden="true" /> Índice de segurança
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
                  <Database size={13} aria-hidden="true" /> Cofre no Banco
                </span>
                <strong className="sb-kpi-value">
                  {state?.last_verified_backup ? 'Verificado' : 'Pendente'}
                </strong>
                <span className="sb-kpi-sub">
                  {state?.last_verified_backup
                    ? `${state.usage.vault_backup_count} cópia(s) · ${formatDatePtBr(state.last_verified_backup.verified_at)}`
                    : 'Gere a primeira cópia no banco'}
                </span>
              </div>

              <div className="sb-kpi-card">
                <span className="sb-kpi-label">
                  <KeyRound size={13} aria-hidden="true" /> Exportação com senha
                </span>
                <strong className="sb-kpi-value">
                  {state?.usage.encryption_key_configured ? 'Dupla camada' : 'Senha ativa'}
                </strong>
                <span className="sb-kpi-sub">
                  {state?.usage.encryption_key_configured
                    ? 'AES-256-GCM no banco + senha do super admin'
                    : 'Pasta cifrada com a senha do super admin'}
                </span>
              </div>

              <div className="sb-kpi-card">
                <span className="sb-kpi-label">
                  <HardDrive size={13} aria-hidden="true" /> Espaço recuperável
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
                    <ShieldCheck size={17} aria-hidden="true" /> Blindagem do sistema
                  </h2>
                  <button
                    type="button"
                    className="sb-archive-btn"
                    disabled={busy || blocked}
                    onClick={() => setReloadTick(n => n + 1)}
                  >
                    <RefreshCw size={13} aria-hidden="true" /> Atualizar
                  </button>
                </div>
                <div className="sb-scroll-list">
                  <ul className="sb-check-list">
                    {(state?.checks ?? []).map(check => (
                      <li key={check.id} className="sb-check-item">
                        <span className={`sb-check-dot is-${check.status}`} aria-hidden="true">
                          {check.status === 'ok' ? (
                            <CheckCircle2 size={13} />
                          ) : check.status === 'warning' ? (
                            <AlertTriangle size={13} />
                          ) : (
                            <ShieldAlert size={13} />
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
                </div>
              </article>

              <article className="sb-card">
                <div className="sb-card-head">
                  <h2>
                    <ShieldAlert size={17} aria-hidden="true" /> Eventos de segurança
                  </h2>
                  <div className="sb-card-head-actions">
                    {state && state.alerts.length > 0 && (
                      <button
                        type="button"
                        className="sb-archive-btn"
                        disabled={busy || blocked}
                        onClick={() => void handleArchiveEvents()}
                      >
                        <Archive size={13} aria-hidden="true" /> Enviar para arquivados
                      </button>
                    )}
                  </div>
                </div>
                {state && state.alerts.length > 0 ? (
                  <>
                    <div className="sb-scroll-list">
                      <ul className="sb-event-list">
                        {state.alerts.map(alert => (
                          <li key={alert.id} className="sb-event-item">
                            <div className="sb-event-main">
                              <strong>{alert.summary}</strong>
                              <small>{formatDatePtBr(alert.occurred_at)}</small>
                            </div>
                            <div className="sb-item-side">
                              <span className={`sb-tag is-${alert.severity}`}>
                                {alert.severity === 'critical'
                                  ? 'Crítico'
                                  : alert.severity === 'warning'
                                    ? 'Atenção'
                                    : 'Registro'}
                              </span>
                              <button
                                type="button"
                                className="sb-archive-icon-btn"
                                disabled={busy || blocked}
                                title="Enviar evento para Arquivados"
                                onClick={() => void handleArchiveEvents(alert)}
                              >
                                <Archive size={12} aria-hidden="true" /> Arquivar
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="settings-list-footer">
                      <span>{state.alerts.length} evento(s) ativo(s)</span>
                      {(state.archived_events_count ?? 0) > 0 && (
                        <CrossLink
                          to={paths.settingsArchives}
                          origin={archivesOrigin}
                          state={archivesTargetState}
                          className="sb-archive-link"
                        >
                          Ver {state.archived_events_count} em Arquivados
                        </CrossLink>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="sb-empty">Nenhum evento de segurança ativo.</p>
                    {(state?.archived_events_count ?? 0) > 0 && (
                      <div className="settings-list-footer">
                        <CrossLink
                          to={paths.settingsArchives}
                          origin={archivesOrigin}
                          state={archivesTargetState}
                          className="sb-archive-link"
                        >
                          Ver {state?.archived_events_count} evento(s) em Arquivados
                        </CrossLink>
                      </div>
                    )}
                  </>
                )}
              </article>
            </div>
          </>
        )}

        {tab === 'backup' && (
          <>
            <article className="sb-card is-fixed">
              <div className="sb-card-head">
                <h2>
                  <Database size={17} aria-hidden="true" /> Cofre de Backup no Banco de Dados
                </h2>
                <span className="sb-tag is-verified">Nativo · Sem conta externa</span>
              </div>
              <div className="sb-vault-bar">
                <div className="sb-vault-info">
                  <strong>
                    {state
                      ? `${state.usage.vault_backup_count} cópia(s) armazenada(s) no cofre (${formatBytesPtBr(state.usage.vault_backup_bytes)})`
                      : 'Cofre nativo pronto para uso'}
                  </strong>
                  <small>
                    Retenção: até {policyForm.backup_retention_copies} cópias · Pasta de exportação:{' '}
                    {policyForm.export_folder_name} · Arquivo único .jnbak protegido por senha
                  </small>
                </div>

                <div className="sb-actions-row">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy || blocked}
                    onClick={() => void handleRunBackup()}
                  >
                    Gerar backup do banco
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || blocked}
                    onClick={() => {
                      setModalError('');
                      setAdminPassword('');
                      setVerifyFile(null);
                      setVerifyResult(null);
                      setConfirmDialog({ kind: 'verify_export' });
                    }}
                  >
                    <FileCheck2 size={14} aria-hidden="true" /> Validar .jnbak
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || blocked}
                    onClick={() => {
                      setModalError('');
                      setAdminPassword('');
                      setRestoreFile(null);
                      setRestorePreviewResult(null);
                      setRestoreConfirmChecked(false);
                      setConfirmDialog({ kind: 'restore_backup' });
                    }}
                  >
                    <RotateCcw size={14} aria-hidden="true" /> Restaurar .jnbak
                  </button>
                </div>
              </div>
            </article>

            <article className="sb-card is-stretch">
              <div className="sb-card-head">
                <h2>
                  <HardDrive size={17} aria-hidden="true" /> Cópias salvas e exportação com senha
                </h2>
                <div className="sb-card-head-actions">
                  {state && state.backups.length > 0 && (
                    <button
                      type="button"
                      className="sb-archive-btn"
                      disabled={busy || blocked}
                      onClick={() => void handleArchiveBackups()}
                    >
                      <Archive size={13} aria-hidden="true" /> Enviar para arquivados
                    </button>
                  )}
                </div>
              </div>

              {state && state.backups.length > 0 ? (
                <>
                  <div className="sb-scroll-list">
                    <ul className="sb-backup-list">
                      {state.backups.map(backup => (
                        <li key={backup.id} className="sb-backup-row">
                          <div className="sb-backup-meta">
                            <div className="sb-backup-title">
                              <strong>{backup.file_name}</strong>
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
                              {backup.exported_count > 0 && (
                                <span className="sb-tag is-info">
                                  Exportado {backup.exported_count}x
                                </span>
                              )}
                            </div>
                            <span className="sb-backup-sub">
                              {formatDatePtBr(backup.created_at)} · {backup.records_count} registros ·{' '}
                              {backup.files_count} anexos · {formatBytesPtBr(backup.stored_bytes)} ·{' '}
                              <span className="sb-hash">SHA {backup.sha256.slice(0, 12)}</span>
                            </span>
                          </div>

                          {backup.has_vault_payload && (
                            <div className="sb-actions-row">
                              <button
                                type="button"
                                className="primary-button"
                                disabled={busy || blocked}
                                onClick={() => {
                                  setModalError('');
                                  setAdminPassword('');
                                  setShowPassword(false);
                                  setConfirmDialog({ kind: 'export_backup', backup });
                                }}
                              >
                                <FolderDown size={14} aria-hidden="true" /> Exportar com senha
                              </button>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={busy || blocked}
                                onClick={() => void handleVerifyBackup(backup)}
                              >
                                Verificar
                              </button>
                              <button
                                type="button"
                                className="sb-archive-icon-btn"
                                disabled={busy || blocked}
                                onClick={() => void handleArchiveBackups(backup)}
                              >
                                <Archive size={13} aria-hidden="true" /> Arquivar
                              </button>
                              <button
                                type="button"
                                className="team-text-button"
                                disabled={busy || blocked}
                                onClick={() =>
                                  setConfirmDialog({ kind: 'delete_backup', backup })
                                }
                              >
                                <Trash2 size={13} aria-hidden="true" /> Excluir
                              </button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="settings-list-footer">
                    <span>
                      {state.backups.length} de {state.backups_total} cópia(s) ativa(s)
                    </span>
                    {(state.archived_backups_count ?? 0) > 0 && (
                      <CrossLink
                        to={paths.settingsArchives}
                        origin={archivesOrigin}
                        state={archivesTargetState}
                        className="sb-archive-link"
                      >
                        Ver {state.archived_backups_count} em Arquivados
                      </CrossLink>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="sb-empty">
                    Nenhuma cópia ativa listada. Clique em &ldquo;Gerar backup do banco&rdquo; acima para criar uma cópia verificada.
                  </p>
                  {(state?.archived_backups_count ?? 0) > 0 && (
                    <div className="settings-list-footer">
                      <CrossLink
                        to={paths.settingsArchives}
                        origin={archivesOrigin}
                        state={archivesTargetState}
                        className="sb-archive-link"
                      >
                        Ver {state?.archived_backups_count} backup(s) em Arquivados
                      </CrossLink>
                    </div>
                  )}
                </>
              )}
            </article>
          </>
        )}

        {tab === 'cleanup' && (
          <div className="sb-split-grid">
            <article className="sb-card">
              <div className="sb-card-head">
                <h2>
                  <Database size={17} aria-hidden="true" /> Limpeza do banco
                </h2>
              </div>
              <p className="sb-card-desc">
                Remove convites expirados ou revogados, notificações já lidas e comandos ou eventos técnicos antigos, mantendo clientes, solicitações, financeiro e arquivos protegidos.
              </p>

              <div className="sb-inline-control">
                <label className="team-field">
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
                  className="primary-button"
                  disabled={
                    busy ||
                    blocked ||
                    selectedCategories.length === 0 ||
                    selectedItemsTotal === 0
                  }
                  onClick={() =>
                    setConfirmDialog({
                      kind: 'execute_cleanup',
                      createBackupFirst: !hasRecentVerifiedBackup && needsBackupBeforeCleanup,
                    })
                  }
                >
                  <Trash2 size={15} aria-hidden="true" />
                  {selectedItemsTotal > 0
                    ? `Executar limpeza (${selectedItemsTotal})`
                    : 'Executar limpeza'}
                </button>
              </div>

              <div className="sb-scroll-list">
                <div className="sb-check-list">
                  {(cleanupEstimate?.categories ?? []).map(cat => (
                    <label key={cat.id} className="sb-cleanup-cat">
                      <input
                        type="checkbox"
                        checked={selectedCategories.includes(cat.id)}
                        disabled={busy || blocked || cat.count === 0}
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
                  {cleanupEstimate && cleanupEstimate.total_items === 0 && (
                    <p className="sb-empty">
                      Nenhum registro encontrado com mais de {cleanupEstimate.min_age_days} dias para limpeza.
                    </p>
                  )}
                </div>
              </div>
            </article>

            <article className="sb-card">
              <div className="sb-card-head">
                <h2>
                  <HardDrive size={17} aria-hidden="true" /> Histórico de limpezas
                </h2>
                <div className="sb-card-head-actions">
                  {state && state.cleanups.length > 0 && (
                    <button
                      type="button"
                      className="sb-archive-btn"
                      disabled={busy || blocked}
                      onClick={() => void handleArchiveCleanups()}
                    >
                      <Archive size={13} aria-hidden="true" /> Enviar para arquivados
                    </button>
                  )}
                </div>
              </div>
              {state && state.cleanups.length > 0 ? (
                <>
                  <div className="sb-scroll-list">
                    <ul className="sb-event-list">
                      {state.cleanups.map(run => (
                        <li key={run.id} className="sb-event-item">
                          <div className="sb-event-main">
                            <strong>
                              {run.removed_items} registro(s) · {formatBytesPtBr(run.freed_bytes)}
                            </strong>
                            <small>
                              {formatDatePtBr(run.created_at)}
                              {run.verified_backup_sha256
                                ? ` · Backup SHA ${run.verified_backup_sha256.slice(0, 10)}`
                                : ''}
                            </small>
                          </div>
                          <div className="sb-item-side">
                            <span className="sb-tag is-verified">Concluída</span>
                            <button
                              type="button"
                              className="sb-archive-icon-btn"
                              disabled={busy || blocked}
                              title="Enviar histórico para Arquivados"
                              onClick={() => void handleArchiveCleanups(run)}
                            >
                              <Archive size={12} aria-hidden="true" /> Arquivar
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="settings-list-footer">
                    <span>
                      {state.cleanups.length} de {state.cleanups_total} limpeza(s) ativa(s)
                    </span>
                    {(state.archived_cleanups_count ?? 0) > 0 && (
                      <CrossLink
                        to={paths.settingsArchives}
                        origin={archivesOrigin}
                        state={archivesTargetState}
                        className="sb-archive-link"
                      >
                        Ver {state.archived_cleanups_count} em Arquivados
                      </CrossLink>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="sb-empty">Nenhuma limpeza ativa registrada neste escritório.</p>
                  {(state?.archived_cleanups_count ?? 0) > 0 && (
                    <div className="settings-list-footer">
                      <CrossLink
                        to={paths.settingsArchives}
                        origin={archivesOrigin}
                        state={archivesTargetState}
                        className="sb-archive-link"
                      >
                        Ver {state?.archived_cleanups_count} limpeza(s) em Arquivados
                      </CrossLink>
                    </div>
                  )}
                </>
              )}
            </article>
          </div>
        )}

        {tab === 'policy' && (
          <form className="sb-card sb-policy-form" onSubmit={handleSavePolicy}>
            <div className="sb-card-head">
              <h2>
                <Lock size={17} aria-hidden="true" /> Políticas de segurança, cofre e limpeza
              </h2>
            </div>

            <fieldset
              className="sb-policy-scroll"
              disabled={!state || blocked || locked}
              style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
            >
              <div className="sb-policy-grid">
                <label className="team-field">
                  Inatividade de sessão (min)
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
                  Tentativas antes do bloqueio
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
                  Tempo de bloqueio (min)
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
                  Retenção de auditoria (dias)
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
                  Frequência de backup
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
                  Cópias retidas no cofre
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
                  Pasta de exportação
                  <input
                    type="text"
                    maxLength={80}
                    value={policyForm.export_folder_name}
                    onChange={e =>
                      setPolicyForm({ ...policyForm, export_folder_name: e.target.value })
                    }
                  />
                </label>

                <label className="team-field">
                  Idade mínima de limpeza (dias)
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
              </div>

              <div className="sb-policy-toggles">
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
                  <span>Criptografar cópias no cofre do banco com AES-256-GCM</span>
                </label>

                <label className="sb-toggle-row">
                  <input
                    type="checkbox"
                    checked={policyForm.require_admin_password_export}
                    onChange={e =>
                      setPolicyForm({
                        ...policyForm,
                        require_admin_password_export: e.target.checked,
                      })
                    }
                  />
                  <span>Proteger exportação com a senha do super administrador</span>
                </label>

                <label className="sb-toggle-row sb-policy-wide">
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
                  <span>Exigir backup verificado no cofre do banco antes de qualquer limpeza</span>
                </label>
              </div>
            </fieldset>

            <div className="sb-policy-footer">
              <button
                type="submit"
                className="primary-button"
                disabled={!state || blocked || locked || (!dirtyPolicy && !policyAttempt)}
              >
                {policyAttempt ? 'Confirmar tentativa pendente' : 'Salvar políticas'}
              </button>
              {dirtyPolicy && !policyAttempt && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={locked}
                  onClick={() => state && setPolicyForm(state.policy)}
                >
                  Descartar alterações
                </button>
              )}
            </div>
          </form>
        )}
      </div>

      {confirmDialog?.kind === 'export_backup' && (
        <div
          className="sb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sb-export-backup-title"
        >
          <form
            className="sb-modal-card"
            onSubmit={e => {
              e.preventDefault();
              void handleConfirmExportBackup(confirmDialog.backup, canPickFolder);
            }}
          >
            <h2 id="sb-export-backup-title">Exportar backup protegido por senha</h2>
            <p>
              Informe a <strong>senha de login do super administrador</strong>. O sistema confirma
              sua identidade e criptografa o arquivo único <code>.jnbak</code> com AES-256-GCM antes
              de gravá-lo. Quando suportado, a subpasta configurada é criada antes da exportação.
              A pasta não recebe senha própria; a proteção fica no arquivo.
            </p>
            <div className="sb-modal-box">
              <strong>Cópia selecionada: {confirmDialog.backup.file_name}</strong>
              <span>
                {confirmDialog.backup.records_count} registros · {confirmDialog.backup.files_count}{' '}
                anexos · {formatBytesPtBr(confirmDialog.backup.stored_bytes)}
              </span>
              <span>
                Destino:{' '}
                {canPickFolder
                  ? `Será criada a subpasta "${policyForm.export_folder_name}" dentro do local escolhido.`
                  : 'Download direto do arquivo único .jnbak já criptografado.'}
              </span>
            </div>

            <label className="team-field">
              Senha de login do super administrador
              <div className="sb-password-row">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Digite sua senha de login"
                  value={adminPassword}
                  disabled={busy}
                  required
                  minLength={4}
                  onChange={e => setAdminPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="sb-eye-button"
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  onClick={() => setShowPassword(v => !v)}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>

            {modalError && (
              <p role="alert" className="form-feedback error" style={{ margin: 0 }}>
                {modalError}
              </p>
            )}

            <div className="sb-actions-row">
              <button
                type="submit"
                className="primary-button"
                disabled={busy || adminPassword.length < 4}
              >
                <FolderDown size={15} aria-hidden="true" />{' '}
                {canPickFolder ? 'Escolher pasta e exportar' : 'Exportar arquivo protegido'}
              </button>
              {canPickFolder && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy || adminPassword.length < 4}
                  onClick={() => void handleConfirmExportBackup(confirmDialog.backup, false)}
                >
                  Baixar direto
                </button>
              )}
              <button
                type="button"
                className="team-text-button"
                disabled={busy}
                onClick={closeModal}
              >
                Cancelar
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmDialog?.kind === 'verify_export' && (
        <div
          className="sb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sb-verify-export-title"
        >
          <form className="sb-modal-card" onSubmit={handleVerifyExportedFileSubmit}>
            <h2 id="sb-verify-export-title">Validar arquivo .jnbak exportado</h2>
            <p>
              Selecione um arquivo <code>.jnbak</code> salvo em sua pasta e informe a senha do
              super administrador usada na exportação para comprovar que o backup está íntegro e
              pode ser aberto.
            </p>

            <label className="team-field">
              Arquivo de backup (.jnbak)
              <input
                type="file"
                accept=".jnbak,application/octet-stream"
                disabled={busy}
                onChange={e => {
                  setVerifyFile(e.target.files?.[0] ?? null);
                  setVerifyResult(null);
                  setModalError('');
                }}
              />
            </label>

            <label className="team-field">
              Senha usada na exportação
              <div className="sb-password-row">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="off"
                  placeholder="Digite a senha de proteção do arquivo"
                  value={adminPassword}
                  disabled={busy}
                  required
                  minLength={4}
                  onChange={e => setAdminPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="sb-eye-button"
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  onClick={() => setShowPassword(v => !v)}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>

            {modalError && (
              <p role="alert" className="form-feedback error" style={{ margin: 0 }}>
                {modalError}
              </p>
            )}

            {verifyResult && (
              <div className="sb-verify-ok">
                <strong>
                  <CheckCircle2 size={15} aria-hidden="true" /> Arquivo autêntico e desbloqueado com sucesso
                </strong>
                <span>Escritório: {verifyResult.office_name}</span>
                <span>Gerado em: {formatDatePtBr(verifyResult.exported_at)}</span>
                <span>
                  Conteúdo: {verifyResult.records_count} registros · {verifyResult.files_count}{' '}
                  referências de anexos
                </span>
                <span>
                  SHA-256: <span className="sb-hash">{verifyResult.sha256.slice(0, 24)}…</span>
                </span>
              </div>
            )}

            <div className="sb-actions-row">
              <button
                type="submit"
                className="primary-button"
                disabled={busy || !verifyFile || adminPassword.length < 4}
              >
                <FileCheck2 size={15} aria-hidden="true" /> Verificar arquivo e senha
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={closeModal}
              >
                Fechar
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmDialog?.kind === 'restore_backup' && (
        <div
          className="sb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sb-restore-backup-title"
        >
          <div className="sb-modal-card">
            <h2 id="sb-restore-backup-title">Restaurar banco a partir do arquivo .jnbak</h2>
            <p>
              Selecione o arquivo único <code>.jnbak</code> exportado e informe a senha usada na
              exportação. O sistema confere o conteúdo antes de alterar qualquer registro e grava
              uma cópia do estado atual no cofre do banco imediatamente antes de restaurar.
              Esta versão restaura os registros do banco, mas não os bytes físicos dos objetos do Storage.
            </p>
            <p>
              A restauração substitui os registros atuais das tabelas presentes no arquivo. Dados
              fora dessas tabelas permanecem intactos.
            </p>

            <label className="team-field">
              Arquivo de backup (.jnbak)
              <input
                type="file"
                accept=".jnbak,application/octet-stream"
                disabled={busy}
                onChange={e => {
                  setRestoreFile(e.target.files?.[0] ?? null);
                  setRestorePreviewResult(null);
                  setRestoreConfirmChecked(false);
                  setModalError('');
                }}
              />
            </label>

            <label className="team-field">
              Senha usada na exportação
              <div className="sb-password-row">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="off"
                  placeholder="Digite a senha de proteção do arquivo"
                  value={adminPassword}
                  disabled={busy}
                  required
                  minLength={4}
                  onChange={e => {
                    setAdminPassword(e.target.value);
                    setRestorePreviewResult(null);
                    setRestoreConfirmChecked(false);
                  }}
                />
                <button
                  type="button"
                  className="sb-eye-button"
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                  onClick={() => setShowPassword(v => !v)}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>

            {modalError && (
              <p role="alert" className="form-feedback error" style={{ margin: 0 }}>
                {modalError}
              </p>
            )}

            {restorePreviewResult && (
              <div className="sb-verify-ok">
                <strong>
                  <CheckCircle2 size={15} aria-hidden="true" /> Arquivo desbloqueado e conferido
                </strong>
                <span>Escritório: {restorePreviewResult.office_name}</span>
                <span>Gerado em: {formatDatePtBr(restorePreviewResult.exported_at)}</span>
                <span>
                  Conteúdo: {restorePreviewResult.preview.rows_in_file} registro(s) em{' '}
                  {restorePreviewResult.preview.tables_in_file} tabela(s)
                </span>
                <span>
                  No banco agora: {restorePreviewResult.preview.rows_current} registro(s) nas
                  mesmas tabelas
                </span>
                <span>
                  Arquivos físicos do Storage:{' '}
                  {restorePreviewResult.storage_objects_included
                    ? 'incluídos no arquivo'
                    : 'não incluídos nesta versão'}
                </span>
                {!restorePreviewResult.storage_objects_included && (
                  <span>
                    A restauração recupera os registros e metadados do banco. PDFs e anexos armazenados como objetos externos não serão recriados por este arquivo.
                  </span>
                )}
                <span>
                  SHA-256:{' '}
                  <span className="sb-hash">{restorePreviewResult.sha256.slice(0, 24)}…</span>
                </span>
                {restorePreviewResult.preview.rows_foreign_office > 0 && (
                  <span>
                    Atenção: o arquivo contém {restorePreviewResult.preview.rows_foreign_office}{' '}
                    registro(s) de outro escritório e será recusado.
                  </span>
                )}
              </div>
            )}

            <label className="sb-toggle-row">
              <input
                type="checkbox"
                checked={restoreConfirmChecked}
                disabled={busy || !restorePreviewResult}
                onChange={e => setRestoreConfirmChecked(e.target.checked)}
              />
              <span>
                Confirmo a restauração do banco a partir deste arquivo, ciente de que os
                registros atuais das tabelas incluídas serão substituídos.
              </span>
            </label>

            <div className="sb-actions-row">
              <button
                type="button"
                className="secondary-button"
                disabled={busy || !restoreFile || adminPassword.length < 4}
                onClick={() => void handlePreviewRestore()}
              >
                <Upload size={15} aria-hidden="true" /> Conferir arquivo
              </button>
              <button
                type="button"
                className="sb-danger-button"
                disabled={busy || !restorePreviewResult || !restoreConfirmChecked}
                onClick={() => void handleConfirmRestore()}
              >
                <RotateCcw size={15} aria-hidden="true" /> Restaurar banco agora
              </button>
              <button
                type="button"
                className="team-text-button"
                disabled={busy}
                onClick={closeModal}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDialog?.kind === 'delete_backup' && (
        <div
          className="sb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sb-confirm-delete-title"
        >
          <div className="sb-modal-card">
            <h2 id="sb-confirm-delete-title">Confirmar exclusão no cofre do banco</h2>
            <p>
              Você está prestes a remover permanentemente esta cópia do cofre do banco de dados
              para liberar espaço. Cópias já exportadas em suas pastas locais permanecem intactas.
            </p>
            <div className="sb-modal-box">
              <strong>Arquivo: {confirmDialog.backup.file_name}</strong>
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
                Excluir do cofre
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={closeModal}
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
            <h2 id="sb-confirm-cleanup-title">Confirmar limpeza do banco</h2>
            <p>
              Somente convites expirados ou revogados, notificações já lidas e registros técnicos
              auxiliares com mais de <strong>{cleanupAgeDays} dias</strong> serão excluídos.
              Clientes, solicitações, caixa, cobranças, documentos válidos, arquivamentos e auditoria
              permanecem intactos.
            </p>
            <div className="sb-modal-box">
              <strong>
                Itens selecionados: {selectedItemsTotal} registro(s) ·{' '}
                {formatBytesPtBr(selectedBytesTotal)}
              </strong>
              <span>
                {confirmDialog.createBackupFirst
                  ? 'Um backup do banco será gravado e verificado imediatamente antes da limpeza.'
                  : 'Backup do banco verificado no cofre nas últimas 72 horas.'}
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
                {confirmDialog.createBackupFirst
                  ? 'Gerar backup e executar limpeza'
                  : 'Confirmar e executar limpeza'}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={closeModal}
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
