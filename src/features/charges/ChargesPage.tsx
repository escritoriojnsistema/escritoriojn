import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type UIEvent,
} from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import {
  chargeAmountToCents,
  validInstallments,
  type ChargeMutation,
  type ChargeView,
  type InstallmentInput,
} from '../../../shared/charges';
import { paths } from '../../app/routes';
import { DiscountApprovalForm } from '../approvals/DiscountApprovalForm';
import { useAuth } from '../auth/AuthProvider';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from '../cash/cashListModel';
import { ManualPaymentAction } from '../cash/ManualPaymentAction';
import { TeamCollectionPanel } from '../cash/TeamCollectionPanel';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { CrossLink } from '../operation/CrossLink';
import {
  consumePendingReturnPatch,
  useCrossNavigation,
} from '../operation/navigationHistory';
import { smartDocumentsApi } from '../smartDocuments/api';
import { chargesApi, chargesError, ChargesError } from './api';
import { ChargeRequestPicker } from './ChargeRequestPicker';
import '../team/team.css';
import '../customers/customers.css';
import '../services/services.css';
import '../requests/requests.css';
import '../payments/payments.css';
import '../settings/paymentProviders.css';
import '../cash/cash.css';
import './charges.css';

const money = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    cents / 100,
  );
const today = () => new Date().toLocaleDateString('en-CA');

type ChargeState = {
  view: ChargeView;
  loadedPage: number;
  lastBatchSize: number;
};

export default function ChargesPage({
  embedded = false,
  office: fixedOffice,
  initialRequestId,
  onNavigateToCashTab,
}: {
  embedded?: boolean;
  office?: string;
  initialRequestId?: string;
  onNavigateToCashTab?: (tab: 'charges' | 'own' | 'configuration') => void;
} = {}) {
  const auth = useAuth();
  const location = useLocation();
  const [office, setOffice] = useState<string>(
    typeof location.state?.office_id === 'string'
      ? location.state.office_id
      : '',
  );
  const contexts = auth.contexts.filter(
    c =>
      c.role_code !== 'client' &&
      c.permissions.includes('requests.read') &&
      c.permissions.includes('charges.read'),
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
    <Workspace
      key={context.office_id}
      context={context}
      contexts={contexts}
      embedded={embedded}
      initialRequestId={initialRequestId}
      onNavigateToCashTab={onNavigateToCashTab}
      onOffice={setOffice}
    />
  );
}

