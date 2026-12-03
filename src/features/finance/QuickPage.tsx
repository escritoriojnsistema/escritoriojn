import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import { cashAmountToCents } from '../../../shared/cash';
import type {
  QuickContext,
  QuickMethod,
  QuickOperation,
  QuickResult,
} from '../../../shared/finance19';
import {
  quickRequiredPermissions,
  reportMoney,
  validQuickOperation,
} from '../../../shared/finance19';
import {
  serviceAmountToUnits,
  type ServiceAdjustment,
  type ServiceQuote,
} from '../../../shared/services';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from '../cash/cashListModel';
import { noticesChanged } from '../notifications/api';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { CrossLink } from '../operation/CrossLink';
import { servicesApi } from '../services/api';
import { financeApi, financeError, type FinanceError } from './api';
import '../team/team.css';
import '../customers/customers.css';
import '../cash/cash.css';
import './finance.css';

export default function QuickPage() {
  const auth = useAuth();
  const [office, setOffice] = useState('');
  const contexts = auth.contexts.filter(
    c =>
      c.role_code !== 'client' &&
      quickRequiredPermissions.every(p => c.permissions.includes(p)),
  );
  const context = contexts.find(c => c.office_id === office) ?? contexts[0];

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
    <QuickWorkspace
      key={JSON.stringify([
        auth.sessionKey,
        context.office_id,
        context.role_code,
        [...context.permissions].sort(),
      ])}
      context={context}
      contexts={contexts}
      onOffice={setOffice}
    />
  );
}

