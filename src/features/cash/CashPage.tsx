import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type UIEvent,
} from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import {
  ArrowLeft,
  Banknote,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-react';
import { DocumentCashQueue } from '../documentWorkflow/DocumentCashQueue';
import ChargesPage from '../charges/ChargesPage';
import ExpensesPage from './ExpensesPage';
import ReportsPage from '../finance/ReportsPage';
import type { ClosureMode } from './CashClosurePanel';
import { CashStatement } from './CashStatement';
import { cashMoney, CashSessions } from './CashSessions';
import type {
  CashConfiguration,
  CashConfigure,
  CashFilters,
  CashOpen,
  CashSession,
} from '../../../shared/cash';
import { quickRequiredPermissions } from '../../../shared/finance19';
import {
  evaluateCashSetupReadiness,
  filterCompatibleUnitMethods,
  manualReceiptMethods,
  MANUAL_PAYMENT_SETUP_GUIDANCE,
  type CashNavigationState,
  type ManualReceiptMethod,
} from '../../../shared/manualPaymentFlow';
import type { AccessContext } from '../../../shared/access';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { CrossLink } from '../operation/CrossLink';
import { OperationalFeedback } from '../operation/OperationalAccess';
import {
  consumePendingReturnPatch,
  navigateToReturnTarget,
  resolveEffectiveReturnTarget,
  useCrossNavigation,
} from '../operation/navigationHistory';
import { cashApi, cashError, CashError, loadOwnOpenCashSessions } from './api';
import { loadAllCashConfigurationPages } from './cashConfigLoader';
import {
  CASH_SESSIONS_AUTO_LOAD_CAP,
  CASH_SESSIONS_BATCH_SIZE,
  collectCashDashboardPages,
  mergeCashSessions,
  shouldLoadMoreCashPages,
  type AccumulatedCashDashboard,
} from './cashListModel';
import { CashOpeningForm } from './CashOpeningForm';
import { CashConfigurationPanel } from './CashConfigurationPanel';
import { ApprovalsPanel } from '../approvals/ApprovalsPanel';
import '../team/team.css';
import '../customers/customers.css';
import '../payments/payments.css';
import '../settings/paymentProviders.css';
import './cash.css';

type Tab =
  | 'own'
  | 'all'
  | 'configuration'
  | 'charges'
  | 'expenses'
  | 'reports'
  | 'approvals';

type Issue = {
  source: 'dashboard' | 'configuration' | 'references' | 'command';
  error: CashError;
};

const VALID_TABS: Tab[] = [
  'own',
  'all',
  'configuration',
  'charges',
  'expenses',
  'reports',
  'approvals',
];

export default function CashPage() {
  const auth = useAuth();
  const location = useLocation();
  const navState = location.state as CashNavigationState | null;
  const [office, setOffice] = useState(navState?.office_id ?? '');
  const contexts = auth.contexts.filter(
    c =>
      c.role_code !== 'client' &&
      (c.permissions.includes('cash.read') ||
        (c.permissions.includes('requests.read') &&
          c.permissions.includes('charges.read'))),
  );
  const context = contexts.find(c => c.office_id === office) ?? contexts[0];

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
  return (
    <CashWorkspace
      key={context.office_id}
      context={context}
      contexts={contexts}
      onOffice={setOffice}
    />
  );
}

function CashWorkspace({
  context,
  contexts,
  onOffice,
}: {
  context: AccessContext;
  contexts: AccessContext[];
  onOffice: (id: string) => void;
}) {
  const auth = useAuth();
  const { syncCurrentState, location, navigate } = useCrossNavigation('team');
  const office = context.office_id;
  const routeState = location.state as CashNavigationState | null;
  const navState =
    routeState && (!routeState.office_id || routeState.office_id === office)
      ? routeState
      : null;
  const paymentContext = navState?.office_id === office ? navState : null;

  const [paymentMethod, setPaymentMethod] = useState<
    ManualReceiptMethod | undefined
  >(paymentContext?.payment_method);
  const [cashSetup, setCashSetup] = useState<
    CashNavigationState['configuration_editor']
  >(paymentContext?.configuration_editor);
  const [closureTools, setClosureTools] = useState<{
    sessionId: string;
    canAdjust: boolean;
  }>();
  const [closureIntent, setClosureIntent] = useState<{
    mode: ClosureMode;
    nonce: number;
  }>();
  const closureAction = (mode: ClosureMode) =>
    setClosureIntent(v => ({ mode, nonce: (v?.nonce ?? 0) + 1 }));

  const [statement, setStatement] = useState<string | undefined>(() => {
    const raw = (navState as Record<string, unknown> | null)?.session_id;
    return typeof raw === 'string' && raw.length === 36 ? raw : undefined;
  });
  const [statementBusy, setStatementBusy] = useState(false);
  const [autoOpenRecord, setAutoOpenRecord] = useState(false);
  const [filterDraft, setFilterDraft] = useState<CashFilters>({
    unit_id: null,
    status: 'all',
    query: '',
  });
  const [filters, setFilters] = useState<CashFilters>({
    unit_id: null,
    status: 'all',
    query: '',
  });

  const mayCash = context.permissions.includes('cash.read');

  const resolveInitialTab = useCallback(
    (requested?: Tab): Tab => {
      if (requested && VALID_TABS.includes(requested)) {
        if (
          requested === 'configuration' &&
          (!mayCash || !context.permissions.includes('cash.manage'))
        ) {
          return mayCash ? 'own' : 'charges';
        }
        if (
          requested === 'all' &&
          (!mayCash || !context.permissions.includes('cash.read_all'))
        ) {
          return mayCash ? 'own' : 'charges';
        }
        if (requested === 'own' && !mayCash) return 'charges';
        return requested;
      }
      return mayCash ? 'own' : 'charges';
    },
    [context.permissions, mayCash],
  );

  const [tab, setTab] = useState<Tab>(() => resolveInitialTab(navState?.tab));
  const [scope, setScope] = useState<'own' | 'all'>(() =>
    navState?.tab === 'all' ? 'all' : 'own',
  );
  const [unitFilter, setUnitFilter] = useState<string | null>(
    navState?.office_id === office
      ? (navState.configuration_unit_id ?? null)
      : null,
  );
  const [revision, setRevision] = useState(0);
  const [financialRevision, setFinancialRevision] = useState(0);

  const effectiveReturnTarget = resolveEffectiveReturnTarget(
    location.key,
    location.state,
    'team',
    auth.contexts,
    location.pathname,
  );
  const returnTo =
    paymentContext?.return_to?.office_id === office
      ? paymentContext.return_to
      : effectiveReturnTarget &&
          (!effectiveReturnTarget.target.office_id ||
            effectiveReturnTarget.target.office_id === office)
        ? {
            pathname: effectiveReturnTarget.target.pathname,
            label: effectiveReturnTarget.target.label,
            office_id: effectiveReturnTarget.target.office_id ?? office,
            request_id: effectiveReturnTarget.target.request_id,
            protocol: effectiveReturnTarget.target.protocol,
          }
        : undefined;
  const preselectedCharge = paymentContext?.preselected_charge;
  const initialChargeRequestId =
    typeof (navState as Record<string, unknown> | null)?.request_id === 'string'
      ? ((navState as Record<string, unknown>).request_id as string)
      : returnTo?.request_id;

  useEffect(() => {
    const pendingPatch = consumePendingReturnPatch(location.pathname);
    const merged: Record<string, unknown> = {
      ...(navState && typeof navState === 'object' ? (navState as Record<string, unknown>) : {}),
      ...(pendingPatch ?? {}),
    };
    if (typeof merged.tab === 'string') {
      setTab(resolveInitialTab(merged.tab as Tab));
    }
    if (typeof merged.session_id === 'string' && merged.session_id.length === 36) {
      setStatement(merged.session_id);
    } else if (pendingPatch && !merged.session_id) {
      setStatement(undefined);
    }
    if (pendingPatch || merged.restored_from_return === true) {
      setFinancialRevision(x => x + 1);
    }
    setPaymentMethod(paymentContext?.payment_method);
    setCashSetup(paymentContext?.configuration_editor);
    setPaymentSessionId('');
    if (navState?.office_id === office && navState.configuration_unit_id) {
      setUnitFilter(navState.configuration_unit_id);
    }
  }, [
    location.key,
    location.pathname,
    office,
    navState,
    paymentContext,
    resolveInitialTab,
  ]);

  useEffect(() => {
    syncCurrentState({
      office_id: office,
      tab,
      session_id: statement,
    });
  }, [office, tab, statement, syncCurrentState]);
  const [accumulated, setAccumulated] = useState<AccumulatedCashDashboard>();
  const [configuration, setConfiguration] = useState<CashConfiguration>();
  const [openingOptions, setOpeningOptions] = useState<CashConfiguration>();
  const [issues, setIssues] = useState<
    Partial<Record<Issue['source'], CashError>>
  >({});
  const [feedback, setFeedback] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [configReading, setConfigReading] = useState(false);
  const [referencesReading, setReferencesReading] = useState(false);

  const alive = useRef(true);
  const mutation = useRef<AbortController | null>(null);
  const dashboardRead = useRef<AbortController | null>(null);
  const configRead = useRef<AbortController | null>(null);
  const referencesRead = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const dashboardSeq = useRef(0);

  const data = accumulated?.dashboard;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      mutation.current?.abort();
      dashboardRead.current?.abort();
      configRead.current?.abort();
      referencesRead.current?.abort();
    };
  }, []);

  useEffect(() => {
    const trimmed = filterDraft.query.trim();
    if (trimmed === filters.query) return;
    const timer = setTimeout(() => {
      setFilters(prev =>
        prev.query === trimmed ? prev : { ...prev, query: trimmed },
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [filterDraft.query, filters.query]);

  const fail = useCallback(
    (cause: unknown, source: Issue['source'] = 'command') => {
      const e = cashError(cause);
      setIssues(old => ({ ...old, [source]: e }));
      if ([401, 403, 404].includes(e.status)) {
        dashboardRead.current?.abort();
        configRead.current?.abort();
        referencesRead.current?.abort();
        setReading(false);
        setConfigReading(false);
        setReferencesReading(false);
        setAccumulated(undefined);
        setConfiguration(undefined);
        setOpeningOptions(undefined);
        setFeedback('');
        if (e.status !== 404) setBlocked(true);
      }
    },
    [],
  );

  const fetchDashboardPage = useCallback(
    (targetPage: number, signal: AbortSignal) => {
      const hasFilters =
        !!filters.unit_id || filters.status !== 'all' || !!filters.query;
      return hasFilters
        ? cashApi.filteredDashboard(
            office,
            scope,
            targetPage,
            CASH_SESSIONS_BATCH_SIZE,
            filters,
            signal,
          )
        : cashApi.dashboard(
            office,
            scope,
            targetPage,
            CASH_SESSIONS_BATCH_SIZE,
            signal,
          );
    },
    [office, scope, filters],
  );

  useEffect(() => {
    if (blocked || mutation.current || !mayCash) return;
    const controller = new AbortController();
    dashboardRead.current = controller;
    loadingMoreRef.current = false;
    const seq = ++dashboardSeq.current;
    setReading(true);

    void collectCashDashboardPages({
      fetchPage: (targetPage, activeSignal) =>
        fetchDashboardPage(targetPage, activeSignal),
      pageSize: CASH_SESSIONS_BATCH_SIZE,
      maxItems: CASH_SESSIONS_AUTO_LOAD_CAP,
      signal: controller.signal,
      isFatalError: cause => {
        const status = cashError(cause).status;
        return status === 401 || status === 403 || status === 404;
      },
      onProgress: state => {
        if (!controller.signal.aborted && alive.current && seq === dashboardSeq.current) {
          setAccumulated(state);
          setIssues(previous => {
            const next = { ...previous };
            delete next.dashboard;
            return next;
          });
        }
      },
    })
      .then(result => {
        if (!controller.signal.aborted && alive.current && seq === dashboardSeq.current) {
          setAccumulated(result);
          setIssues(previous => {
            const next = { ...previous };
            delete next.dashboard;
            return next;
          });
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && alive.current && seq === dashboardSeq.current) {
          fail(cause, 'dashboard');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && alive.current && seq === dashboardSeq.current) {
          setReading(false);
        }
      });

    return () => controller.abort();
  }, [
    office,
    scope,
    revision,
    financialRevision,
    blocked,
    fail,
    filters,
    mayCash,
    fetchDashboardPage,
  ]);

  const loadMoreSessions = useCallback(async () => {
    if (
      !accumulated ||
      accumulated.dashboard.scope !== scope ||
      blocked ||
      mutation.current ||
      loadingMoreRef.current ||
      !mayCash
    ) {
      return;
    }
    if (
      !shouldLoadMoreCashPages({
        loadedCount: accumulated.dashboard.sessions.length,
        total: accumulated.dashboard.total,
        lastBatchSize: accumulated.lastBatchSize,
        pageSize: CASH_SESSIONS_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreRef.current = true;
    const seq = dashboardSeq.current;
    const nextPage = accumulated.loadedPage + 1;
    const signal = dashboardRead.current?.signal;
    try {
      const next = await fetchDashboardPage(
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== dashboardSeq.current) {
        return;
      }
      setAccumulated(prev => {
        if (!prev || prev.dashboard.scope !== scope) return prev;
        return {
          dashboard: {
            ...next,
            sessions: mergeCashSessions(prev.dashboard.sessions, next.sessions),
            page: 1,
          },
          loadedPage: nextPage,
          lastBatchSize: next.sessions.length,
        };
      });
    } catch (cause) {
      if (!signal?.aborted && alive.current && seq === dashboardSeq.current) {
        const failure = cashError(cause);
        if ([401, 403, 404].includes(failure.status)) {
          fail(cause, 'dashboard');
        }
      }
    } finally {
      loadingMoreRef.current = false;
    }
  }, [accumulated, scope, blocked, mayCash, fetchDashboardPage, fail]);

  const handleSessionsScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMoreSessions();
      }
    },
    [loadMoreSessions],
  );

  useEffect(() => {
    if (blocked || !mayCash) return;
    const controller = new AbortController();
    referencesRead.current = controller;
    setReferencesReading(true);
    void loadAllCashConfigurationPages(office, null, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        setOpeningOptions(value);
        setIssues(previous => {
          const next = { ...previous };
          delete next.references;
          return next;
        });
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        setOpeningOptions(undefined);
        fail(cause, 'references');
      })
      .finally(() => {
        if (!controller.signal.aborted) setReferencesReading(false);
      });
    return () => controller.abort();
  }, [office, revision, blocked, fail, mayCash]);

  useEffect(() => {
    if (blocked || !mayCash || tab !== 'configuration') {
      setConfigReading(false);
      return;
    }
    const controller = new AbortController();
    configRead.current = controller;
    setConfigReading(true);
    void loadAllCashConfigurationPages(office, unitFilter, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        setConfiguration(value);
        setIssues(previous => {
          const next = { ...previous };
          delete next.configuration;
          return next;
        });
      })
      .catch(cause => {
        if (!controller.signal.aborted) fail(cause, 'configuration');
      })
      .finally(() => {
        if (!controller.signal.aborted) setConfigReading(false);
      });
    return () => controller.abort();
  }, [office, tab, unitFilter, revision, blocked, fail, mayCash]);

  useEffect(() => {
    const refresh = () => {
      if (!mutation.current && document.visibilityState === 'visible') {
        setRevision(n => n + 1);
      }
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  async function command<T>(
    work: (signal: AbortSignal) => Promise<T>,
    apply: (v: T) => void,
  ) {
    if (blocked || mutation.current) return false;
    const c = new AbortController();
    mutation.current = c;
    dashboardRead.current?.abort();
    setReading(false);
    setBusy(true);
    setIssues({});
    setFeedback('');
    try {
      const v = await work(c.signal);
      if (!c.signal.aborted && alive.current) {
        apply(v);
        return true;
      }
      return false;
    } catch (cause) {
      if (!c.signal.aborted && alive.current) fail(cause);
      return false;
    } finally {
      if (alive.current && mutation.current === c) {
        mutation.current = null;
        setBusy(false);
      }
    }
  }

  const open = (input: CashOpen) =>
    command(
      signal => cashApi.open(office, input, signal),
      v => {
        if (paymentMethod && canRecordPayment) {
          const opened = v.sessions.find(
            session =>
              session.is_self &&
              session.status === 'open' &&
              session.unit_id === input.unit_id,
          );
          if (opened) {
            setStatement(opened.id);
            setAutoOpenRecord(true);
          }
        }
        setAccumulated({
          dashboard: { ...v, page: 1 },
          loadedPage: 1,
          lastBatchSize: v.sessions.length,
        });
        setScope('own');
        setTab('own');
        setFeedback(
          input.cash_account_id
            ? 'Seu caixa foi aberto. O fundo em espécie não é receita.'
            : 'Seu caixa sem espécie foi aberto.',
        );
      },
    );

  const configure = (input: CashConfigure, key: string) =>
    command(
      signal => cashApi.configure(office, input, key, signal),
      () => {
        setRevision(n => n + 1);
        setFeedback('Configuração financeira registrada.');
      },
    );

  const canAll =
    (data?.can_read_all ?? true) && context.permissions.includes('cash.read_all');
  const canManage =
    (data?.can_manage ?? true) && context.permissions.includes('cash.manage');
  const canCharges =
    context.permissions.includes('requests.read') &&
    context.permissions.includes('charges.read');
  const canExpenses =
    mayCash &&
    ['expenses.read', 'cash.transfer'].some(permission =>
      context.permissions.includes(permission),
    );
  const canReports =
    context.permissions.includes('finance.reports.read') &&
    context.permissions.includes('cash.read');
  const canQuick =
    ['own', 'all'].includes(tab) &&
    !statement &&
    quickRequiredPermissions.every(permission =>
      context.permissions.includes(permission),
    );
  const canRecordPayment =
    context.permissions.includes('cash.open') &&
    context.permissions.includes('charges.read') &&
    context.permissions.includes('requests.read');

  const shown = data?.scope === scope ? data : undefined;
  const controlsBusy = busy || statementBusy;
  const [ownOpenSessions, setOwnOpenSessions] = useState<CashSession[]>();
  const needsOpenLookup =
    !!data &&
    (scope !== 'own' ||
      !!filters.unit_id ||
      filters.status !== 'all' ||
      !!filters.query ||
      data.total > data.sessions.length);

  useEffect(() => {
    if (blocked || !mayCash || !needsOpenLookup) return;
    const controller = new AbortController();
    void loadOwnOpenCashSessions(office, controller.signal)
      .then(sessions => {
        if (!controller.signal.aborted) setOwnOpenSessions(sessions);
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        setOwnOpenSessions(undefined);
        if ([401, 403].includes(cashError(cause).status)) {
          fail(cause, 'dashboard');
        }
      });
    return () => controller.abort();
  }, [
    office,
    blocked,
    needsOpenLookup,
    mayCash,
    revision,
    financialRevision,
    fail,
  ]);

  const knownSessions =
    needsOpenLookup && ownOpenSessions
      ? [
          ...new Map(
            [...ownOpenSessions, ...(data?.sessions ?? [])].map(session => [
              session.id,
              session,
            ]),
          ).values(),
        ]
      : (data?.sessions ?? []);

  const readiness = evaluateCashSetupReadiness(
    openingOptions ?? configuration,
    knownSessions,
  );
  const openOwnSession = readiness.open_own_session;
  const matchingUnits = paymentMethod
    ? (openingOptions?.units.filter(unit =>
        filterCompatibleUnitMethods(openingOptions, unit.id, null).some(
          method => method.type === paymentMethod,
        ),
      ) ?? [])
    : [];
  const matchingSessions = paymentMethod
    ? knownSessions.filter(
        session =>
          session.is_self &&
          session.status === 'open' &&
          filterCompatibleUnitMethods(
            openingOptions,
            session.unit_id,
            session.cash_account_id,
          ).some(method => method.type === paymentMethod),
      )
    : [];

  const [paymentSessionId, setPaymentSessionId] = useState('');
  const selectedPaymentSession = paymentSessionId
    ? matchingSessions.find(session => session.id === paymentSessionId)
    : matchingSessions[0];
  const selectedSessionUnavailable =
    !!paymentSessionId && !selectedPaymentSession;

  function changeTab(next: Tab) {
    if (mutation.current || statementBusy) return;
    setTab(next);
    if (next !== 'configuration') setCashSetup(undefined);
    setStatement(undefined);
    setAutoOpenRecord(false);
    setFeedback('');
    setIssues({});
    if (next === 'own' || next === 'all') {
      setScope(next);
    }
    syncCurrentState({ office_id: office, tab: next });
  }

  function openManualPaymentInCash() {
    const target = paymentMethod ? selectedPaymentSession : openOwnSession;
    if (!target) return;
    setStatement(target.id);
    setAutoOpenRecord(true);
  }

  function goBackToOrigin() {
    const resolved = resolveEffectiveReturnTarget(
      location.key,
      location.state,
      'team',
      auth.contexts,
      location.pathname,
    );
    if (resolved) {
      navigateToReturnTarget(navigate, location.pathname, resolved);
      return;
    }
    if (!returnTo) return;
    navigate(returnTo.pathname, {
      replace: true,
      state: {
        restored_from_return: true,
        office_id: returnTo.office_id,
        request_id: returnTo.request_id,
        protocol: returnTo.protocol,
        open_manual_payment: true,
      },
    });
  }

  const officeSelector =
    contexts.length > 1 ? (
      <label className="cash-office-select" htmlFor="cash-office-select">
        <span>Escritório</span>
        <select
          id="cash-office-select"
          disabled={controlsBusy}
          value={office}
          onChange={e => onOffice(e.target.value)}
        >
          {contexts.map(c => (
            <option value={c.office_id} key={c.office_id}>
              {c.office_name}
            </option>
          ))}
        </select>
      </label>
    ) : undefined;

  const visibleIssues = Object.entries(issues).filter(
    ([source]) =>
      blocked ||
      tab !== 'configuration' ||
      !['configuration', 'references'].includes(source),
  );

  return (
    <OperationLayout
      office={office}
      busy={busy || statementBusy}
      viewportLock
      contextActions={
        <>
          {canQuick && (
            <CrossLink
              to={paths.quick}
              origin={{
                office_id: office,
                tab,
                ...(statement ? { session_id: statement } : {}),
                label: 'Voltar ao caixa',
              }}
              state={{ office_id: office }}
              aria-disabled={controlsBusy || undefined}
              onClick={event => {
                if (controlsBusy) event.preventDefault();
              }}
            >
              Atendimento rápido
            </CrossLink>
          )}
          {statement && closureTools?.sessionId === statement && (
            <>
              <p>Conferência do caixa</p>
              <button
                type="button"
                disabled={controlsBusy}
                onClick={() => closureAction('view')}
              >
                Ver conferências
              </button>
              {closureTools.canAdjust && (
                <button
                  type="button"
                  disabled={controlsBusy}
                  onClick={() => closureAction('adjust')}
                >
                  Ajustar conferência anterior
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="cash-main team-main is-viewport-screen">
        <OperationHeading
          context={context}
          showRole={false}
          title="Caixa"
          description="Operação individual, recebimentos e conferência financeira."
          action={officeSelector}
        />

        {!blocked &&
          ['requests.read', 'charges.read', 'charges.create', 'cash.open'].every(
            p => context.permissions.includes(p),
          ) && (
            <div className="cash-queue-strip">
              <DocumentCashQueue
                office={office}
                disabled={controlsBusy}
                onChanged={() => setFinancialRevision(x => x + 1)}
                onDenied={status => fail(new CashError(status))}
              />
            </div>
          )}

        {feedback && (
          <p role="status" className="form-feedback cash-inline-feedback">
            {feedback}
          </p>
        )}

        {visibleIssues.length > 0 && (
          <div className="cash-inline-alerts">
            {visibleIssues.map(([source, error]) => (
              <p key={source} role="alert" className="form-feedback error">
                {error.message}
              </p>
            ))}
          </div>
        )}

        {blocked ? (
          <div className="cash-blocked-card">
            <Link className="cash-btn-outline" to={paths.account}>
              Verificar meu acesso
            </Link>
          </div>
        ) : (
          <>
            <div className="team-toolbar cash-toolbar">
              <div
                role="tablist"
                aria-label="Área do caixa"
                className="team-tabs cash-tabs"
              >
                {mayCash && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'own'}
                    disabled={controlsBusy}
                    onClick={() => changeTab('own')}
                  >
                    Meu caixa
                  </button>
                )}
                {canAll && mayCash && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'all'}
                    disabled={controlsBusy}
                    onClick={() => changeTab('all')}
                  >
                    Consolidação
                  </button>
                )}
                {canManage && mayCash && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'configuration'}
                    disabled={controlsBusy}
                    onClick={() => changeTab('configuration')}
                  >
                    Configuração
                  </button>
                )}
                {canCharges && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'charges'}
                    disabled={controlsBusy}
                    onClick={() => changeTab('charges')}
                  >
                    Cobranças
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'approvals'}
                  disabled={controlsBusy}
                  onClick={() => changeTab('approvals')}
                >
                  Autorizações
                </button>
                {canExpenses && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'expenses'}
                    disabled={controlsBusy}
                    onClick={() => changeTab('expenses')}
                  >
                    Despesas e movimentações
                  </button>
                )}
                {canReports && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'reports'}
                    disabled={controlsBusy}
                    onClick={() => changeTab('reports')}
                  >
                    Relatórios financeiros
                  </button>
                )}
              </div>
              <button
                type="button"
                className="cash-circle-btn"
                disabled={
                  controlsBusy || reading || configReading || referencesReading
                }
                aria-label="Atualizar caixa"
                title="Atualizar caixa"
                onClick={() => {
                  setIssues({});
                  setRevision(n => n + 1);
                }}
              >
                <RefreshCw size={17} aria-hidden="true" />
              </button>
            </div>

            <div className="cash-body-scroll">
              {returnTo && (
                <div
                  className="jn-return-banner cash-panel-card"
                  role="region"
                  aria-label="Retorno para o atendimento de origem"
                >
                  <div className="cash-banner-copy">
                    <strong>
                      {paymentContext?.open_manual_payment
                        ? 'Fluxo guiado para pagamento manual'
                        : 'Retorno ao contexto anterior'}
                      {preselectedCharge
                        ? ` · ${preselectedCharge.protocol}`
                        : returnTo.protocol
                          ? ` · ${returnTo.protocol}`
                          : ''}
                    </strong>
                    <p className="customer-note">
                      {!paymentContext?.open_manual_payment
                        ? 'Você veio de outra tela do sistema. Ao concluir aqui, use o botão ao lado ou Voltar para retornar exatamente ao ponto onde estava.'
                        : readiness.ready_to_record
                          ? 'Configuração concluída e caixa aberto. Você já pode voltar para informar o pagamento ou registrar agora no Caixa.'
                          : readiness.setup_complete
                            ? 'Configuração financeira concluída. Abra seu Caixa individual abaixo e depois volte para concluir o pagamento.'
                            : MANUAL_PAYMENT_SETUP_GUIDANCE}
                    </p>
                  </div>
                  <div className="cash-banner-actions">
                    <button
                      type="button"
                      className={
                        readiness.ready_to_record
                          ? 'cash-btn-primary'
                          : 'cash-btn-outline'
                      }
                      disabled={controlsBusy}
                      onClick={goBackToOrigin}
                    >
                      <ArrowLeft size={16} aria-hidden="true" />
                      <span>{returnTo.label}</span>
                    </button>
                    {!paymentMethod &&
                      readiness.ready_to_record &&
                      openOwnSession &&
                      canRecordPayment &&
                      !statement && (
                        <button
                          type="button"
                          className="cash-btn-outline"
                          disabled={controlsBusy}
                          onClick={openManualPaymentInCash}
                        >
                          <Banknote size={16} aria-hidden="true" />
                          <span>Informar pagamento agora</span>
                        </button>
                      )}
                  </div>
                </div>
              )}

              {tab === 'approvals' ? (
                <ApprovalsPanel
                  office={office}
                  activeSessionIds={
                    new Set(
                      knownSessions
                        .filter(
                          session =>
                            session.is_self && session.status === 'open',
                        )
                        .map(session => session.id),
                    )
                  }
                  highlightApprovalId={navState?.approval_id}
                  onChanged={() => setFinancialRevision(x => x + 1)}
                  onOpenCash={mayCash ? () => changeTab('own') : undefined}
                />
              ) : ['charges', 'expenses', 'reports'].includes(tab) ? (
                tab === 'charges' && canCharges ? (
                  <ChargesPage
                    embedded
                    office={office}
                    initialRequestId={initialChargeRequestId}
                    onNavigateToCashTab={nextTab => changeTab(nextTab)}
                  />
                ) : tab === 'expenses' && canExpenses ? (
                  <ExpensesPage embedded office={office} />
                ) : tab === 'reports' && canReports ? (
                  <ReportsPage embedded office={office} />
                ) : null
              ) : statement ? (
                <CashStatement
                  closureIntent={closureIntent}
                  onClosureTools={setClosureTools}
                  office={office}
                  sessionId={statement}
                  configuration={openingOptions}
                  paymentMethod={paymentMethod}
                  preselectedCharge={preselectedCharge}
                  autoOpenRecord={autoOpenRecord}
                  onAutoOpenConsumed={() => setAutoOpenRecord(false)}
                  onBack={() => {
                    setStatement(undefined);
                    setAutoOpenRecord(false);
                  }}
                  onBusy={setStatementBusy}
                  onChanged={() => setFinancialRevision(x => x + 1)}
                />
              ) : tab === 'configuration' ? (
                !canManage ? (
                  <div className="cash-setup-notice cash-panel-card" role="alert">
                    <p className="customer-note">
                      Seu perfil não possui permissão para alterar a configuração
                      financeira deste escritório.
                    </p>
                  </div>
                ) : issues.configuration || issues.references ? (
                  <div className="cash-setup-notice cash-panel-card" role="alert">
                    <p className="form-feedback error">
                      {(issues.configuration ?? issues.references)?.message}
                    </p>
                    <button
                      type="button"
                      className="cash-btn-outline"
                      disabled={configReading}
                      onClick={() => {
                        setIssues({});
                        setRevision(n => n + 1);
                      }}
                    >
                      Tentar novamente
                    </button>
                  </div>
                ) : !configuration || !openingOptions ? (
                  <div className="cash-empty-blank" aria-hidden="true" />
                ) : (
                  <CashConfigurationPanel
                    key={`${office}:${cashSetup ?? ''}:${paymentMethod ?? ''}`}
                    preset={
                      cashSetup
                        ? { kind: cashSetup, paymentMethod }
                        : undefined
                    }
                    data={configuration}
                    references={openingOptions}
                    sessions={data?.sessions ?? []}
                    busy={busy || referencesReading || configReading}
                    onSave={configure}
                    onClear={() => {
                      setIssues({});
                      setFeedback('');
                    }}
                    onUnit={id => setUnitFilter(id)}
                    onGoOpenCash={() => changeTab('own')}
                  />
                )
              ) : (
                <div
                  className={`cash-dashboard-stack${
                    tab === 'all' ? ' is-consolidation' : ''
                  }`}
                >
                  {tab === 'own' && canRecordPayment && (
                    <section
                      className="jn-manual-cash-banner cash-panel-card"
                      aria-label="Informar pagamento manualmente"
                    >
                      <div className="cash-manual-copy">
                        <div className="cash-manual-head">
                          <h2>Informar pagamento manualmente</h2>
                          <div
                            className="cash-method-chips"
                            role="group"
                            aria-label="Meio de recebimento"
                          >
                            {(
                              Object.keys(
                                manualReceiptMethods,
                              ) as ManualReceiptMethod[]
                            ).map(method => (
                              <button
                                key={method}
                                type="button"
                                className={`cash-method-chip${
                                  paymentMethod === method ? ' is-selected' : ''
                                }`}
                                aria-pressed={paymentMethod === method}
                                disabled={controlsBusy}
                                onClick={() => {
                                  setPaymentMethod(current =>
                                    current === method ? undefined : method,
                                  );
                                  setPaymentSessionId('');
                                }}
                              >
                                {manualReceiptMethods[method]}
                              </button>
                            ))}
                          </div>
                        </div>

                        {paymentMethod &&
                          openingOptions &&
                          !matchingUnits.length && (
                            <div className="cash-manual-missing">
                              <p className="customer-note">
                                {paymentMethod === 'boleto'
                                  ? 'Vincule Boleto manual a uma conta bancária ativa da mesma unidade para registrar boletos pagos.'
                                  : `Vincule ${manualReceiptMethods[paymentMethod]} a uma conta de destino ativa da mesma unidade.`}
                              </p>
                              {canManage && (
                                <div className="cash-manual-inline-actions">
                                  <button
                                    className="cash-btn-outline is-compact"
                                    type="button"
                                    disabled={controlsBusy}
                                    onClick={() => {
                                      setUnitFilter(null);
                                      setCashSetup('payment_method');
                                      changeTab('configuration');
                                    }}
                                  >
                                    Configurar{' '}
                                    {manualReceiptMethods[paymentMethod]}
                                  </button>
                                  {paymentMethod === 'boleto' && (
                                    <button
                                      className="cash-btn-outline is-compact"
                                      type="button"
                                      disabled={controlsBusy}
                                      onClick={() => {
                                        setUnitFilter(null);
                                        setCashSetup('account');
                                        changeTab('configuration');
                                      }}
                                    >
                                      Cadastrar conta bancária
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                        {paymentMethod &&
                          (matchingSessions.length > 1 ||
                            (selectedSessionUnavailable &&
                              matchingSessions.length > 0)) && (
                            <label className="team-field cash-manual-session">
                              Caixa para o recebimento
                              <select
                                value={selectedPaymentSession?.id ?? ''}
                                disabled={controlsBusy}
                                onChange={event =>
                                  setPaymentSessionId(event.target.value)
                                }
                              >
                                {selectedSessionUnavailable && (
                                  <option value="">Selecione outro caixa</option>
                                )}
                                {matchingSessions.map(session => (
                                  <option key={session.id} value={session.id}>
                                    {session.unit_name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}

                        {paymentMethod && selectedSessionUnavailable && (
                          <p className="customer-note">
                            O caixa selecionado ficou indisponível. Escolha outro
                            caixa aberto ou abra uma sessão para este meio.
                          </p>
                        )}
                        {paymentMethod && selectedPaymentSession && (
                          <p className="customer-note">
                            Caixa aberto em {selectedPaymentSession.unit_name}.
                          </p>
                        )}
                        {!paymentMethod && openingOptions && (
                          <p className="customer-note">
                            {readiness.ready_to_record
                              ? `Caixa aberto em ${openOwnSession?.unit_name}. Informe pagamentos presenciais, Pix manual, boleto, cartão avulso ou transferência diretamente no extrato.`
                              : readiness.setup_complete
                                ? 'Escolha a forma de recebimento ou abra seu caixa individual.'
                                : MANUAL_PAYMENT_SETUP_GUIDANCE}
                          </p>
                        )}
                      </div>

                      <div className="cash-manual-cta">
                        {(paymentMethod
                          ? !!selectedPaymentSession
                          : readiness.ready_to_record) && (
                          <button
                            type="button"
                            className="cash-btn-primary"
                            disabled={controlsBusy}
                            onClick={openManualPaymentInCash}
                          >
                            <Banknote size={17} aria-hidden="true" />
                            <span>
                              {paymentMethod
                                ? `Informar ${manualReceiptMethods[paymentMethod]}`
                                : 'Informar pagamento manualmente'}
                            </span>
                          </button>
                        )}
                        {!paymentMethod &&
                          !readiness.setup_complete &&
                          canManage &&
                          openingOptions && (
                            <button
                              type="button"
                              className="cash-btn-primary"
                              disabled={controlsBusy}
                              onClick={() => {
                                setCashSetup(undefined);
                                changeTab('configuration');
                              }}
                            >
                              <Settings size={17} aria-hidden="true" />
                              <span>Configurar financeiro</span>
                            </button>
                          )}
                      </div>
                    </section>
                  )}

                  {tab === 'own' && shown && openingOptions && shown.can_open && (
                    <CashOpeningForm
                      key={paymentMethod ?? 'all'}
                      paymentMethod={paymentMethod}
                      canManage={canManage}
                      onConfigure={id => {
                        setUnitFilter(id ?? null);
                        setCashSetup(undefined);
                        changeTab('configuration');
                      }}
                      configuration={openingOptions}
                      sessions={knownSessions}
                      busy={busy || referencesReading}
                      onOpen={open}
                      onClear={() => {
                        setIssues({});
                        setFeedback('');
                      }}
                    />
                  )}

                  {tab === 'own' && shown && !shown.can_open && (
                    <p className="customer-note cash-readonly-note">
                      Você pode consultar seu caixa. A abertura exige autorização
                      do escritório.
                    </p>
                  )}

                  <form
                    className="cash-list-filters"
                    onSubmit={e => {
                      e.preventDefault();
                      setFilters({
                        ...filterDraft,
                        query: filterDraft.query.trim(),
                      });
                    }}
                  >
                    <label className="team-field">
                      Unidade dos caixas
                      <select
                        value={filterDraft.unit_id ?? ''}
                        disabled={controlsBusy}
                        onChange={e => {
                          const nextUnit = e.target.value || null;
                          setFilterDraft(v => ({ ...v, unit_id: nextUnit }));
                          setFilters(v => ({ ...v, unit_id: nextUnit }));
                        }}
                      >
                        <option value="">Todas as unidades</option>
                        {openingOptions?.units.map(u => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="team-field">
                      Situação
                      <select
                        value={filterDraft.status}
                        disabled={controlsBusy}
                        onChange={e => {
                          const nextStatus = e.target
                            .value as CashFilters['status'];
                          setFilterDraft(v => ({ ...v, status: nextStatus }));
                          setFilters(v => ({ ...v, status: nextStatus }));
                        }}
                      >
                        <option value="all">Todos</option>
                        <option value="open">Abertos</option>
                        <option value="closed">Fechados</option>
                      </select>
                    </label>

                    <div className="cash-filter-search-group">
                      <label className="team-field">
                        Operador ou conta
                        <input
                          value={filterDraft.query}
                          maxLength={120}
                          onChange={e =>
                            setFilterDraft(v => ({
                              ...v,
                              query: e.target.value,
                            }))
                          }
                        />
                      </label>
                      <button
                        type="submit"
                        className="cash-circle-btn"
                        aria-label="Filtrar caixas"
                        title="Filtrar caixas"
                        disabled={busy || reading}
                      >
                        <Search size={17} aria-hidden="true" />
                      </button>
                    </div>
                  </form>

                  {shown?.summary && (
                    <dl className="cash-totals cash-summary-strip">
                      <div>
                        <dt>Caixas no filtro</dt>
                        <dd>
                          {shown.summary.open} abertos · {shown.summary.closed}{' '}
                          fechados
                        </dd>
                      </div>
                      <div>
                        <dt>Saldo histórico em espécie</dt>
                        <dd>{cashMoney(shown.summary.numerario_cents)}</dd>
                      </div>
                      <div>
                        <dt>Recebimentos líquidos</dt>
                        <dd>{cashMoney(shown.summary.received_cents)}</dd>
                      </div>
                    </dl>
                  )}

                  {shown && (
                    <CashSessions
                      data={shown}
                      onStatement={id => {
                        setPaymentMethod(undefined);
                        setStatement(id);
                      }}
                      onScroll={handleSessionsScroll}
                    />
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </OperationLayout>
  );
}
