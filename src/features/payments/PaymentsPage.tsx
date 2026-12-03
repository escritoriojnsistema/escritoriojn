import { useEffect, useRef, useState, type UIEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { Bell, RefreshCw } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import { paths } from '../../app/routes';
import { CrossLink } from '../operation/CrossLink';
import { OperationalAccess } from '../operation/OperationalAccess';
import { OperationHeading } from '../operation/OperationLayout';
import { cashApi, cashError, CashError } from '../cash/api';
import { cashMoney } from '../cash/CashSessions';
import { ClientCheckoutPanel } from './ClientCheckoutPanel';
import {
  CLIENT_FINANCE_BATCH_SIZE,
  collectClientFinancePages,
  formatChargesTotal,
  formatHistoryTotal,
  mergeById,
  type AccumulatedClientFinance,
} from './paymentsListModel';
import '../team/team.css';
import '../customers/customers.css';
import '../cash/cash.css';
import './payments.css';

export default function PaymentsPage() {
  return (
    <OperationalAccess client viewportLock>
      {contexts => <ClientPayments contexts={contexts} />}
    </OperationalAccess>
  );
}

function ClientPayments({ contexts }: { contexts: AccessContext[] }) {
  const location = useLocation();
  const state = location.state as {
    office_id?: string;
    request_id?: string;
  } | null;
  const [office, setOffice] = useState(
    () =>
      contexts.find(c => c.office_id === state?.office_id)?.office_id ??
      contexts[0].office_id,
  );

  useEffect(() => {
    if (contexts.some(c => c.office_id === state?.office_id)) {
      setOffice(state!.office_id!);
    }
  }, [location.key, state?.office_id]);

  const context = contexts.find(c => c.office_id === office) ?? contexts[0];

  return (
    <div className="payments-main is-viewport-screen">
      <div className="payments-header-row">
        <OperationHeading
          context={context}
          showRole={false}
          title="Meus pagamentos"
          description="Cobranças, pagamentos confirmados e histórico de devoluções."
        />
        <div className="payments-header-controls">
          {contexts.length > 1 && (
            <label className="payments-office-select">
              <span>Escritório</span>
              <select
                value={context.office_id}
                onChange={e => setOffice(e.target.value)}
              >
                {contexts.map(c => (
                  <option key={c.office_id} value={c.office_id}>
                    {c.office_name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <CrossLink
            className="payments-notices-link"
            to={paths.clientNotifications}
            portal="client"
            origin={{
              office_id: context.office_id,
              label: 'Voltar aos pagamentos',
            }}
            state={{ office_id: context.office_id }}
          >
            <Bell size={16} aria-hidden="true" />
            <span>Consultar notificações financeiras</span>
          </CrossLink>
        </div>
      </div>

      <PaymentHistory
        key={`${context.office_id}:${location.key}`}
        office={context.office_id}
        initialRequest={
          state?.office_id === context.office_id
            ? state?.request_id
            : undefined
        }
      />
    </div>
  );
}

const statusNames = {
  open: 'Em aberto',
  paid: 'Pago',
  cancelled: 'Cancelada',
  zero: 'Sem valor devido',
} as const;

const historyNames = {
  expense_paid: 'Despesa paga',
  transfer_out: 'Transferência · saída',
  transfer_in: 'Transferência · entrada',
  received: 'Pagamento confirmado',
  refunded: 'Reembolso registrado',
  reversed: 'Devolução com estorno (legado)',
  allocation_reversed: 'Alocação estornada',
  refund_paid: 'Devolução efetiva',
  reconciled: 'Conciliação',
  closed: 'Fechamento',
} as const;

function PaymentHistory({
  office,
  initialRequest,
}: {
  office: string;
  initialRequest?: string;
}) {
  const [focused, setFocused] = useState<string | null>(
    initialRequest ?? null,
  );
  const [activeChargeId, setActiveChargeId] = useState<string | null>(null);
  const [data, setData] = useState<AccumulatedClientFinance>();
  const [error, setError] = useState<CashError>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [loadingMoreCharges, setLoadingMoreCharges] = useState(false);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [filter, setFilter] = useState('all');

  const generation = useRef(0);
  const moreChargesCtrl = useRef<AbortController | null>(null);
  const moreHistoryCtrl = useRef<AbortController | null>(null);
  const blocked = error?.status === 401 || error?.status === 403;

  useEffect(
    () => () => {
      moreChargesCtrl.current?.abort();
      moreHistoryCtrl.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (blocked) return;
    moreChargesCtrl.current?.abort();
    moreHistoryCtrl.current?.abort();
    moreChargesCtrl.current = null;
    moreHistoryCtrl.current = null;
    setLoadingMoreCharges(false);
    setLoadingMoreHistory(false);

    const controller = new AbortController();
    const current = ++generation.current;
    setPending(true);

    void collectClientFinancePages(
      (chargePage, historyPage, sig) =>
        cashApi.clientFinance(office, chargePage, historyPage, sig, focused),
      controller.signal,
      {
        batchSize: CLIENT_FINANCE_BATCH_SIZE,
        isFatalError: cause => {
          const e = cashError(cause);
          return e.status === 401 || e.status === 403 || e.status === 404;
        },
      },
    )
      .then(v => {
        if (!controller.signal.aborted && current === generation.current) {
          setData(v);
          setError(undefined);
          if (focused && v.items.length === 1) {
            setActiveChargeId(v.items[0].id);
          }
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && current === generation.current) {
          const e = cashError(cause);
          setError(e);
          if ([401, 403, 404].includes(e.status)) setData(undefined);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && current === generation.current) {
          setPending(false);
        }
      });

    return () => controller.abort();
  }, [office, revision, blocked, focused]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setRevision(n => n + 1);
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('jn:inbox-update', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('jn:inbox-update', refresh);
    };
  }, []);

  async function loadMoreCharges() {
    if (!data || !data.has_more_charges || pending || loadingMoreCharges || blocked) {
      return;
    }
    const nextPage = data.loaded_charge_page + 1;
    const currentGen = generation.current;
    const controller = new AbortController();
    moreChargesCtrl.current = controller;
    setLoadingMoreCharges(true);
    try {
      const next = await cashApi.clientFinance(
        office,
        nextPage,
        1,
        controller.signal,
        focused,
      );
      if (controller.signal.aborted || currentGen !== generation.current) return;
      setData(old => {
        if (!old) return old;
        const merged = mergeById(old.items, next.items);
        return {
          ...old,
          items: merged,
          total: next.total,
          summary: next.summary,
          loaded_charge_page: nextPage,
          has_more_charges:
            merged.length < next.total &&
            next.items.length >= CLIENT_FINANCE_BATCH_SIZE &&
            merged.length > old.items.length,
        };
      });
    } catch (cause) {
      if (controller.signal.aborted || currentGen !== generation.current) return;
      const e = cashError(cause);
      if ([401, 403, 404].includes(e.status)) {
        setError(e);
        setData(undefined);
      }
    } finally {
      if (!controller.signal.aborted) setLoadingMoreCharges(false);
      if (moreChargesCtrl.current === controller) moreChargesCtrl.current = null;
    }
  }

  async function loadMoreHistory() {
    if (!data || !data.has_more_history || pending || loadingMoreHistory || blocked) {
      return;
    }
    const nextPage = data.loaded_history_page + 1;
    const currentGen = generation.current;
    const controller = new AbortController();
    moreHistoryCtrl.current = controller;
    setLoadingMoreHistory(true);
    try {
      const next = await cashApi.clientFinance(
        office,
        1,
        nextPage,
        controller.signal,
        focused,
      );
      if (controller.signal.aborted || currentGen !== generation.current) return;
      setData(old => {
        if (!old) return old;
        const merged = mergeById(old.history, next.history);
        return {
          ...old,
          history: merged,
          history_total: next.history_total,
          summary: next.summary,
          loaded_history_page: nextPage,
          has_more_history:
            merged.length < next.history_total &&
            next.history.length >= CLIENT_FINANCE_BATCH_SIZE &&
            merged.length > old.history.length,
        };
      });
    } catch (cause) {
      if (controller.signal.aborted || currentGen !== generation.current) return;
      const e = cashError(cause);
      if ([401, 403, 404].includes(e.status)) {
        setError(e);
        setData(undefined);
      }
    } finally {
      if (!controller.signal.aborted) setLoadingMoreHistory(false);
      if (moreHistoryCtrl.current === controller) moreHistoryCtrl.current = null;
    }
  }

  function handleChargesScroll(event: UIEvent<HTMLDivElement>) {
    if (!data?.has_more_charges || loadingMoreCharges || pending || blocked) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) {
      void loadMoreCharges();
    }
  }

  function handleHistoryScroll(event: UIEvent<HTMLDivElement>) {
    if (!data?.has_more_history || loadingMoreHistory || pending || blocked) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) {
      void loadMoreHistory();
    }
  }

  function handleWorkspaceScroll(event: UIEvent<HTMLDivElement>) {
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight >= 140) return;
    if (data?.has_more_charges && !loadingMoreCharges && !pending && !blocked) {
      void loadMoreCharges();
    }
    if (data?.has_more_history && !loadingMoreHistory && !pending && !blocked) {
      void loadMoreHistory();
    }
  }

  const visibleHistory = data
    ? data.history.filter(e => filter === 'all' || e.kind === filter)
    : [];

  return (
    <div className="payments-shell">
      {error && (
        <p role="alert" className="form-feedback error payments-feedback">
          {error.message}
        </p>
      )}

      {!blocked && (
        <>
          <div className="payments-toolbar">
            <div className="payments-toolbar-title">
              <h2>
                {focused
                  ? 'Financeiro do atendimento selecionado'
                  : 'Resumo financeiro'}
              </h2>
              {focused && (
                <button
                  type="button"
                  className="payments-clear-focus-btn"
                  onClick={() => {
                    setFocused(null);
                    setActiveChargeId(null);
                  }}
                >
                  Ver todas as minhas cobranças
                </button>
              )}
            </div>
            <button
              type="button"
              className="payments-refresh-btn"
              aria-label="Atualizar pagamentos"
              disabled={pending}
              onClick={() => setRevision(n => n + 1)}
            >
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          </div>

          {data && (
            <div
              className="payments-workspace"
              onScroll={handleWorkspaceScroll}
            >
              <div className="payments-summary-block">
                <dl className="cash-totals payments-summary-strip">
                  <div>
                    <dt>Valor das cobranças</dt>
                    <dd>{cashMoney(data.summary.due_cents)}</dd>
                  </div>
                  <div>
                    <dt>Aplicado após estornos</dt>
                    <dd>{cashMoney(data.summary.paid_cents)}</dd>
                  </div>
                  <div>
                    <dt>Total devido</dt>
                    <dd>{cashMoney(data.summary.balance_cents)}</dd>
                  </div>
                </dl>
                <p className="payments-legal-note">
                  Valores registrados pelo escritório. O estorno lógico altera a
                  quitação; a devolução efetiva registra o valor devolvido.
                  Cancelar um atendimento ou uma cobrança não comprova reembolso
                  nem apaga o pagamento original. Parcelas mostram o plano
                  contratado; o saldo é calculado sobre a cobrança.
                </p>
              </div>

              <div className="payments-columns">
                <section
                  className="payments-column"
                  aria-labelledby="payments-charges-heading"
                >
                  <div className="payments-column-head">
                    <h2 id="payments-charges-heading">Minhas cobranças</h2>
                  </div>

                  <div
                    className="payments-column-scroll"
                    onScroll={handleChargesScroll}
                  >
                    {!data.items.length ? (
                      <div className="payments-empty-card">
                        <p className="team-empty">
                          Nenhuma cobrança vinculada à sua conta.
                        </p>
                      </div>
                    ) : (
                      <ul className="payments-list" aria-label="Minhas cobranças">
                        {data.items.map(c => (
                          <li key={c.id} className="payments-card">
                            <div className="payments-card-head">
                              <strong>{c.protocol}</strong>
                              <span
                                className={`payments-status-badge is-${c.status}`}
                              >
                                {statusNames[c.status]}
                              </span>
                            </div>

                            {c.services.length > 0 && (
                              <p className="payments-card-services">
                                {c.services.join(' · ')}
                              </p>
                            )}

                            <dl className="cash-totals payments-card-metrics">
                              <div>
                                <dt>Valor</dt>
                                <dd>{cashMoney(c.due_cents)}</dd>
                              </div>
                              <div>
                                <dt>Aplicado</dt>
                                <dd>{cashMoney(c.paid_cents)}</dd>
                              </div>
                              <div>
                                <dt>A pagar</dt>
                                <dd>{cashMoney(c.balance_cents)}</dd>
                              </div>
                            </dl>

                            {c.pending_refund_cents !== undefined && (
                              <p className="payments-card-note">
                                Devolução pendente:{' '}
                                {cashMoney(c.pending_refund_cents)}. Esse valor
                                não é crédito para novos serviços.
                              </p>
                            )}

                            {c.financial_condition && (
                              <p className="payments-card-note">
                                {c.financial_condition.blocked
                                  ? 'A condição financeira impede novas entregas deste atendimento.'
                                  : 'Sem impedimento financeiro por quitação neste atendimento.'}{' '}
                                Aprovações, assinatura e validação documental
                                permanecem independentes; isto não libera
                                entrega.
                              </p>
                            )}

                            <div className="payments-card-actions">
                              <button
                                type="button"
                                className={
                                  c.status === 'open' && c.balance_cents > 0
                                    ? 'payments-btn-primary'
                                    : 'payments-btn-secondary'
                                }
                                aria-expanded={activeChargeId === c.id}
                                onClick={() =>
                                  setActiveChargeId(old =>
                                    old === c.id ? null : c.id,
                                  )
                                }
                              >
                                {activeChargeId === c.id
                                  ? 'Ocultar detalhamento e pagamento'
                                  : c.status === 'open' && c.balance_cents > 0
                                    ? 'Pagar ou ver detalhamento'
                                    : 'Ver detalhamento e comprovante'}
                              </button>
                            </div>

                            {activeChargeId === c.id && (
                              <ClientCheckoutPanel
                                office={office}
                                chargeId={c.id}
                                protocol={c.protocol}
                                dueCents={c.due_cents}
                                paidCents={c.paid_cents}
                                balanceCents={c.balance_cents}
                                chargeStatus={c.status}
                                services={c.services}
                                onRefreshFinance={() =>
                                  setRevision(n => n + 1)
                                }
                              />
                            )}

                            <details className="payments-installments-details">
                              <summary>Parcelas e vínculo</summary>
                              {c.installments.length ? (
                                <ul>
                                  {c.installments.map(i => (
                                    <li key={i.number}>
                                      Parcela {i.number} ·{' '}
                                      {new Date(
                                        `${i.due_date}T12:00:00`,
                                      ).toLocaleDateString('pt-BR')}{' '}
                                      · {cashMoney(i.amount_cents)}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className="payments-card-note">
                                  Plano encerrado por cancelamento da cobrança.
                                </p>
                              )}
                              <p className="payments-card-note">
                                Atendimento {c.protocol}. Para consultar ou
                                esclarecer um valor, fale com o escritório e
                                informe este protocolo.
                              </p>
                            </details>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="payments-column-footer">
                    <span className="payments-total">
                      {formatChargesTotal(data.total)}
                    </span>
                  </div>
                </section>

                <section
                  className="payments-column"
                  aria-labelledby="payments-history-heading"
                >
                  <div className="payments-column-head payments-history-head">
                    <h2 id="payments-history-heading">
                      Pagamentos e devoluções
                    </h2>
                    <label className="payments-filter-select">
                      <span>Tipo de operação</span>
                      <select
                        value={filter}
                        onChange={e => setFilter(e.target.value)}
                      >
                        <option value="all">Todas</option>
                        <option value="received">Pagamentos</option>
                        <option value="refunded">Reembolsos</option>
                        <option value="reversed">
                          Devoluções com estorno (legado)
                        </option>
                        <option value="allocation_reversed">
                          Estornos de alocação
                        </option>
                        <option value="refund_paid">
                          Devoluções efetivas
                        </option>
                      </select>
                    </label>
                  </div>

                  <div
                    className="payments-column-scroll"
                    onScroll={handleHistoryScroll}
                  >
                    {!data.history.length ? (
                      <div className="payments-empty-card">
                        <p className="team-empty">
                          Nenhum pagamento ou devolução registrado.
                        </p>
                      </div>
                    ) : !visibleHistory.length ? (
                      <div className="payments-empty-card">
                        <p className="team-empty">
                          Nenhuma operação deste tipo.
                        </p>
                      </div>
                    ) : (
                      <ul
                        className="payments-list"
                        aria-label="Pagamentos e devoluções"
                      >
                        {visibleHistory.map(e => (
                          <li key={e.id} className="payments-card is-compact">
                            <div className="payments-card-head">
                              <strong>{historyNames[e.kind]}</strong>
                              <span className="payments-amount-pill">
                                {cashMoney(e.amount_cents)}
                              </span>
                            </div>
                            <p className="payments-card-meta">
                              {e.protocol} · {e.payment_method_name} ·{' '}
                              {new Date(e.created_at).toLocaleString('pt-BR')}
                            </p>
                            {e.kind === 'allocation_reversed' && (
                              <p className="payments-card-note">
                                Estorno da quitação, sem registro de dinheiro
                                devolvido.
                              </p>
                            )}
                            {e.kind === 'refund_paid' && (
                              <p className="payments-card-note">
                                Valor devolvido sem novo estorno da quitação.
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="payments-column-footer">
                    <span className="payments-total">
                      {formatHistoryTotal(
                        filter === 'all'
                          ? data.history_total
                          : visibleHistory.length,
                      )}
                    </span>
                  </div>
                </section>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
