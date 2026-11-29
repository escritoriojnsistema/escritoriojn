import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { Navigate } from 'react-router-dom';
import {
  Download,
  Eye,
  Filter,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import {
  auditActionLabel,
  auditActionNames,
  emptyAuditFilters,
  type ArchiveEntry,
  type AuditEvent,
  type AuditFilters,
  type AuditPolicy,
  type AuditView,
  type GovernancePage as PageData,
} from '../../../shared/governance';
import { uuidPattern } from '../../../shared/access';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { AuditDetail } from './AuditDetail';
import { governanceApi, governanceError, GovernanceError } from './api';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  SETTINGS_AUTO_LOAD_CAP,
  SETTINGS_BATCH_SIZE,
  shouldLoadMoreSettingsPages,
} from '../settings/settingsListModel';
import '../team/team.css';
import '../settings/settings.css';
import './governance.css';

type AccumulatedGovernance = {
  items: (AuditEvent | ArchiveEntry)[];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
  pageSize: number;
};

const when = (value: string) =>
  new Date(value).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

export default function GovernancePage({
  mode,
  embedded = false,
  officeId,
  onPendingChange,
}: {
  mode: 'audit' | 'archives';
  embedded?: boolean;
  officeId?: string;
  onPendingChange?: (pending: boolean) => void;
}) {
  const auth = useAuth();
  const capability = mode === 'audit' ? 'audit.read' : 'archives.manage';
  const contexts = auth.contexts.filter(
    c => c.role_code !== 'client' && c.permissions.includes(capability),
  );
  const [selectedOffice, setSelectedOffice] = useState('');
  const context =
    contexts.find(c => c.office_id === (officeId ?? selectedOffice)) ??
    contexts[0];
  const office = context?.office_id ?? '';
  const scope = `${mode}:${office}:${context?.user_id ?? ''}:${auth.sessionKey}`;
  const authority = `${auth.status}:${scope}:${context?.role_code}:${[
    ...(context?.permissions ?? []),
  ]
    .sort()
    .join(',')}`;
  const scopeRef = useRef(authority);
  scopeRef.current = authority;
  const pending = useRef<AbortController | null>(null);
  const policyEdited = useRef(false);

  const [view, setView] = useState<AuditView>('recent');
  const [tools, setTools] = useState(false);
  const [policy, setPolicy] = useState<{ scope: string; data: AuditPolicy }>();
  const [days, setDays] = useState(90);
  const [protocol, setProtocol] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const canManage =
    !!context &&
    ['owner', 'admin'].includes(context.role_code) &&
    context.permissions.includes('audit.manage');
  const canArchive =
    !!context &&
    ['owner', 'admin'].includes(context.role_code) &&
    context.permissions.includes('audit.archives');

  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState('archived');
  const [filters, setFilters] = useState<AuditFilters>(emptyAuditFilters);
  const [draft, setDraft] = useState<AuditFilters>(emptyAuditFilters);
  const [filtering, setFiltering] = useState(false);
  const [detail, setDetail] = useState<{
    scope: string;
    event: AuditEvent;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [mutationError, setMutationError] = useState<GovernanceError>();

  useEffect(() => {
    onPendingChange?.(busy);
    return () => onPendingChange?.(false);
  }, [busy, onPendingChange]);

  const key = `${authority}:${status}:${view}:${JSON.stringify(filters)}:${revision}`;
  const activeKeyRef = useRef(key);
  activeKeyRef.current = key;
  const loadingMore = useRef(false);

  const [resource, setResource] = useState<{
    key: string;
    data?: AccumulatedGovernance;
    error?: GovernanceError;
  }>({ key: '' });

  useEffect(() => {
    scopeRef.current = authority;
    policyEdited.current = false;
    setDays(90);
    return () => {
      scopeRef.current = '';
      pending.current?.abort();
    };
  }, [authority]);

  const loadMore = useCallback(
    (nextPage: number, expectedKey: string) => {
      if (
        !office ||
        auth.status !== 'authorized' ||
        loadingMore.current ||
        activeKeyRef.current !== expectedKey
      ) {
        return;
      }
      loadingMore.current = true;
      const promise: Promise<PageData<AuditEvent> | PageData<ArchiveEntry>> =
        mode === 'audit'
          ? governanceApi.audit(
              office,
              nextPage,
              SETTINGS_BATCH_SIZE,
              filters,
              undefined,
              view,
            )
          : governanceApi.archives(
              office,
              nextPage,
              SETTINGS_BATCH_SIZE,
              status,
            );
      void promise
        .then(nextData => {
          if (activeKeyRef.current !== expectedKey) return;
          setResource(previous => {
            if (previous.key !== expectedKey || !previous.data) return previous;
            return {
              key: expectedKey,
              data: {
                items: mergeUniqueById(
                  previous.data.items,
                  nextData.items as (AuditEvent | ArchiveEntry)[],
                ),
                total: nextData.total,
                loadedPage: nextPage,
                lastBatchSize: nextData.items.length,
                pageSize: nextData.page_size || SETTINGS_BATCH_SIZE,
              },
            };
          });
        })
        .catch(() => {
          // Keep already loaded rows on background batch failure.
        })
        .finally(() => {
          if (activeKeyRef.current === expectedKey) {
            loadingMore.current = false;
          }
        });
    },
    [office, auth.status, mode, filters, view, status],
  );

  useEffect(() => {
    if (!office || auth.status !== 'authorized') return;
    loadingMore.current = false;
    const expectedKey = key;
    const controller = new AbortController();
    const promise: Promise<PageData<AuditEvent> | PageData<ArchiveEntry>> =
      mode === 'audit'
        ? governanceApi.audit(
            office,
            1,
            SETTINGS_BATCH_SIZE,
            filters,
            controller.signal,
            view,
          )
        : governanceApi.archives(
            office,
            1,
            SETTINGS_BATCH_SIZE,
            status,
            controller.signal,
          );
    void promise
      .then(firstPage => {
        if (!controller.signal.aborted) {
          setResource({
            key: expectedKey,
            data: {
              items: firstPage.items as (AuditEvent | ArchiveEntry)[],
              total: firstPage.total,
              loadedPage: 1,
              lastBatchSize: firstPage.items.length,
              pageSize: firstPage.page_size || SETTINGS_BATCH_SIZE,
            },
          });
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setResource({ key: expectedKey, error: governanceError(cause) });
        }
      });
    return () => {
      controller.abort();
      if (activeKeyRef.current === expectedKey) {
        loadingMore.current = false;
      }
    };
  }, [office, mode, filters, status, revision, auth.status, key, view]);

  useEffect(() => {
    if (mode !== 'audit' || !office || auth.status !== 'authorized') return;
    const controller = new AbortController();
    const started = authority;
    void governanceApi
      .policy(office, controller.signal)
      .then(data => {
        if (!controller.signal.aborted && scopeRef.current === started) {
          setPolicy({ scope: started, data });
          if (!policyEdited.current) setDays(data.days);
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && scopeRef.current === started) {
          setMutationError(governanceError(cause));
        }
      });
    return () => controller.abort();
  }, [authority, office, mode, revision, auth.status]);

  const data = resource.key === key ? resource.data : undefined;
  const error = resource.key === key ? resource.error : undefined;
  const fatal = [error, mutationError].find(
    e => e?.status === 401 || e?.status === 403,
  );

  useEffect(() => {
    if (!data) return;
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: data.items.length,
        total: data.total,
        lastBatchSize: data.lastBatchSize,
        pageSize: data.pageSize,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      })
    ) {
      loadMore(data.loadedPage + 1, key);
    }
  }, [data, key, loadMore]);

  function handleListScroll(event: UIEvent<HTMLDivElement>) {
    if (!data) return;
    const el = event.currentTarget;
    if (
      !isNearScrollBottom({
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
      })
    ) {
      return;
    }
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: data.items.length,
        total: data.total,
        lastBatchSize: data.lastBatchSize,
        pageSize: data.pageSize,
      })
    ) {
      loadMore(data.loadedPage + 1, key);
    }
  }

  function reload() {
    setDetail(null);
    setMutationError(undefined);
    setRevision(v => v + 1);
  }

  function apply(event: FormEvent) {
    event.preventDefault();
    if (draft.actor_id && !uuidPattern.test(draft.actor_id)) {
      setMutationError(new GovernanceError(422));
      return;
    }
    setFilters({ ...draft });
    setFiltering(false);
    setDetail(null);
    setMutationError(undefined);
    setFeedback('');
  }

  async function exportEvents() {
    if (busy) return;
    const started = authority;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFeedback('');
    setMutationError(undefined);
    try {
      const result = await governanceApi.export(
        office,
        filters,
        controller.signal,
        view,
      );
      if (controller.signal.aborted || scopeRef.current !== started) return;
      if (result.blob.type !== 'application/pdf') {
        throw new GovernanceError(503);
      }
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${result.protocol}.pdf`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback(
        `PDF completo registrado: ${result.count} eventos. Protocolo ${result.protocol}.`,
      );
      setProtocol(result.protocol);
      setRevision(v => v + 1);
    } catch (cause) {
      if (!controller.signal.aborted && scopeRef.current === started) {
        setMutationError(governanceError(cause));
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function savePolicy() {
    if (busy || policy?.scope !== authority) return;
    const started = authority;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFeedback('');
    setMutationError(undefined);
    try {
      const result = await governanceApi.setPolicy(
        office,
        days,
        policy.data.version,
        controller.signal,
      );
      if (controller.signal.aborted || scopeRef.current !== started) return;
      policyEdited.current = false;
      setDays(result.days);
      setPolicy({ scope: started, data: result });
      setFeedback('Prazo salvo. Todo o histórico foi preservado.');
      setRevision(v => v + 1);
    } catch (cause) {
      if (!controller.signal.aborted && scopeRef.current === started) {
        setMutationError(governanceError(cause));
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function verifyPdf() {
    if (busy || !file) return;
    const id = /^JN-AUD-([0-9a-f-]{36})$/i.exec(protocol)?.[1];
    if (!id || !uuidPattern.test(id) || file.size > 3 * 1024 * 1024) {
      setMutationError(new GovernanceError(422));
      return;
    }
    const started = authority;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFeedback('');
    setMutationError(undefined);
    try {
      const bytes = await file.arrayBuffer();
      const sha = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        b => b.toString(16).padStart(2, '0'),
      ).join('');
      if (controller.signal.aborted || scopeRef.current !== started) return;
      const result = await governanceApi.verify(
        office,
        id,
        sha,
        controller.signal,
      );
      if (controller.signal.aborted || scopeRef.current !== started) return;
      setFeedback(
        result.match
          ? `Integridade confirmada: o PDF corresponde ao relatório canônico de ${result.count} eventos.`
          : 'Integridade não confirmada: o arquivo difere do relatório canônico.',
      );
    } catch (cause) {
      if (!controller.signal.aborted && scopeRef.current === started) {
        setMutationError(governanceError(cause));
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  async function restore(entry: ArchiveEntry) {
    if (
      busy ||
      !window.confirm(
        'Restaurar esta referência? O acesso continuará inativo e só poderá ser reativado pela gestão.',
      )
    ) {
      return;
    }
    const started = authority;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFeedback('');
    setMutationError(undefined);
    try {
      await governanceApi.restore(office, entry.id, controller.signal);
      if (controller.signal.aborted || scopeRef.current !== started) return;
      setFeedback('Referência restaurada. O acesso continua inativo.');
      reload();
    } catch (cause) {
      if (!controller.signal.aborted && scopeRef.current === started) {
        setMutationError(governanceError(cause));
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  if (auth.status === 'loading') return <OperationalFeedback status="loading" />;
  if (auth.status === 'signedOut' || auth.status === 'expired') {
    return <Navigate replace to={paths.team} />;
  }
  if (auth.status !== 'authorized' || !context) {
    return (
      <OperationalFeedback
        status={auth.status === 'unavailable' ? 'unavailable' : 'denied'}
      />
    );
  }

  const selected = detail?.scope === authority ? detail.event : null;
  const auditItems =
    mode === 'audit' ? (data?.items as AuditEvent[] | undefined) : undefined;
  const archives =
    mode === 'archives'
      ? (data?.items as ArchiveEntry[] | undefined)
      : undefined;

  const content = (
    <div
      className={`governance-main${
        embedded ? ' is-embedded' : ' is-viewport-screen'
      }`}
    >
      {!embedded && (
        <div className="settings-header-row">
          <OperationHeading
            context={context}
            title={mode === 'audit' ? 'Auditoria' : 'Arquivados'}
            description={
              mode === 'audit'
                ? 'Histórico de ações do escritório.'
                : 'Referências preservadas, sem excluir o histórico.'
            }
            showRole={false}
          />
          {contexts.length > 1 && !officeId && (
            <label className="settings-office-select">
              <span>Escritório</span>
              <select
                value={office}
                disabled={busy}
                onChange={e => {
                  setSelectedOffice(e.target.value);
                  setView('recent');
                  setProtocol('');
                  setFile(null);
                  setTools(false);
                  setDetail(null);
                  setFeedback('');
                  setMutationError(undefined);
                }}
              >
                {contexts.map(c => (
                  <option key={c.office_id} value={c.office_id}>
                    {c.office_name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {fatal ? (
        <div className="team-empty">
          <p role="alert" className="form-feedback error">
            {fatal.message}
          </p>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              reload();
              auth.refresh();
            }}
          >
            <RefreshCw size={18} aria-hidden="true" />
            Verificar acesso novamente
          </button>
        </div>
      ) : selected ? (
        <div className="governance-detail-frame">
          <AuditDetail
            event={selected}
            onBack={() => setDetail(null)}
            onActor={actor => {
              setFilters({ ...emptyAuditFilters, actor_id: actor });
              setDraft({ ...emptyAuditFilters, actor_id: actor });
              setDetail(null);
            }}
          />
        </div>
      ) : (
        <>
          {mode === 'audit' && (
            <>
              <div className="audit-controls">
                <nav className="audit-tabs" aria-label="Histórico de auditoria">
                  <button
                    type="button"
                    className="team-text-button"
                    aria-current={view === 'recent' ? 'page' : undefined}
                    disabled={busy}
                    onClick={() => {
                      setView('recent');
                      setDetail(null);
                      setFeedback('');
                    }}
                  >
                    Recentes
                  </button>
                  {canArchive && (
                    <button
                      type="button"
                      className="team-text-button"
                      aria-current={view === 'archived' ? 'page' : undefined}
                      disabled={busy}
                      onClick={() => {
                        setView('archived');
                        setDetail(null);
                        setFeedback('');
                      }}
                    >
                      Arquivados
                    </button>
                  )}
                </nav>
                <button
                  type="button"
                  className="team-text-button"
                  disabled={busy}
                  aria-expanded={tools}
                  aria-controls="audit-tools"
                  onClick={() => setTools(v => !v)}
                >
                  Relatórios e prazo
                </button>
              </div>
              {tools && (
                <section
                  id="audit-tools"
                  className="audit-tools"
                  aria-label="Relatórios e arquivamento"
                >
                  {policy?.scope === authority && (
                    <p className="team-hint">
                      Recentes: últimos {policy.data.days} dias. Arquivados
                      permanecem guardados; aumentar o prazo conserva os já
                      arquivados.
                    </p>
                  )}
                  {canManage && (
                    <form
                      onSubmit={e => {
                        e.preventDefault();
                        void savePolicy();
                      }}
                      className="audit-policy-form"
                    >
                      <label className="team-field">
                        Arquivar após
                        <select
                          value={days}
                          disabled={busy}
                          onChange={e => {
                            policyEdited.current = true;
                            setDays(Number(e.target.value));
                          }}
                        >
                          <option value={30}>30 dias</option>
                          <option value={60}>60 dias</option>
                          <option value={90}>90 dias</option>
                        </select>
                      </label>
                      <button
                        className="team-text-button"
                        disabled={
                          busy ||
                          policy?.scope !== authority ||
                          days === policy?.data.days
                        }
                        type="submit"
                      >
                        Salvar prazo
                      </button>
                    </form>
                  )}
                  {context.permissions.includes('audit.export') && (
                    <form
                      className="audit-verify-form"
                      onSubmit={e => {
                        e.preventDefault();
                        void verifyPdf();
                      }}
                    >
                      <h2>Verificar PDF</h2>
                      <label className="team-field">
                        Protocolo do relatório
                        <input
                          value={protocol}
                          maxLength={43}
                          required
                          placeholder="JN-AUD-…"
                          disabled={busy}
                          onChange={e => setProtocol(e.target.value)}
                        />
                      </label>
                      <label className="team-field">
                        Arquivo PDF
                        <input
                          type="file"
                          accept="application/pdf,.pdf"
                          required
                          disabled={busy}
                          onChange={e => setFile(e.target.files?.[0] ?? null)}
                        />
                      </label>
                      <button
                        className="team-text-button"
                        type="submit"
                        disabled={busy || !file || !protocol}
                      >
                        Verificar PDF
                      </button>
                      <p className="team-hint">
                        O arquivo permanece no dispositivo. A verificação
                        compara o PDF com a versão canônica do sistema. Detecta
                        alterações; não impede edição ou conversão.
                      </p>
                    </form>
                  )}
                </section>
              )}
            </>
          )}

          <div className="governance-toolbar">
            {mode === 'audit' ? (
              <button
                type="button"
                className="team-text-button"
                aria-label="Filtros"
                aria-expanded={filtering}
                aria-controls="audit-filters"
                disabled={busy}
                onClick={() => setFiltering(v => !v)}
              >
                <Filter size={19} aria-hidden="true" />
                Filtros
                {Object.values(filters).some(Boolean) && (
                  <span aria-label="Filtros aplicados"> · ativos</span>
                )}
              </button>
            ) : (
              <label
                className="team-field governance-state"
                htmlFor="archive-status"
              >
                Estado do arquivo
                <select
                  id="archive-status"
                  value={status}
                  disabled={busy}
                  onChange={e => {
                    setStatus(e.target.value);
                    setFeedback('');
                  }}
                >
                  <option value="archived">Arquivados</option>
                  <option value="restored">Restaurados</option>
                </select>
              </label>
            )}
            <div className="team-actions">
              <button
                type="button"
                className="operation-icon-button"
                aria-label="Atualizar lista"
                title="Atualizar lista"
                disabled={busy}
                onClick={reload}
              >
                <RefreshCw size={19} aria-hidden="true" />
              </button>
              {mode === 'audit' &&
                context.permissions.includes('audit.export') && (
                  <button
                    type="button"
                    className="team-text-button"
                    aria-label="Exportar"
                    title="Exportar"
                    disabled={busy || !data}
                    onClick={() => void exportEvents()}
                  >
                    <Download size={19} aria-hidden="true" />
                    <span className="governance-button-label">Exportar</span>
                  </button>
                )}
            </div>
          </div>

          {filtering && mode === 'audit' && (
            <form
              id="audit-filters"
              className="governance-filters"
              onSubmit={apply}
            >
              <label className="team-field" htmlFor="audit-action">
                Ação
                <select
                  id="audit-action"
                  value={draft.action}
                  onChange={e =>
                    setDraft({ ...draft, action: e.target.value })
                  }
                >
                  <option value="">Todas</option>
                  {Object.entries(auditActionNames).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="team-field" htmlFor="audit-actor">
                Responsável (referência)
                <input
                  id="audit-actor"
                  value={draft.actor_id}
                  maxLength={36}
                  pattern={uuidPattern.source}
                  placeholder="Referência ou vazio"
                  onChange={e =>
                    setDraft({ ...draft, actor_id: e.target.value })
                  }
                />
              </label>
              <label className="team-field" htmlFor="audit-from">
                De
                <input
                  id="audit-from"
                  type="date"
                  value={draft.from}
                  onChange={e => setDraft({ ...draft, from: e.target.value })}
                />
              </label>
              <label className="team-field" htmlFor="audit-until">
                Até
                <input
                  id="audit-until"
                  type="date"
                  min={draft.from || undefined}
                  value={draft.until}
                  onChange={e => setDraft({ ...draft, until: e.target.value })}
                />
              </label>
              <p className="team-hint">
                Datas em UTC. No detalhe de um evento, use Eventos desta pessoa
                para filtrar pelo responsável.
              </p>
              <div className="team-actions">
                <button className="primary-button" type="submit">
                  <Search size={18} aria-hidden="true" />
                  Aplicar filtros
                </button>
                <button
                  className="team-text-button"
                  type="button"
                  onClick={() => {
                    setDraft(emptyAuditFilters);
                    setFilters(emptyAuditFilters);
                    setFiltering(false);
                    setMutationError(undefined);
                  }}
                >
                  Limpar filtros
                </button>
              </div>
            </form>
          )}

          {feedback && (
            <p role="status" className="form-feedback">
              {feedback}
            </p>
          )}
          {mutationError && (
            <p role="alert" className="form-feedback error">
              {mutationError.message}
            </p>
          )}

          <div className="governance-results">
            {error ? (
              <div className="team-empty">
                <p role="alert" className="form-feedback error">
                  {error.message}
                </p>
                <button
                  type="button"
                  className="team-text-button"
                  onClick={reload}
                >
                  <RefreshCw size={18} aria-hidden="true" />
                  Tentar novamente
                </button>
              </div>
            ) : !data ? null : (
              <div className="governance-results-card">
                <div
                  className="governance-list-scroll"
                  onScroll={handleListScroll}
                >
                  {data.items.length === 0 ? (
                    <p className="team-empty">
                      Nenhum registro encontrado. Confira os filtros.
                    </p>
                  ) : (
                    <ul
                      className="governance-list"
                      aria-label={
                        mode === 'audit'
                          ? 'Eventos de auditoria'
                          : 'Referências arquivadas'
                      }
                    >
                      {auditItems?.map(event => (
                        <li key={event.id}>
                          <div>
                            <strong>{auditActionLabel(event.action)}</strong>
                            <small>
                              {event.actor_name} ·{' '}
                              <time dateTime={event.occurred_at}>
                                {when(event.occurred_at)}
                              </time>
                            </small>
                          </div>
                          <button
                            type="button"
                            className="operation-icon-button"
                            aria-label="Ver evento"
                            title="Ver evento"
                            onClick={() =>
                              setDetail({ scope: authority, event })
                            }
                          >
                            <Eye size={20} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                      {archives?.map(entry => (
                        <li key={entry.id}>
                          <div>
                            <strong>
                              {entry.target_label || 'Nome não informado'}
                            </strong>
                            <small title={entry.target_id}>
                              Referência {entry.target_id}
                            </small>
                            <small>
                              <time
                                dateTime={entry.restored_at ?? entry.archived_at}
                              >
                                {when(entry.restored_at ?? entry.archived_at)}
                              </time>
                              {entry.restored_at
                                ? ' · Restaurado'
                                : ' · Arquivado'}
                            </small>
                          </div>
                          {!entry.restored_at && (
                            <button
                              type="button"
                              className="team-text-button"
                              disabled={busy}
                              aria-label="Restaurar referência"
                              title="Restaurar referência"
                              onClick={() => void restore(entry)}
                            >
                              <RotateCcw size={20} aria-hidden="true" />
                              <span className="governance-button-label">
                                Restaurar
                              </span>
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="settings-list-footer">
                  <span>
                    {formatSettingsTotal(
                      data.total,
                      mode === 'audit' ? 'evento' : 'registro',
                      mode === 'audit' ? 'eventos' : 'registros',
                    )}
                  </span>
                </div>
              </div>
            )}
            {mode === 'archives' && (
              <p className="governance-note">
                Restaurar mantém o acesso inativo.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );

  return embedded ? (
    content
  ) : (
    <OperationLayout busy={busy} viewportLock>
      {content}
    </OperationLayout>
  );
}
