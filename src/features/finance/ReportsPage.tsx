import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { Link, Navigate } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import {
  reportCriteria,
  reportKindNames,
  reportMoney,
  reportSummaryKeys,
  reportSummaryNames,
  reportViewNames,
  validReportFilters,
  validReportTimezone,
  type ReportContext,
  type ReportFilters,
  type ReportOptions,
  type ReportPage,
  type ReportRow,
} from '../../../shared/finance19';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from '../cash/cashListModel';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { CrossLink } from '../operation/CrossLink';
import {
  financeApi,
  financeError,
  saveFinancialDownload,
  type FinanceError,
} from './api';
import { ReportOptionField } from './ReportOptionField';
import '../team/team.css';
import '../customers/customers.css';
import '../cash/cash.css';
import './finance.css';

function dateInZone(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: string) => parts.find(p => p.type === type)!.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function nextDate(date: string) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function initialFilters(timezone: string): ReportFilters {
  const date = dateInZone(timezone);
  return {
    view: 'obligations',
    scope: 'own',
    from_date: date,
    until_date: nextDate(date),
    unit_id: null,
    operator_id: null,
    service_id: null,
    payment_type: 'all',
    account_id: null,
    status: 'all',
    customer_id: null,
  };
}

const statuses: Record<string, string> = {
  all: 'Todas',
  open: 'Aberto',
  paid: 'Pago',
  cancelled: 'Cancelado',
  zero: 'Sem cobrança',
  confirmed: 'Confirmado',
  closed: 'Fechado',
};

type ReportState = {
  page: ReportPage;
  loadedPage: number;
  lastBatchSize: number;
};

export default function ReportsPage({
  embedded = false,
  office: fixedOffice,
}: {
  embedded?: boolean;
  office?: string;
} = {}) {
  const auth = useAuth();
  const [office, setOffice] = useState('');
  const contexts = auth.contexts.filter(
    c =>
      c.role_code !== 'client' &&
      ['cash.read', 'finance.reports.read'].every(p =>
        c.permissions.includes(p),
      ),
  );
  const context =
    contexts.find(c => c.office_id === (fixedOffice ?? office)) ?? contexts[0];

  if (auth.status === 'loading') {
    return <OperationalFeedback status="loading" />;
  }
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

  return (
    <ReportsWorkspace
      key={JSON.stringify([
        auth.sessionKey,
        context.office_id,
        context.role_code,
        [...context.permissions].sort(),
      ])}
      context={context}
      contexts={contexts}
      embedded={embedded}
      onOffice={setOffice}
    />
  );
}