function QuickWorkspace({
  context,
  contexts,
  onOffice,
}: {
  context: AccessContext;
  contexts: AccessContext[];
  onOffice: (id: string) => void;
}) {
  const office = context.office_id;
  const [data, setData] = useState<QuickContext>();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);

  const [serviceId, setServiceId] = useState('');
  const [serviceLabel, setServiceLabel] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [methodId, setMethodId] = useState('');
  const [presented, setPresented] = useState('');
  const [fee, setFee] = useState('0,00');
  const [settlement, setSettlement] = useState<'pending' | 'settled'>(
    'pending',
  );
  const [settledOn, setSettledOn] = useState('');
  const [external, setExternal] = useState('');
  const [evidence, setEvidence] = useState('');

  const [pricing, setPricing] = useState(false);
  const [kind, setKind] = useState<ServiceAdjustment['kind']>('none');
  const [adjustValue, setAdjustValue] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const [quote, setQuote] = useState<{
    signature: string;
    value: ServiceQuote;
  }>();
  const [quoteReading, setQuoteReading] = useState(false);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FinanceError>();
  const [feedback, setFeedback] = useState('');
  const [result, setResult] = useState<QuickResult>();

  const alive = useRef(true);
  const read = useRef<AbortController | null>(null);
  const quoteRead = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const attempt = useRef<
    { signature: string; operation: QuickOperation } | undefined
  >(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const methods = useRef(new Map<string, QuickMethod>());

  const blocked = error?.status === 401 || error?.status === 403;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      read.current?.abort();
      quoteRead.current?.abort();
      mutation.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (result) heading.current?.focus();
  }, [result]);

  const clear = useCallback(() => {
    setServiceId('');
    setServiceLabel('');
    setQuantity('1');
    setMethodId('');
    setPresented('');
    setFee('0,00');
    setEvidence('');
    setExternal('');
    setSettlement('pending');
    setSettledOn('');
    setKind('none');
    setAdjustValue('');
    setAdjustReason('');
    setPricing(false);
    setQuote(undefined);
    setResult(undefined);
    attempt.current = undefined;
    setFeedback('');
  }, []);

  const fail = useCallback(
    (cause: unknown) => {
      const e = financeError(cause);
      if ([401, 403, 404].includes(e.status)) {
        read.current?.abort();
        quoteRead.current?.abort();
        mutation.current?.abort();
        methods.current.clear();
        setReading(false);
        setQuoteReading(false);
        setData(undefined);
        clear();
      }
      setError(e);
    },
    [clear],
  );

  useEffect(() => {
    if (blocked || mutation.current) return;
    const c = new AbortController();
    read.current = c;
    setReading(true);

    async function loadAll() {
      const targetSession = attempt.current ? null : sessionId;
      const first = await financeApi.quickContext(
        office,
        targetSession,
        search,
        1,
        1,
        1,
        c.signal,
      );
      if (c.signal.aborted) return;

      let services = mergeItemsByKey([], first.services, s => s.id);
      let sessions = mergeItemsByKey([], first.sessions, s => s.id);
      let loadedMethods = mergeItemsByKey([], first.methods, m => m.id);
      let servicesTotal = first.services_total;
      let sessionsTotal = first.sessions_total;
      let methodsTotal = first.methods_total;
      let svcPage = 1;
      let sessPage = 1;
      let methPage = 1;
      let lastSvcBatch = first.services.length;
      let lastSessBatch = first.sessions.length;
      let lastMethBatch = first.methods.length;

      const cacheMethods = (selId: string | undefined, list: QuickMethod[]) => {
        if (!selId) return;
        for (const item of list) {
          methods.current.set(`${selId}:${item.id}`, item);
        }
      };

      const publish = () => {
        if (c.signal.aborted) return;
        if (first.selected_session) {
          const id = first.selected_session.id;
          cacheMethods(id, loadedMethods);
          setSessionId(old => old ?? id);
        }
        setData({
          ...first,
          services,
          sessions,
          methods: loadedMethods,
          services_total: servicesTotal,
          sessions_total: sessionsTotal,
          methods_total: methodsTotal,
        });
        setError(undefined);
      };

      publish();

      while (
        !c.signal.aborted &&
        (shouldLoadMoreCashPages({
          loadedCount: services.length,
          total: servicesTotal,
          lastBatchSize: lastSvcBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        }) ||
          shouldLoadMoreCashPages({
            loadedCount: sessions.length,
            total: sessionsTotal,
            lastBatchSize: lastSessBatch,
            pageSize: CASH_LIST_BATCH_SIZE,
            maxItems: CASH_LIST_AUTO_LOAD_CAP,
          }) ||
          shouldLoadMoreCashPages({
            loadedCount: loadedMethods.length,
            total: methodsTotal,
            lastBatchSize: lastMethBatch,
            pageSize: 50,
            maxItems: 200,
          }))
      ) {
        const wantSvc = shouldLoadMoreCashPages({
          loadedCount: services.length,
          total: servicesTotal,
          lastBatchSize: lastSvcBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        });
        const wantSess = shouldLoadMoreCashPages({
          loadedCount: sessions.length,
          total: sessionsTotal,
          lastBatchSize: lastSessBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        });
        const wantMeth = shouldLoadMoreCashPages({
          loadedCount: loadedMethods.length,
          total: methodsTotal,
          lastBatchSize: lastMethBatch,
          pageSize: 50,
          maxItems: 200,
        });
        const nextSvc = wantSvc ? svcPage + 1 : svcPage;
        const nextSess = wantSess ? sessPage + 1 : sessPage;
        const nextMeth = wantMeth ? methPage + 1 : methPage;
        try {
          const next = await financeApi.quickContext(
            office,
            targetSession,
            search,
            nextSvc,
            nextSess,
            nextMeth,
            c.signal,
          );
          if (c.signal.aborted) return;
          let progressed = false;
          if (wantSvc) {
            const before = services.length;
            services = mergeItemsByKey(services, next.services, s => s.id);
            servicesTotal = next.services_total;
            svcPage = nextSvc;
            lastSvcBatch = next.services.length;
            if (services.length > before) progressed = true;
          }
          if (wantSess) {
            const before = sessions.length;
            sessions = mergeItemsByKey(sessions, next.sessions, s => s.id);
            sessionsTotal = next.sessions_total;
            sessPage = nextSess;
            lastSessBatch = next.sessions.length;
            if (sessions.length > before) progressed = true;
          }
          if (wantMeth) {
            const before = loadedMethods.length;
            loadedMethods = mergeItemsByKey(
              loadedMethods,
              next.methods,
              m => m.id,
            );
            methodsTotal = next.methods_total;
            methPage = nextMeth;
            lastMethBatch = next.methods.length;
            if (loadedMethods.length > before) progressed = true;
          }
          publish();
          if (!progressed) break;
        } catch (cause) {
          if (c.signal.aborted) return;
          const issue = financeError(cause);
          if ([401, 403, 404].includes(issue.status)) throw cause;
          break;
        }
      }
    }

    void loadAll()
      .catch(e => {
        if (!c.signal.aborted) fail(e);
      })
      .finally(() => {
        if (!c.signal.aborted) setReading(false);
      });

    return () => c.abort();
  }, [office, sessionId, search, revision, blocked, fail]);

  const adjustment: ServiceAdjustment = {
    kind,
    value:
      kind === 'none' || kind === 'courtesy'
        ? 0
        : (serviceAmountToUnits(adjustValue) ?? -1),
    reason: kind === 'none' ? '' : adjustReason.trim(),
  };
  const qty = Number(quantity);
  const signature = JSON.stringify([serviceId, qty, adjustment]);
  const selectedSession =
    data?.selected_session &&
    (!sessionId || data.selected_session.id === sessionId)
      ? data.selected_session
      : undefined;

  useEffect(() => {
    if (
      blocked ||
      !serviceId ||
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > 100000 ||
      adjustment.value < 0 ||
      (adjustment.kind !== 'none' && adjustment.reason.length < 1)
    ) {
      setQuoteReading(false);
      return;
    }
    const c = new AbortController();
    quoteRead.current = c;
    setQuoteReading(true);
    void servicesApi
      .quote(office, serviceId, qty, adjustment, c.signal)
      .then(value => {
        if (!c.signal.aborted) {
          setQuote({ signature, value });
          setError(undefined);
        }
      })
      .catch(e => {
        if (!c.signal.aborted) fail(e);
      })
      .finally(() => {
        if (!c.signal.aborted) setQuoteReading(false);
      });
    return () => c.abort();
  }, [office, signature, blocked, fail]);

  // Context and quote versions are observations, not changes to the operator's intent.
  const intent = JSON.stringify([
    sessionId,
    serviceId,
    qty,
    adjustment,
    methodId,
    presented,
    fee,
    settlement,
    settledOn,
    external.trim(),
    evidence.trim(),
  ]);
  const replaying = attempt.current?.signature === intent;
  const quoted = quote?.signature === signature ? quote.value : undefined;
  const definition =
    quote?.value.service_id === serviceId ? quote.value.definition : undefined;
  const method = methods.current.get(`${sessionId ?? ''}:${methodId}`);
  const zero =
    (replaying
      ? attempt.current!.operation.quoted_total_cents
      : quoted?.total_cents) === 0;
  const locked = busy || reading;

  const pricingOptions = [
    { kind: 'none', label: 'Preço do catálogo' },
    ...(context.permissions.includes('services.discount') &&
    definition &&
    definition.max_discount_bps > 0
      ? [{ kind: 'discount', label: 'Desconto (%)' }]
      : []),
    ...(context.permissions.includes('services.surcharge') &&
    definition &&
    definition.max_surcharge_bps > 0
      ? [{ kind: 'surcharge', label: 'Acréscimo (%)' }]
      : []),
    ...(context.permissions.includes('services.courtesy') &&
    definition?.allow_courtesy
      ? [{ kind: 'courtesy', label: 'Cortesia autorizada' }]
      : []),
    ...(context.permissions.includes('services.price_override') &&
    definition?.allow_price_override
      ? [{ kind: 'override', label: 'Preço unitário autorizado (R$)' }]
      : []),
  ];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || mutation.current || blocked || reading) return;
    if (!replaying) {
      if (!selectedSession) {
        setFeedback(
          'O caixa não está aberto. Só é possível repetir a mesma tentativa preservada; para outra intenção, abra seu próprio caixa.',
        );
        return;
      }
      if (quoteReading || !quoted) return;
      const op: QuickOperation = {
        session_id: selectedSession.id,
        expected_session_version: selectedSession.version,
        service_id: serviceId,
        expected_service_version: quoted.version,
        quantity: qty,
        adjustment,
        quoted_total_cents: quoted.total_cents,
        payment_method_id: zero ? null : methodId || null,
        presented_cents:
          !zero && method?.type === 'cash'
            ? cashAmountToCents(presented)
            : null,
        fee_cents:
          !zero && method?.type === 'card'
            ? (cashAmountToCents(fee) ?? -1)
            : 0,
        settlement:
          !zero && method?.type === 'card' ? settlement : 'not_applicable',
        settled_on:
          !zero && method?.type === 'card' && settlement === 'settled'
            ? settledOn || null
            : null,
        external_reference: zero ? null : external.trim() || null,
        evidence: evidence.trim(),
        idempotency_key: crypto.randomUUID(),
      };
      if (
        !validQuickOperation(op) ||
        (!zero && !method) ||
        (!zero && method?.type === 'cash' && op.presented_cents === null)
      ) {
        setFeedback(
          'Confira serviço, quantidade, recebimento e evidência (cinco a 500 caracteres).',
        );
        return;
      }
      attempt.current = { signature: intent, operation: op };
    }

    const operation = attempt.current!.operation;
    const c = new AbortController();
    mutation.current = c;
    read.current?.abort();
    quoteRead.current?.abort();
    setBusy(true);
    setReading(false);
    setQuoteReading(false);
    setError(undefined);
    setFeedback('');

    try {
      const value = await financeApi.quick(office, operation, c.signal);
      if (!c.signal.aborted && alive.current) {
        setResult(value);
        attempt.current = undefined;
        noticesChanged();
      }
    } catch (cause) {
      if (!c.signal.aborted && alive.current) {
        const issue = financeError(cause);
        fail(issue);
        if (issue.status === 409) {
          clear();
          setRevision(n => n + 1);
          setFeedback(
            'O serviço ou caixa mudou. Selecione e confira novamente; nenhuma confirmação nova foi presumida.',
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

  const officeSelector =
    contexts.length > 1 ? (
      <label className="cash-office-select" htmlFor="quick-office-select">
        <span>Escritório</span>
        <select
          id="quick-office-select"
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

  return (
    <OperationLayout
      busy={busy}
      viewportLock
      contextActions={
        !blocked && !result ? (
          <>
            <p>Atendimento rápido</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPricing(v => !v)}
            >
              {pricing ? 'Ocultar condições de preço' : 'Condições de preço'}
            </button>
            <CrossLink
              to={paths.requests}
              origin={{ office_id: office, label: 'Voltar ao atendimento rápido' }}
              state={{ office_id: office }}
            >
              Atendimentos completos
            </CrossLink>
            <CrossLink
              to={paths.cash}
              origin={{ office_id: office, label: 'Voltar ao atendimento rápido' }}
              state={{ office_id: office }}
            >
              Consultar meu caixa
            </CrossLink>
          </>
        ) : undefined
      }
    >
      <div className="cash-main team-main finance19-main quick-main is-viewport-screen">
        <OperationHeading
          context={context}
          title="Atendimento rápido"
          description="Serviço, recebimento e conclusão no seu próprio caixa."
          showRole={false}
          action={officeSelector}
        />

        <div className="cash-body-scroll">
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
          ) : result ? (
            <section className="quick-result cash-panel-card">
              <h2 ref={heading} tabIndex={-1}>
                Atendimento concluído
              </h2>
              <p>
                <strong>{result.protocol}</strong> ·{' '}
                {reportMoney(result.total_cents)}
              </p>
              <p className="customer-note">
                {result.payment_id
                  ? 'Recebimento confirmado e cobrança vinculada.'
                  : 'Concluído sem cobrança; nenhum recebimento fictício foi criado.'}{' '}
                Histórico do operador preservado.
              </p>
              <div className="account-actions">
                <button
                  type="button"
                  className="cash-btn-primary"
                  onClick={() => {
                    clear();
                    setSessionId(null);
                    setRevision(n => n + 1);
                  }}
                >
                  Novo atendimento
                </button>
                <CrossLink
                  className="cash-btn-outline"
                  to={paths.cash}
                  origin={{ office_id: office, label: 'Voltar ao atendimento rápido' }}
                  state={{ office_id: office }}
                >
                  Consultar caixa
                </CrossLink>
              </div>
            </section>
          ) : (
            <>
              <div className="finance19-section-heading cash-panel-card reports-meta-bar">
                <p className="customer-note">
                  Sem cadastro de cliente quando a política do serviço dispensa
                  identificação.
                </p>
                <button
                  type="button"
                  className="cash-circle-btn"
                  aria-label="Atualizar atendimento rápido"
                  title="Atualizar atendimento rápido"
                  disabled={locked}
                  onClick={() => setRevision(n => n + 1)}
                >
                  <RefreshCw size={17} aria-hidden="true" />
                </button>
              </div>

              {data && (
                <form
                  className="quick-form cash-panel-card"
                  onSubmit={submit}
                  noValidate
                >
                  <fieldset disabled={busy}>
                    <div className="finance19-grid">
                      <label className="team-field quick-wide">
                        Meu caixa
                        <select
                          value={selectedSession?.id ?? ''}
                          disabled={locked}
                          onChange={e => {
                            setSessionId(e.target.value || null);
                            setMethodId('');
                            setPresented('');
                            setEvidence('');
                            attempt.current = undefined;
                          }}
                        >
                          <option value="">Selecione um caixa aberto</option>
                          {selectedSession &&
                            !data.sessions.some(
                              s => s.id === selectedSession.id,
                            ) && (
                              <option value={selectedSession.id}>
                                {selectedSession.unit_name}
                              </option>
                            )}
                          {data.sessions.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.unit_name} · espécie {reportMoney(s.cash_cents)}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="team-field">
                        Serviço rápido
                        <select
                          value={serviceId}
                          disabled={locked}
                          onChange={e => {
                            setServiceId(e.target.value);
                            setServiceLabel(
                              data.services.find(s => s.id === e.target.value)
                                ?.name ?? '',
                            );
                            setKind('none');
                            setAdjustValue('');
                            setAdjustReason('');
                            setFeedback('');
                          }}
                        >
                          <option value="">Selecione o serviço</option>
                          {serviceId &&
                            !data.services.some(s => s.id === serviceId) && (
                              <option value={serviceId}>{serviceLabel}</option>
                            )}
                          {data.services.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.name} · {reportMoney(s.price_cents)}/{s.unit}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="team-field">
                        Quantidade
                        <input
                          type="number"
                          inputMode="numeric"
                          min={definition?.quantity_min ?? 1}
                          max={definition?.quantity_max ?? 100000}
                          value={quantity}
                          onChange={e => setQuantity(e.target.value)}
                        />
                      </label>
                    </div>

                    {(data.services_total > 5 || search) && (
                      <details className="finance19-details">
                        <summary>Buscar outras opções</summary>
                        <div className="quick-search-row">
                          <label className="team-field">
                            Buscar serviço
                            <input
                              value={query}
                              maxLength={120}
                              onChange={e => setQuery(e.target.value)}
                            />
                          </label>
                          <button
                            type="button"
                            className="cash-btn-outline"
                            disabled={locked}
                            onClick={() => setSearch(query.trim())}
                          >
                            Buscar serviço
                          </button>
                        </div>
                      </details>
                    )}

                    {pricing && (
                      <div className="quick-price-options">
                        <label className="team-field">
                          Condição de preço
                          <select
                            value={kind}
                            onChange={e =>
                              setKind(
                                e.target.value as ServiceAdjustment['kind'],
                              )
                            }
                          >
                            {pricingOptions.map(p => (
                              <option key={p.kind} value={p.kind}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        {!['none', 'courtesy'].includes(kind) && (
                          <label className="team-field">
                            {kind === 'override'
                              ? 'Preço unitário (R$)'
                              : 'Percentual (%)'}
                            <input
                              inputMode="decimal"
                              value={adjustValue}
                              onChange={e => setAdjustValue(e.target.value)}
                            />
                          </label>
                        )}
                        {kind !== 'none' && (
                          <label className="team-field">
                            Motivo da condição
                            <textarea
                              rows={1}
                              maxLength={500}
                              value={adjustReason}
                              onChange={e => setAdjustReason(e.target.value)}
                            />
                          </label>
                        )}
                        <label className="team-field">
                          Referência externa, se houver
                          <input
                            maxLength={120}
                            value={external}
                            onChange={e => setExternal(e.target.value)}
                          />
                        </label>
                      </div>
                    )}

                    <dl className="finance19-metrics quick-totals">
                      <div aria-label="Total do serviço">
                        <dt>Total confirmado</dt>
                        <dd>{quoted ? reportMoney(quoted.total_cents) : '—'}</dd>
                      </div>
                      {method?.type === 'cash' && !zero && (
                        <div>
                          <dt>Troco</dt>
                          <dd>
                            {quoted &&
                            cashAmountToCents(presented) !== null &&
                            cashAmountToCents(presented)! >= quoted.total_cents
                              ? reportMoney(
                                  cashAmountToCents(presented)! -
                                    quoted.total_cents,
                                )
                              : '—'}
                          </dd>
                        </div>
                      )}
                    </dl>

                    {!zero && (
                      <div className="finance19-grid">
                        <label className="team-field">
                          Forma de recebimento
                          <select
                            value={methodId}
                            disabled={locked || !selectedSession}
                            onChange={e => {
                              setMethodId(e.target.value);
                              setPresented('');
                              setFee('0,00');
                              setSettlement('pending');
                              setSettledOn('');
                            }}
                          >
                            <option value="">
                              Selecione o meio e destino
                            </option>
                            {method &&
                              !data.methods.some(m => m.id === method.id) && (
                                <option value={method.id}>
                                  {method.name} · {method.account_name}
                                </option>
                              )}
                            {data.methods.map(m => (
                              <option key={m.id} value={m.id}>
                                {m.name} · {m.account_name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {method?.type === 'cash' && (
                          <label className="team-field">
                            Valor apresentado (R$)
                            <input
                              inputMode="decimal"
                              maxLength={17}
                              value={presented}
                              onChange={e => setPresented(e.target.value)}
                            />
                          </label>
                        )}
                        {method?.type === 'card' && (
                          <>
                            <label className="team-field">
                              Taxa do cartão (R$)
                              <input
                                inputMode="decimal"
                                value={fee}
                                onChange={e => setFee(e.target.value)}
                              />
                            </label>
                            <label className="team-field">
                              Liquidação do cartão
                              <select
                                value={settlement}
                                onChange={e =>
                                  setSettlement(
                                    e.target.value as 'pending' | 'settled',
                                  )
                                }
                              >
                                <option value="pending">
                                  Pendente de liquidação
                                </option>
                                <option value="settled">
                                  Crédito conferido
                                </option>
                              </select>
                            </label>
                            {settlement === 'settled' && (
                              <label className="team-field">
                                Data da liquidação
                                <input
                                  type="date"
                                  value={settledOn}
                                  onChange={e => setSettledOn(e.target.value)}
                                />
                              </label>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    <label className="team-field quick-evidence">
                      {zero
                        ? 'Evidência da conclusão'
                        : 'Evidência do recebimento'}
                      <textarea
                        rows={2}
                        maxLength={1000}
                        value={evidence}
                        onChange={e => setEvidence(e.target.value)}
                      />
                    </label>
                  </fieldset>

                  <p className="customer-note">
                    Preço e permissões são conferidos no servidor. Comprovante
                    isolado não confirma pagamento.
                  </p>
                  <div className="account-actions">
                    <button
                      className="cash-btn-primary"
                      disabled={
                        locked || (!replaying && (quoteReading || !quoted))
                      }
                    >
                      {zero ? 'Concluir sem cobrança' : 'Concluir e receber'}
                    </button>
                    <button
                      className="cash-btn-outline"
                      type="button"
                      disabled={busy}
                      onClick={clear}
                    >
                      Limpar
                    </button>
                  </div>
                  {!selectedSession && (
                    <p className="form-feedback">
                      Só é possível repetir a mesma tentativa preservada. Para
                      um novo atendimento ou valores alterados, abra seu próprio
                      caixa em Caixa.
                    </p>
                  )}
                  {!data.services.length && (
                    <p className="customer-note">
                      Nenhum serviço simples disponível. Campos, cadastro,
                      aprovação ou assinatura exigidos continuam em
                      Atendimentos.
                    </p>
                  )}
                </form>
              )}

              {!data && !reading && !error && (
                <p className="customer-note">
                  Use Atualizar para consultar as opções disponíveis.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </OperationLayout>
  );
}