function Workspace({
  context,
  contexts,
  embedded,
  initialRequestId,
  onNavigateToCashTab,
  onOffice,
}: {
  context: AccessContext;
  contexts: AccessContext[];
  embedded: boolean;
  initialRequestId?: string;
  onNavigateToCashTab?: (tab: 'charges' | 'own' | 'configuration') => void;
  onOffice: (id: string) => void;
}) {
  const { syncCurrentState, location } = useCrossNavigation('team');
  const lastInitialRequestRef = useRef<string | undefined>(initialRequestId);
  const [request, setRequest] = useState<string>(() => {
    if (embedded && initialRequestId) return initialRequestId;
    return location.state?.office_id === context.office_id &&
      typeof location.state?.request_id === 'string'
      ? location.state.request_id
      : '';
  });
  useEffect(() => {
    if (embedded) {
      if (initialRequestId && initialRequestId !== lastInitialRequestRef.current) {
        lastInitialRequestRef.current = initialRequestId;
        setRequest(initialRequestId);
      }
      return;
    }
    const pendingPatch = consumePendingReturnPatch(location.pathname);
    const merged: Record<string, unknown> = {
      ...(location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : {}),
      ...(pendingPatch ?? {}),
    };
    if (
      (!merged.office_id || merged.office_id === context.office_id) &&
      typeof merged.request_id === 'string' &&
      merged.request_id !== request
    ) {
      setRequest(merged.request_id);
    }
  }, [
    embedded,
    initialRequestId,
    location.key,
    location.pathname,
    location.state,
    context.office_id,
  ]);
  useEffect(() => {
    if (embedded) return;
    syncCurrentState({
      office_id: context.office_id,
      request_id: request || undefined,
    });
  }, [embedded, context.office_id, request, syncCurrentState]);
  const [chargeState, setChargeState] = useState<ChargeState>();
  const [error, setError] = useState<ChargesError>();
  const [feedback, setFeedback] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  const generation = useRef(0);
  const alive = useRef(true);
  const pending = useRef<AbortController | null>(null);
  const readAbort = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const locked = useRef(false);

  const data = chargeState?.view;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pending.current?.abort();
      readAbort.current?.abort();
    };
  }, []);

  const fail = useCallback((cause: { status: number; code?: string }) => {
    const e = new ChargesError(cause.status, cause.code);
    setError(e);
    if ([401, 403, 404].includes(e.status)) {
      generation.current++;
      pending.current?.abort();
      readAbort.current?.abort();
      setChargeState(undefined);
      setRequest('');
      setFeedback('');
      if (e.status !== 404) setBlocked(true);
    }
  }, []);

  useEffect(() => {
    if (!request || blocked) return;
    const controller = new AbortController();
    readAbort.current = controller;
    loadingMoreRef.current = false;
    const started = generation.current;

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        chargesApi.view(context.office_id, request, targetPage, signal),
      getItems: view => view.charge?.history ?? [],
      getTotal: view => view.charge?.history_total ?? 0,
      getKey: entry => entry.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: controller.signal,
      isFatalError: cause => {
        const st = chargesError(cause).status;
        return st === 401 || st === 403 || st === 404;
      },
      onProgress: progress => {
        if (!controller.signal.aborted && generation.current === started) {
          const base = progress.firstPage;
          setChargeState({
            view: base.charge
              ? {
                  ...base,
                  charge: {
                    ...base.charge,
                    history: progress.items,
                    history_total: progress.total,
                  },
                }
              : base,
            loadedPage: progress.loadedPage,
            lastBatchSize: progress.lastBatchSize,
          });
          setError(undefined);
        }
      },
    })
      .then(result => {
        if (!controller.signal.aborted && generation.current === started) {
          const base = result.firstPage;
          setChargeState({
            view: base.charge
              ? {
                  ...base,
                  charge: {
                    ...base.charge,
                    history: result.items,
                    history_total: result.total,
                  },
                }
              : base,
            loadedPage: result.loadedPage,
            lastBatchSize: result.lastBatchSize,
          });
          setError(undefined);
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && generation.current === started) {
          fail(chargesError(cause));
        }
      });

    return () => controller.abort();
  }, [request, revision, blocked, context.office_id, fail]);

  const loadMoreHistory = useCallback(async () => {
    if (
      !chargeState?.view.charge ||
      !request ||
      blocked ||
      loadingMoreRef.current
    ) {
      return;
    }
    if (
      !shouldLoadMoreCashPages({
        loadedCount: chargeState.view.charge.history.length,
        total: chargeState.view.charge.history_total,
        lastBatchSize: chargeState.lastBatchSize,
        pageSize: CASH_LIST_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreRef.current = true;
    const started = generation.current;
    const nextPage = chargeState.loadedPage + 1;
    const signal = readAbort.current?.signal;
    try {
      const next = await chargesApi.view(
        context.office_id,
        request,
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || generation.current !== started) {
        return;
      }
      setChargeState(prev => {
        if (!prev?.view.charge || !next.charge) return prev;
        return {
          view: {
            ...prev.view,
            charge: {
              ...prev.view.charge,
              history: mergeItemsByKey(
                prev.view.charge.history,
                next.charge.history,
                entry => entry.id,
              ),
              history_total: next.charge.history_total,
            },
          },
          loadedPage: nextPage,
          lastBatchSize: next.charge.history.length,
        };
      });
    } catch {
      // Keep loaded history entries on transient failure
    } finally {
      loadingMoreRef.current = false;
    }
  }, [chargeState, request, blocked, context.office_id]);

  const handleHistoryScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMoreHistory();
      }
    },
    [loadMoreHistory],
  );

  function select(id: string) {
    if (locked.current) return;
    generation.current++;
    setRequest(id);
    setChargeState(undefined);
    setError(undefined);
    setFeedback('');
  }

  async function command(work: (signal: AbortSignal) => Promise<ChargeView>) {
    if (locked.current || blocked) return;
    locked.current = true;
    setBusy(true);
    setError(undefined);
    setFeedback('');
    const controller = new AbortController();
    pending.current = controller;
    const started = ++generation.current;
    try {
      const result = await work(controller.signal);
      if (
        alive.current &&
        !controller.signal.aborted &&
        started === generation.current
      ) {
        setChargeState({
          view: result,
          loadedPage: 1,
          lastBatchSize: result.charge?.history.length ?? 0,
        });
        setFeedback(
          result.charge?.status === 'cancelada'
            ? 'Cobrança cancelada. O histórico foi preservado.'
            : 'Cobrança registrada com histórico preservado.',
        );
      }
    } catch (cause) {
      if (
        alive.current &&
        !controller.signal.aborted &&
        started === generation.current
      ) {
        fail(chargesError(cause));
      }
    } finally {
      if (alive.current && pending.current === controller) {
        pending.current = null;
        locked.current = false;
        setBusy(false);
      }
    }
  }

  const officeSelector =
    !embedded && contexts.length > 1 ? (
      <label className="cash-office-select" htmlFor="charges-office-select">
        <span>Escritório</span>
        <select
          id="charges-office-select"
          disabled={busy}
          value={context.office_id}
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
      {feedback && (
        <p role="status" className="form-feedback">
          {feedback}
        </p>
      )}
      {error && (
        <p role="alert" className="form-feedback error">
          {error.message}
        </p>
      )}
      {blocked ? (
        <div className="cash-blocked-card">
          <Link className="cash-btn-outline" to={paths.team}>
            Verificar acesso
          </Link>
        </div>
      ) : (
        <>
          {!request ? (
            <ChargeRequestPicker
              office={context.office_id}
              busy={busy}
              onSelect={select}
              onFailure={fail}
            />
          ) : (
            <div className="charges-toolbar cash-panel-card">
              <strong>{data?.protocol ?? 'Atendimento selecionado'}</strong>
              <div className="charges-toolbar-actions">
                <button
                  data-operation-local-return
                  type="button"
                  className="cash-btn-outline is-compact"
                  disabled={busy}
                  onClick={() => select('')}
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>Trocar solicitação</span>
                </button>
                <button
                  type="button"
                  className="cash-circle-btn charges-refresh"
                  aria-label="Atualizar cobrança"
                  title="Atualizar cobrança"
                  disabled={busy}
                  onClick={() => setRevision(n => n + 1)}
                >
                  <RefreshCw size={17} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {data && (
            <>
              <div className="cash-panel-card charges-section-card">
                <h3>Itens da obrigação</h3>
                <ul className="charges-items" aria-label="Itens da obrigação">
                  {data.items.map(i => (
                    <li key={i.request_item_id}>
                      <span>
                        {i.name} · {i.quantity} × {money(i.unit_price_cents)}
                        {i.adjustment.kind !== 'none' && (
                          <small className="charges-snapshot-adjustment">
                            Ajuste do item:{' '}
                            {
                              {
                                discount: 'Desconto',
                                surcharge: 'Acréscimo',
                                courtesy: 'Cortesia',
                                override: 'Preço definido',
                              }[i.adjustment.kind]
                            }{' '}
                            · {i.adjustment.reason}
                          </small>
                        )}
                      </span>
                      <strong>{money(i.total_cents)}</strong>
                    </li>
                  ))}
                </ul>

                {data.following_only && !data.charge?.can_cancel && (
                  <p className="customer-note">
                    Acompanhamento: decisões exclusivas do responsável atual.
                  </p>
                )}

                {data.charge ? (
                  <>
                    <dl className="charges-totals">
                      <div>
                        <dt>Obrigação vigente</dt>
                        <dd>{money(data.charge.due_cents)}</dd>
                      </div>
                      <div>
                        <dt>Alocações / recebido</dt>
                        <dd>{money(data.charge.allocated_cents)}</dd>
                      </div>
                      <div>
                        <dt>Saldo em aberto</dt>
                        <dd>{money(data.charge.balance_cents)}</dd>
                      </div>
                    </dl>
                    {data.charge.status === 'cancelada' ? (
                      <p className="customer-note">
                        <strong>Cobrança cancelada.</strong> O registro continua
                        disponível para consulta no histórico financeiro.{' '}
                        <CrossLink
                          to={paths.requests}
                          origin={{
                            office_id: context.office_id,
                            request_id: data.request_id,
                            protocol: data.protocol,
                            ...(embedded ? { tab: 'charges' } : {}),
                            label: `Voltar à cobrança ${data.protocol}`,
                          }}
                          state={{
                            office_id: context.office_id,
                            request_id: data.request_id,
                          }}
                        >
                          Abrir solicitação
                        </CrossLink>
                      </p>
                    ) : (
                      <p className="customer-note">
                        Estado:{' '}
                        {data.charge.due_cents === 0
                          ? 'Sem valor devido'
                          : data.charge.balance_cents === 0
                            ? 'Paga'
                            : 'Em aberto'}
                        .
                      </p>
                    )}
                    <ul className="charges-items" aria-label="Parcelas vigentes">
                      {data.charge.installments.map(i => (
                        <li key={i.number}>
                          <span>
                            Parcela {i.number} · {i.due_date}
                          </span>
                          <strong>{money(i.amount_cents)}</strong>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="charges-items-total">
                    Total dos itens:{' '}
                    <strong>
                      {money(
                        data.items.reduce((sum, i) => sum + i.total_cents, 0),
                      )}
                    </strong>
                  </p>
                )}
              </div>

              <ChargeDecisions
                key={`${data.request_id}:${data.charge?.version ?? 0}`}
                data={data}
                busy={busy}
                office={context.office_id}
                command={command}
              />

              {data.charge &&
                data.charge.status === 'aberta' &&
                data.charge.balance_cents > 0 && (
                  <>
                    <ManualPaymentAction
                      key={`charge-manual:${data.charge.id}:${data.charge.version}`}
                      office={context.office_id}
                      requestId={data.request_id}
                      protocol={data.protocol}
                      origin="cobrancas"
                      charge={{
                        charge_id: data.charge.id,
                        charge_version: data.charge.version,
                        request_id: data.request_id,
                        protocol: data.protocol,
                        origin: 'cobrancas',
                        service_summary:
                          data.items.map(i => i.name).join(' · ') ||
                          'Serviços do atendimento',
                        due_cents: data.charge.due_cents,
                        paid_cents: data.charge.allocated_cents,
                        balance_cents: data.charge.balance_cents,
                        status: data.charge.status,
                        installments: data.charge.installments,
                      }}
                      defaultOpen={Boolean(
                        location.state?.open_manual_payment &&
                          location.state?.request_id === data.request_id,
                      )}
                      disabled={busy}
                      returnLabel={`Voltar para cobrança ${data.protocol}`}
                      onNavigateToCashTab={embedded ? onNavigateToCashTab : undefined}
                      onPaymentRecorded={msg => {
                        setFeedback(msg);
                        setRevision(n => n + 1);
                      }}
                    />
                    <TeamCollectionPanel
                      office={context.office_id}
                      officeName={context.office_name}
                      chargeId={data.charge.id}
                      chargeVersion={data.charge.version}
                      protocol={data.protocol}
                      serviceSummary={data.items.map(i => i.name).join(' · ')}
                      balanceCents={data.charge.balance_cents}
                      disabled={busy}
                      onPaymentConfirmed={() => setRevision(n => n + 1)}
                    />
                  </>
                )}

              {data.charge &&
                data.charge.status === 'aberta' &&
                data.charge.balance_cents > 0 &&
                !data.charge.can_discount && (
                  <DiscountApprovalForm
                    office={context.office_id}
                    chargeId={data.charge.id}
                    chargeVersion={data.charge.version}
                    requestId={data.request_id}
                    protocol={data.protocol}
                    serviceSummary={data.items.map(i => i.name).join(' · ')}
                    originalCents={data.charge.due_cents}
                    balanceCents={data.charge.balance_cents}
                    disabled={busy}
                    onSubmitted={msg => setFeedback(msg)}
                  />
                )}

              {data.charge && (
                <details className="service-section cash-panel-card charges-section-card">
                  <summary>
                    Histórico da cobrança ·{' '}
                    {formatCashCount(
                      data.charge.history_total,
                      'evento',
                      'eventos',
                    )}
                  </summary>
                  {!data.charge.history.length ? (
                    <p className="customer-note">Sem eventos registrados.</p>
                  ) : (
                    <ul
                      className="charges-items charges-history-list"
                      onScroll={handleHistoryScroll}
                    >
                      {data.charge.history.map(e => (
                        <li key={e.id}>
                          <span>
                            {e.kind === 'created'
                              ? 'Criação'
                              : e.kind === 'adjusted'
                                ? 'Ajuste'
                                : 'Cancelamento'}{' '}
                            · {e.actor_name ?? 'Equipe'} ·{' '}
                            {new Date(e.created_at).toLocaleString('pt-BR')} ·{' '}
                            {e.reason}
                          </span>
                          <strong>{money(e.delta_cents)}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )}

              {((!data.charge && data.can_create) ||
                (data.charge?.can_adjust &&
                  data.charge.can_discount &&
                  data.charge.balance_cents > 0)) && (
                <CourtesyForm
                  office={context.office_id}
                  requestId={data.request_id}
                  chargeId={data.charge?.id ?? null}
                  waiveCents={
                    data.charge
                      ? data.charge.balance_cents
                      : data.items.reduce((sum, i) => sum + i.total_cents, 0)
                  }
                  busy={busy}
                  command={command}
                />
              )}
            </>
          )}
        </>
      )}
    </>
  );

  if (embedded) {
    return <div className="charges-main is-embedded">{innerBody}</div>;
  }

  return (
    <OperationLayout office={context.office_id} busy={busy} viewportLock>
      <div className="charges-main cash-main team-main is-viewport-screen">
        <OperationHeading
          context={context}
          showRole={false}
          title="Cobranças"
          description="Obrigações e parcelas dos atendimentos."
          action={officeSelector}
        />
        <div className="cash-body-scroll">{innerBody}</div>
      </div>
    </OperationLayout>
  );
}

function ChargeDecisions({
  data,
  busy,
  office,
  command,
}: {
  data: ChargeView;
  busy: boolean;
  office: string;
  command: (
    work: (signal: AbortSignal) => Promise<ChargeView>,
  ) => Promise<void>;
}) {
  const charge = data.charge;
  const total =
    charge?.due_cents ?? data.items.reduce((sum, i) => sum + i.total_cents, 0);
  const [direction, setDirection] = useState(
    charge?.can_discount ? 'discount' : 'surcharge',
  );
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [rows, setRows] = useState(() => [
    { due_date: today(), amount: (total / 100).toFixed(2) },
  ]);
  const [invalid, setInvalid] = useState('');
  const attempt = useRef<{ signature: string; key: string } | null>(null);

  function edit() {
    attempt.current = null;
    setInvalid('');
  }

  function key(payload: unknown) {
    const signature = JSON.stringify(payload);
    if (attempt.current?.signature !== signature) {
      attempt.current = { signature, key: crypto.randomUUID() };
    }
    return attempt.current!.key;
  }

  const delta =
    (chargeAmountToCents(amount) ?? 0) * (direction === 'discount' ? -1 : 1);

  function plan(): InstallmentInput[] | null {
    const values = rows.map(r => ({
      due_date: r.due_date,
      amount_cents: chargeAmountToCents(r.amount) ?? -1,
    }));
    const target = total + (charge ? delta : 0);
    return validInstallments(values) &&
      values.reduce((sum, r) => sum + r.amount_cents, 0) === target &&
      (target === 0 || values.every(r => r.amount_cents > 0))
      ? values
      : null;
  }

  function submit() {
    const installments = plan();
    if (!installments || (charge && (!delta || reason.trim().length < 5))) {
      setInvalid(
        'Confira parcelas: soma exata, datas crescentes e motivo de 5 a 500 caracteres.',
      );
      return;
    }
    if (charge) {
      const mutation: ChargeMutation = {
        kind: 'adjust',
        delta_cents: delta,
        reason: reason.trim(),
        installments,
      };
      const token = key({
        charge_id: charge.id,
        version: charge.version,
        mutation,
      });
      void command(signal =>
        chargesApi.mutate(
          office,
          charge.id,
          charge.version,
          mutation,
          token,
          signal,
        ),
      );
    } else {
      const token = key({ request_id: data.request_id, installments });
      void command(signal =>
        chargesApi.create(office, data.request_id, installments, token, signal),
      );
    }
  }

  const form = (
    <form
      className={charge ? undefined : 'cash-panel-card charges-section-card'}
      onSubmit={e => {
        e.preventDefault();
        submit();
      }}
      noValidate
    >
      <fieldset disabled={busy}>
        {charge && (
          <>
            <label className="team-field">
              Direção do ajuste
              <select
                value={direction}
                onChange={e => {
                  edit();
                  setDirection(e.target.value);
                }}
              >
                {charge.can_discount && (
                  <option value="discount">Desconto</option>
                )}
                {charge.can_surcharge && (
                  <option value="surcharge">Acréscimo</option>
                )}
              </select>
            </label>
            <label className="team-field">
              Valor do ajuste
              <input
                inputMode="decimal"
                value={amount}
                onChange={e => {
                  edit();
                  setAmount(e.target.value);
                }}
              />
            </label>
            <label className="team-field">
              Motivo do ajuste
              <input
                maxLength={500}
                value={reason}
                onChange={e => {
                  edit();
                  setReason(e.target.value);
                }}
              />
            </label>
            <p className="customer-note">
              Novo total: <strong>{money(total + delta)}</strong>
            </p>
          </>
        )}
        <label className="team-field">
          Quantidade de parcelas
          <select
            value={rows.length}
            onChange={e => {
              edit();
              const count = Number(e.target.value);
              const target = total + (charge ? delta : 0);
              setRows(
                Array.from({ length: count }, (_, i) => {
                  const date = new Date();
                  date.setDate(date.getDate() + i * 30);
                  return {
                    due_date: date.toLocaleDateString('en-CA'),
                    amount: (
                      (Math.floor(target / count) +
                        (i < target % count ? 1 : 0)) /
                      100
                    ).toFixed(2),
                  };
                }),
              );
            }}
          >
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i + 1}>{i + 1}</option>
            ))}
          </select>
        </label>
        {rows.map((r, i) => (
          <div className="charges-plan" key={i}>
            <label className="team-field">
              Vencimento da parcela {i + 1}
              <input
                type="date"
                value={r.due_date}
                onChange={e => {
                  edit();
                  setRows(v =>
                    v.map((row, j) =>
                      j === i ? { ...row, due_date: e.target.value } : row,
                    ),
                  );
                }}
              />
            </label>
            <label className="team-field">
              Valor da parcela {i + 1}
              <input
                inputMode="decimal"
                value={r.amount}
                onChange={e => {
                  edit();
                  setRows(v =>
                    v.map((row, j) =>
                      j === i ? { ...row, amount: e.target.value } : row,
                    ),
                  );
                }}
              />
            </label>
          </div>
        ))}
        {invalid && (
          <p role="alert" className="form-feedback error">
            {invalid}
          </p>
        )}
        <div className="account-actions">
          <button className="cash-btn-primary" disabled={busy}>
            {charge ? 'Registrar ajuste' : 'Registrar cobrança'}
          </button>
        </div>
      </fieldset>
    </form>
  );

  return (
    <>
      {!charge && data.can_create && form}
      {charge?.can_adjust && (charge.can_discount || charge.can_surcharge) && (
        <details className="service-section cash-panel-card charges-section-card">
          <summary>Ajustar obrigação</summary>
          {form}
        </details>
      )}
      {charge?.can_cancel && (
        <details className="service-section cash-panel-card charges-section-card">
          <summary>Cancelar cobrança</summary>
          <form
            onSubmit={e => {
              e.preventDefault();
              if (!confirmed || cancelReason.trim().length < 5) {
                setInvalid('Informe o motivo e confirme o cancelamento.');
                return;
              }
              const mutation: ChargeMutation = {
                kind: 'cancel',
                reason: cancelReason.trim(),
              };
              const token = key({
                charge_id: charge.id,
                version: charge.version,
                mutation,
              });
              void command(signal =>
                chargesApi.mutate(
                  office,
                  charge.id,
                  charge.version,
                  mutation,
                  token,
                  signal,
                ),
              );
            }}
          >
            <fieldset disabled={busy}>
              <label className="team-field">
                Motivo do cancelamento
                <input
                  maxLength={500}
                  value={cancelReason}
                  onChange={e => {
                    edit();
                    setCancelReason(e.target.value);
                  }}
                />
              </label>
              <label className="charges-confirm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={e => {
                    edit();
                    setConfirmed(e.target.checked);
                  }}
                />
                Confirmo cancelar a obrigação, preservando itens e histórico.
                Não é reembolso.
              </label>
              {invalid && (
                <p role="alert" className="form-feedback error">
                  {invalid}
                </p>
              )}
              <div className="account-actions">
                <button
                  className="cash-btn-outline"
                  disabled={busy || !confirmed}
                >
                  Confirmar cancelamento
                </button>
              </div>
            </fieldset>
          </form>
        </details>
      )}
    </>
  );
}

function CourtesyForm({
  office,
  requestId,
  chargeId,
  waiveCents,
  busy,
  command,
}: {
  office: string;
  requestId: string;
  chargeId: string | null;
  waiveCents: number;
  busy: boolean;
  command: (
    work: (signal: AbortSignal) => Promise<ChargeView>,
  ) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const courtesyKey = useRef<string | null>(null);

  return (
    <details className="service-section cash-panel-card charges-section-card">
      <summary>
        Cortesia autorizada (isentar cobrança sem receita fictícia)
      </summary>
      <p className="document-hint">
        Autoriza isenção integral ({money(waiveCents)}) vinculada ao
        atendimento, com registro auditável e sem gerar lançamento fictício de
        entrada no caixa.
      </p>
      <form
        onSubmit={e => {
          e.preventDefault();
          if (reason.trim().length < 5) {
            setErr('Informe o motivo da cortesia (mínimo 5 caracteres).');
            return;
          }
          setErr('');
          courtesyKey.current ??= crypto.randomUUID();
          const key = courtesyKey.current;
          void command(async signal => {
            await smartDocumentsApi.authorizeCourtesy(
              office,
              {
                request_id: requestId,
                charge_id: chargeId,
                reason: reason.trim(),
                idempotency_key: key,
              },
              signal,
            );
            courtesyKey.current = null;
            return chargesApi.view(office, requestId, 1, signal);
          });
        }}
      >
        <fieldset disabled={busy}>
          <label className="team-field">
            Motivo e autorização da cortesia
            <input
              maxLength={500}
              value={reason}
              placeholder="Ex.: Correção editorial ou cortesia autorizada pela gerência"
              onChange={e => {
                courtesyKey.current = null;
                setReason(e.target.value);
              }}
            />
          </label>
          {err && (
            <p role="alert" className="form-feedback error">
              {err}
            </p>
          )}
          <div className="account-actions">
            <button className="cash-btn-outline" disabled={busy}>
              Autorizar cortesia integral
            </button>
          </div>
        </fieldset>
      </form>
    </details>
  );
}