function ReportsWorkspace({
  context,
  contexts,
  embedded,
  onOffice,
}: {
  context: AccessContext;
  contexts: AccessContext[];
  embedded: boolean;
  onOffice: (id: string) => void;
}) {
  const office = context.office_id;
  const [access, setAccess] = useState<ReportContext>();
  const [draft, setDraft] = useState<ReportFilters>();
  const [filters, setFilters] = useState<ReportFilters>();
  const [reportState, setReportState] = useState<ReportState>();
  const [revision, setRevision] = useState(0);
  const [contextRevision, setContextRevision] = useState(0);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [extraFilters, setExtraFilters] = useState(false);
  const [error, setError] = useState<FinanceError>();
  const [feedback, setFeedback] = useState('');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settingsMode, setSettingsMode] = useState(false);
  const [timezone, setTimezone] = useState('UTC');
  const [reason, setReason] = useState('');

  const alive = useRef(true);
  const contextRead = useRef<AbortController | null>(null);
  const read = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const readSeq = useRef(0);
  const exportAttempt = useRef<{ signature: string; key: string } | undefined>(
    undefined,
  );
  const settingAttempt = useRef<{ signature: string; key: string } | undefined>(
    undefined,
  );

  const data = reportState?.page;
  const blocked = error?.status === 401 || error?.status === 403;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      contextRead.current?.abort();
      read.current?.abort();
      mutation.current?.abort();
    };
  }, []);

  const fail = useCallback((cause: unknown) => {
    const e = financeError(cause);
    setError(e);
    if ([401, 403, 404].includes(e.status)) {
      contextRead.current?.abort();
      read.current?.abort();
      mutation.current?.abort();
      setReading(false);
      setFeedback('');
      setAccess(undefined);
      setReportState(undefined);
      setDraft(undefined);
      setFilters(undefined);
      setLabels({});
      setExtraFilters(false);
      setSettingsMode(false);
      setTimezone('UTC');
      setReason('');
      exportAttempt.current = undefined;
      settingAttempt.current = undefined;
    }
  }, []);

  useEffect(() => {
    if (blocked) return;
    const c = new AbortController();
    contextRead.current = c;
    void financeApi
      .reportContext(office, c.signal)
      .then(value => {
        if (!c.signal.aborted) {
          setAccess(value);
          setDraft(old => old ?? initialFilters(value.settings.timezone));
          setFilters(old => old ?? initialFilters(value.settings.timezone));
          setError(undefined);
        }
      })
      .catch(cause => {
        if (!c.signal.aborted) fail(cause);
      });
    return () => c.abort();
  }, [office, contextRevision, blocked, fail]);

  const filterKey = JSON.stringify(filters);

  useEffect(() => {
    if (blocked || !filters || !access) return;
    const c = new AbortController();
    read.current = c;
    loadingMoreRef.current = false;
    const seq = ++readSeq.current;
    setReading(true);

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        financeApi.report(office, filters, targetPage, signal),
      getItems: page => page.items,
      getTotal: page => page.total,
      getKey: row => `${row.kind}:${row.id}`,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: c.signal,
      isFatalError: cause => {
        const st = financeError(cause).status;
        return st === 401 || st === 403 || st === 404;
      },
      onProgress: progress => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setReportState({
            page: {
              ...progress.firstPage,
              items: progress.items,
              total: progress.total,
              page: 1,
            },
            loadedPage: progress.loadedPage,
            lastBatchSize: progress.lastBatchSize,
          });
          setError(undefined);
        }
      },
    })
      .then(result => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setReportState({
            page: {
              ...result.firstPage,
              items: result.items,
              total: result.total,
              page: 1,
            },
            loadedPage: result.loadedPage,
            lastBatchSize: result.lastBatchSize,
          });
          setError(undefined);
        }
      })
      .catch(cause => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          fail(cause);
        }
      })
      .finally(() => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setReading(false);
        }
      });

    return () => c.abort();
  }, [
    office,
    filterKey,
    revision,
    access?.settings.version,
    access?.settings.timezone,
    blocked,
    fail,
  ]);

  const loadMore = useCallback(async () => {
    if (
      !reportState ||
      !filters ||
      blocked ||
      mutation.current ||
      loadingMoreRef.current
    ) {
      return;
    }
    if (
      !shouldLoadMoreCashPages({
        loadedCount: reportState.page.items.length,
        total: reportState.page.total,
        lastBatchSize: reportState.lastBatchSize,
        pageSize: CASH_LIST_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreRef.current = true;
    const seq = readSeq.current;
    const nextPage = reportState.loadedPage + 1;
    const signal = read.current?.signal;
    try {
      const next = await financeApi.report(
        office,
        filters,
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setReportState(prev => {
        if (!prev) return prev;
        return {
          page: {
            ...prev.page,
            items: mergeItemsByKey(
              prev.page.items,
              next.items,
              row => `${row.kind}:${row.id}`,
            ),
            total: next.total,
            page: 1,
          },
          loadedPage: nextPage,
          lastBatchSize: next.items.length,
        };
      });
    } catch {
      // Preserve loaded report rows on transient failure
    } finally {
      loadingMoreRef.current = false;
    }
  }, [reportState, filters, blocked, office]);

  const handleRowsScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMore();
      }
    },
    [loadMore],
  );

  const canExport =
    !!access?.can_export &&
    context.permissions.includes('finance.reports.export');
  const canManage =
    !!access?.settings.can_manage &&
    ['owner', 'admin'].includes(context.role_code) &&
    context.permissions.includes('finance.reports.manage');
  const changed =
    !!draft && JSON.stringify(draft) !== JSON.stringify(data?.filters);
  const confirmed =
    !!data &&
    JSON.stringify(data.filters) === filterKey &&
    data.timezone === access?.settings.timezone;
  const locked = busy || reading;

  function apply(event: FormEvent) {
    event.preventDefault();
    if (busy || !draft) return;
    if (!validReportFilters(draft)) {
      setFeedback(
        'Confira as datas reais e o intervalo de um a 366 dias, com fim exclusivo.',
      );
      return;
    }
    setFilters({ ...draft });
    setRevision(n => n + 1);
    setFeedback('');
    setError(undefined);
  }

  function changeView(view: ReportFilters['view']) {
    setDraft(old =>
      old
        ? {
            ...old,
            view,
            unit_id: null,
            service_id: null,
            payment_type: 'all',
            account_id: null,
            status: 'all',
            customer_id: null,
          }
        : old,
    );
    setLabels({});
    setExtraFilters(false);
  }

  async function download(format: 'csv' | 'pdf') {
    if (
      blocked ||
      busy ||
      mutation.current ||
      reading ||
      changed ||
      !confirmed ||
      !data ||
      !canExport
    ) {
      return;
    }
    const signature = JSON.stringify([
      data.filters,
      data.timezone,
      data.generated_at,
    ]);
    if (exportAttempt.current?.signature !== signature) {
      exportAttempt.current = { signature, key: crypto.randomUUID() };
    }
    const c = new AbortController();
    mutation.current = c;
    setBusy(true);
    setError(undefined);
    setFeedback('');
    try {
      const value = await financeApi.export(
        office,
        data.filters,
        exportAttempt.current.key,
        format,
        c.signal,
      );
      if (!c.signal.aborted && alive.current) {
        saveFinancialDownload(value);
        setFeedback(
          `Arquivo gerado · ${value.protocol} · ${value.total} registros. Totais capturados no momento da emissão.`,
        );
      }
    } catch (cause) {
      if (!c.signal.aborted && alive.current) fail(cause);
    } finally {
      if (alive.current) {
        mutation.current = null;
        setBusy(false);
      }
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (busy || mutation.current || !access || !canManage) return;
    if (
      !validReportTimezone(timezone.trim()) ||
      Array.from(reason.trim()).length < 5
    ) {
      setFeedback(
        'Informe um fuso IANA e uma justificativa de cinco a 500 caracteres.',
      );
      return;
    }
    const signature = JSON.stringify([
      timezone.trim(),
      access.settings.version,
      reason.trim(),
    ]);
    if (settingAttempt.current?.signature !== signature) {
      settingAttempt.current = { signature, key: crypto.randomUUID() };
    }
    const c = new AbortController();
    mutation.current = c;
    read.current?.abort();
    setReading(false);
    setBusy(true);
    setError(undefined);
    setFeedback('');
    try {
      const settings = await financeApi.settings(
        office,
        timezone.trim(),
        access.settings.version,
        reason.trim(),
        settingAttempt.current.key,
        c.signal,
      );
      if (!c.signal.aborted && alive.current) {
        setAccess({ ...access, settings });
        setSettingsMode(false);
        setReason('');
        settingAttempt.current = undefined;
        exportAttempt.current = undefined;
        setFeedback(
          'Fuso do escritório atualizado. Snapshots emitidos permanecem preservados.',
        );
      }
    } catch (cause) {
      if (!c.signal.aborted && alive.current) {
        const issue = financeError(cause);
        fail(issue);
        if (issue.status === 409) {
          setSettingsMode(false);
          setReason('');
          settingAttempt.current = undefined;
          setContextRevision(n => n + 1);
          setFeedback(
            'A configuração mudou. Consulte o fuso oficial antes de editar novamente.',
          );
        }
      }
    } finally {
      if (alive.current) {
        mutation.current = null;
        setBusy(false);
      }
    }
  }

  function option(
    kind: ReportOptions['kind'],
    label: string,
    key: 'unit_id' | 'operator_id' | 'service_id' | 'account_id' | 'customer_id',
  ) {
    return (
      draft && (
        <ReportOptionField
          office={office}
          kind={kind}
          label={label}
          value={draft[key]}
          selectedLabel={labels[key] ?? ''}
          disabled={busy}
          onSelect={(id, optionLabel) => {
            setDraft(old => (old ? { ...old, [key]: id } : old));
            setLabels(old => ({ ...old, [key]: optionLabel }));
          }}
          onDenied={fail}
        />
      )
    );
  }

  const actions =
    !blocked && access ? (
      <>
        <p>Relatórios financeiros</p>
        {canManage && (
          <button
            data-operation-local-return={(embedded && settingsMode) || undefined}
            type="button"
            disabled={busy}
            onClick={() => {
              setSettingsMode(v => !v);
              setTimezone(access.settings.timezone);
              setReason('');
              setFeedback('');
              setError(undefined);
              settingAttempt.current = undefined;
            }}
          >
            {settingsMode ? 'Voltar aos relatórios' : 'Configurar fuso'}
          </button>
        )}
        <CrossLink
          to={paths.cash}
          origin={{ office_id: office, label: 'Voltar aos relatórios financeiros' }}
          state={{ office_id: office }}
        >
          Caixas e fechamentos
        </CrossLink>
        {['expenses.read', 'cash.transfer'].some(p =>
          context.permissions.includes(p),
        ) && (
          <CrossLink
            to={paths.expenses}
            origin={{ office_id: office, label: 'Voltar aos relatórios financeiros' }}
            state={{ office_id: office }}
          >
            Despesas e movimentações
          </CrossLink>
        )}
      </>
    ) : undefined;

  const officeSelector =
    !embedded && contexts.length > 1 ? (
      <label className="cash-office-select" htmlFor="reports-office-select">
        <span>Escritório</span>
        <select
          id="reports-office-select"
          value={office}
          disabled={busy}
          onChange={e => onOffice(e.target.value)}
        >
          {contexts.map(c => (
            <option key={c.office_id} value={c.office_id}>
              {c.office_name}
            </option>
          ))}
        </select>
      </label>
    ) : undefined;

  const innerBody = (
    <>
      {embedded && settingsMode && canManage && access && (
        <div className="finance19-section-heading cash-panel-card reports-meta-bar">
          <p className="customer-note">Fuso do escritório</p>
          <button
            data-operation-local-return
            type="button"
            className="cash-btn-outline is-compact"
            disabled={busy}
            onClick={() => {
              setSettingsMode(false);
              setTimezone(access.settings.timezone);
              setReason('');
              setFeedback('');
              setError(undefined);
              settingAttempt.current = undefined;
            }}
          >
            Voltar aos relatórios
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="form-feedback error">
          {error.message}
        </p>
      )}
      {feedback && (
        <p role="status" className="form-feedback">
          {feedback}
        </p>
      )}

      {blocked ? (
        <div className="cash-blocked-card">
          <Link className="cash-btn-outline" to={paths.account}>
            Verificar meu acesso
          </Link>
        </div>
      ) : settingsMode && access ? (
        <form
          className="report-settings cash-panel-card"
          onSubmit={saveSettings}
          noValidate
        >
          <h2>Fuso do escritório</h2>
          <p className="customer-note">
            Afeta os limites de novos relatórios. Datas de transação continuam
            em UTC; relatórios emitidos não são reescritos.
          </p>
          <fieldset disabled={busy}>
            <label className="team-field">
              Fuso IANA
              <input
                list="finance-timezones"
                maxLength={100}
                value={timezone}
                onChange={e => setTimezone(e.target.value)}
              />
              <datalist id="finance-timezones">
                <option value="UTC" />
                <option value="America/Sao_Paulo" />
                <option value="America/Manaus" />
                <option value="America/Rio_Branco" />
                <option value="America/Noronha" />
              </datalist>
            </label>
            <label className="team-field">
              Justificativa do fuso
              <textarea
                rows={2}
                maxLength={1000}
                value={reason}
                onChange={e => setReason(e.target.value)}
              />
            </label>
          </fieldset>
          <div className="account-actions">
            <button className="cash-btn-primary" disabled={busy}>
              Salvar fuso
            </button>
            <button
              type="button"
              className="cash-btn-outline"
              disabled={busy}
              onClick={() => {
                setSettingsMode(false);
                setReason('');
              }}
            >
              Cancelar
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="finance19-section-heading cash-panel-card reports-meta-bar">
            <p className="customer-note">
              Fuso: {data?.timezone ?? access?.settings.timezone ?? 'UTC'}
              {access && !access.settings.configured
                ? ' · UTC até configuração do escritório.'
                : ''}
            </p>
            <div className="reports-meta-actions">
              {embedded && canManage && access && (
                <button
                  type="button"
                  className="cash-btn-outline is-compact"
                  disabled={busy}
                  onClick={() => {
                    setSettingsMode(true);
                    setTimezone(access.settings.timezone);
                    setReason('');
                    setFeedback('');
                    setError(undefined);
                    settingAttempt.current = undefined;
                  }}
                >
                  Configurar fuso
                </button>
              )}
              <button
                type="button"
                className="cash-circle-btn"
                aria-label="Atualizar relatórios"
                title="Atualizar relatórios"
                disabled={locked || blocked}
                onClick={() => {
                  setRevision(n => n + 1);
                  setContextRevision(n => n + 1);
                }}
              >
                <RefreshCw size={17} aria-hidden="true" />
              </button>
            </div>
          </div>

          {draft && access && (
            <form
              className="report-filters cash-panel-card"
              onSubmit={apply}
              noValidate
            >
              <fieldset disabled={busy}>
                <div className="report-filter-grid">
                  <label className="team-field">
                    Relatório
                    <select
                      value={draft.view}
                      onChange={e =>
                        changeView(e.target.value as ReportFilters['view'])
                      }
                    >
                      {Object.entries(reportViewNames).map(([v, name]) => (
                        <option value={v} key={v}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="team-field">
                    Escopo
                    <select
                      value={draft.scope}
                      onChange={e => {
                        setDraft({
                          ...draft,
                          scope: e.target.value as 'own' | 'all',
                          operator_id: null,
                        });
                        setLabels(v => ({ ...v, operator_id: '' }));
                      }}
                    >
                      <option value="own">Própria autoria</option>
                      {access.can_read_all &&
                        context.permissions.includes(
                          'finance.reports.read_all',
                        ) &&
                        context.permissions.includes('cash.read_all') && (
                          <option value="all">Consolidação autorizada</option>
                        )}
                    </select>
                  </label>
                  <label className="team-field">
                    De (inclusive)
                    <input
                      type="date"
                      value={draft.from_date}
                      onChange={e =>
                        setDraft({ ...draft, from_date: e.target.value })
                      }
                    />
                  </label>
                  <label className="team-field">
                    Até (exclusivo)
                    <input
                      type="date"
                      value={draft.until_date}
                      onChange={e =>
                        setDraft({ ...draft, until_date: e.target.value })
                      }
                    />
                  </label>
                </div>

                <details
                  className="finance19-details"
                  open={extraFilters}
                  onToggle={e => setExtraFilters(e.currentTarget.open)}
                >
                  <summary>Outros filtros</summary>
                  {extraFilters && (
                    <div className="report-extra-grid">
                      {draft.view !== 'obligations' &&
                        option('units', 'Unidade', 'unit_id')}
                      {draft.scope === 'all' &&
                        option('operators', 'Operador', 'operator_id')}
                      {draft.view !== 'cash' &&
                        option('services', 'Serviço', 'service_id')}
                      {draft.view !== 'obligations' &&
                        option('accounts', 'Conta', 'account_id')}
                      {draft.view !== 'cash' &&
                        context.permissions.includes('customers.read') &&
                        option(
                          'customers',
                          'Cliente autorizado',
                          'customer_id',
                        )}
                      {draft.view === 'movements' && (
                        <label className="team-field">
                          Meio
                          <select
                            value={draft.payment_type}
                            onChange={e =>
                              setDraft({
                                ...draft,
                                payment_type: e.target
                                  .value as ReportFilters['payment_type'],
                              })
                            }
                          >
                            <option value="all">Todos</option>
                            <option value="cash">Espécie</option>
                            <option value="pix">PIX</option>
                            <option value="card">Cartão</option>
                            <option value="transfer">Transferência</option>
                            <option value="boleto">Boleto manual</option>
                          </select>
                        </label>
                      )}
                      <label className="team-field">
                        Situação
                        <select
                          value={draft.status}
                          onChange={e =>
                            setDraft({ ...draft, status: e.target.value })
                          }
                        >
                          {(draft.view === 'obligations'
                            ? ['all', 'open', 'paid', 'cancelled', 'zero']
                            : draft.view === 'cash'
                              ? ['all', 'open', 'closed']
                              : ['all', 'confirmed']
                          ).map(s => (
                            <option key={s} value={s}>
                              {statuses[s]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                </details>
              </fieldset>
              <div className="account-actions">
                <button className="cash-btn-primary" disabled={locked}>
                  Aplicar filtros
                </button>
                {canExport && (
                  <>
                    <button
                      type="button"
                      className="cash-btn-outline"
                      disabled={locked || !confirmed || changed}
                      onClick={() => void download('csv')}
                    >
                      Exportar CSV
                    </button>
                    <button
                      type="button"
                      className="cash-btn-outline"
                      disabled={locked || !confirmed || changed}
                      onClick={() => void download('pdf')}
                    >
                      Exportar PDF
                    </button>
                  </>
                )}
              </div>
            </form>
          )}

          {changed && (
            <p role="status" className="customer-note">
              Filtros alterados. Aplique para atualizar o resultado.
            </p>
          )}

          {data && (
            <section
              className="cash-panel-card reports-result-card"
              aria-label="Resultado financeiro"
            >
              <div className="team-section-heading">
                <h3>Registros financeiros</h3>
                <span className="cash-sessions-count">
                  {formatCashCount(data.total, 'registro', 'registros')}
                </span>
              </div>
              <p className="customer-note report-criteria">
                {reportCriteria[data.filters.view]} Período aplicado:{' '}
                {data.filters.from_date} até {data.filters.until_date}{' '}
                (exclusivo) · {data.timezone}.
              </p>
              <dl className="finance19-metrics">
                {reportSummaryKeys
                  .filter(
                    k =>
                      (data.summary[k] !== null &&
                        !(k === 'unknown_fee_count' && data.summary[k] === 0)) ||
                      (k === 'fee_cents' && data.filters.view === 'movements'),
                  )
                  .map(k => (
                    <div key={k}>
                      <dt>{reportSummaryNames[k]}</dt>
                      <dd>
                        {k.endsWith('_cents')
                          ? reportMoney(data.summary[k])
                          : (data.summary[k] ?? 'Não informado')}
                      </dd>
                    </div>
                  ))}
              </dl>

              {!data.items.length ? (
                <p className="team-empty">
                  Nenhum registro nos filtros aplicados.
                </p>
              ) : (
                <ul
                  className="financial-report-rows"
                  aria-label="Registros financeiros"
                  onScroll={handleRowsScroll}
                >
                  {data.items.map(r => (
                    <ReportLine key={`${r.kind}:${r.id}`} row={r} />
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </>
  );

  if (embedded) {
    return (
      <div className="finance19-main reports-main is-embedded">{innerBody}</div>
    );
  }

  return (
    <OperationLayout busy={busy} viewportLock contextActions={actions}>
      <div className="cash-main team-main finance19-main reports-main is-viewport-screen">
        <OperationHeading
          context={context}
          title="Relatórios financeiros"
          description="Contratações, movimentos e caixas com critérios explícitos."
          showRole={false}
          action={officeSelector}
        />
        <div className="cash-body-scroll">{innerBody}</div>
      </div>
    </OperationLayout>
  );
}

function ReportLine({ row }: { row: ReportRow }) {
  return (
    <li>
      <div className="financial-report-heading">
        <strong>
          {row.reference} · {reportKindNames[row.kind]}
        </strong>
        <span>
          {reportMoney(row.kind === 'cash' ? row.expected_cents : row.amount_cents)}
        </span>
      </div>
      <p>{row.description}</p>
      <p className="customer-note">
        {row.operator_name}
        {row.unit_name && ` · ${row.unit_name}`}
        {row.method_name && ` · ${row.method_name}`}
        {row.account_name && ` · ${row.account_name}`} ·{' '}
        {statuses[row.status] ?? row.status}
        {row.customer_label && ` · ${row.customer_label}`}
      </p>
      {row.kind === 'obligation' && (
        <p className="customer-note">
          Alocado líquido {reportMoney(row.paid_cents)} · Saldo{' '}
          {reportMoney(row.balance_cents)}
        </p>
      )}
      {row.kind === 'cash' && (
        <p className="customer-note">
          Contado {reportMoney(row.counted_cents)} · Diferença original{' '}
          {reportMoney(row.difference_cents)}
        </p>
      )}
    </li>
  );
}
