import { useCallback, useEffect, useRef, useState, type UIEvent } from 'react';
import { CheckCircle2, DoorOpen, RefreshCw, XCircle } from 'lucide-react';
import {
  financialApprovalStatusLabels,
  type FinancialApprovalItem,
  type FinancialApprovalKind,
} from '../../../shared/financialApprovals';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from '../cash/cashListModel';
import { cashMoney } from '../cash/CashSessions';
import { financialApprovalsApi, FinancialApprovalsError } from './api';
import '../settings/paymentProviders.css';

type Props = {
  office: string;
  activeSessionIds: ReadonlySet<string>;
  highlightApprovalId?: string;
  onChanged?: () => void;
  onOpenCash?: () => void;
};

type ApprovalsState = {
  items: FinancialApprovalItem[];
  total: number;
  backendReady: boolean;
  loadedPage: number;
  lastBatchSize: number;
};

export function ApprovalsPanel({
  office,
  activeSessionIds,
  highlightApprovalId,
  onChanged,
  onOpenCash,
}: Props) {
  const [scope, setScope] = useState<
    'all' | 'assigned_to_me' | 'requested_by_me'
  >('all');
  const [kind, setKind] = useState<FinancialApprovalKind | 'all'>('all');
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ApprovalsState>({
    items: [],
    total: 0,
    backendReady: true,
    loadedPage: 1,
    lastBatchSize: 0,
  });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const alive = useRef(true);
  const readAbort = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const readSeq = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      readAbort.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    readAbort.current = controller;
    loadingMoreRef.current = false;
    const seq = ++readSeq.current;
    setError('');

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        financialApprovalsApi.list(office, scope, kind, targetPage, signal),
      getItems: res => res.items,
      getTotal: res => res.total,
      getKey: item => item.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: controller.signal,
      isFatalError: cause => {
        const status =
          cause instanceof FinancialApprovalsError ? cause.status : 503;
        return status === 401 || status === 403;
      },
      onProgress: progress => {
        if (
          !controller.signal.aborted &&
          alive.current &&
          seq === readSeq.current
        ) {
          setState({
            items: progress.items,
            total: progress.total,
            backendReady: progress.firstPage.backend_ready,
            loadedPage: progress.loadedPage,
            lastBatchSize: progress.lastBatchSize,
          });
        }
      },
    })
      .then(result => {
        if (
          !controller.signal.aborted &&
          alive.current &&
          seq === readSeq.current
        ) {
          setState({
            items: result.items,
            total: result.total,
            backendReady: result.firstPage.backend_ready,
            loadedPage: result.loadedPage,
            lastBatchSize: result.lastBatchSize,
          });
        }
      })
      .catch(cause => {
        if (
          !controller.signal.aborted &&
          alive.current &&
          seq === readSeq.current
        ) {
          const err =
            cause instanceof FinancialApprovalsError
              ? cause
              : new FinancialApprovalsError(503);
          setError(err.message);
        }
      });

    return () => controller.abort();
  }, [office, scope, kind, revision]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return;
    if (
      !shouldLoadMoreCashPages({
        loadedCount: state.items.length,
        total: state.total,
        lastBatchSize: state.lastBatchSize,
        pageSize: CASH_LIST_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreRef.current = true;
    const seq = readSeq.current;
    const nextPage = state.loadedPage + 1;
    const signal = readAbort.current?.signal;
    try {
      const next = await financialApprovalsApi.list(
        office,
        scope,
        kind,
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setState(prev => ({
        items: mergeItemsByKey(prev.items, next.items, item => item.id),
        total: next.total,
        backendReady: next.backend_ready,
        loadedPage: nextPage,
        lastBatchSize: next.items.length,
      }));
    } catch {
      // Preserve loaded approvals on transient error
    } finally {
      loadingMoreRef.current = false;
    }
  }, [state, office, scope, kind]);

  const handleListScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMore();
      }
    },
    [loadMore],
  );

  async function decide(
    item: FinancialApprovalItem,
    decision: 'approve' | 'reject',
  ) {
    if (busyId) return;
    setBusyId(item.id);
    setError('');
    setFeedback('');
    try {
      await financialApprovalsApi.decide(item.id, {
        office_id: office,
        decision,
        expected_charge_version: item.charge_version_snapshot,
        note: (notes[item.id] ?? '').trim() || null,
        idempotency_key: `dec-${crypto.randomUUID()}`,
      });
      setFeedback(
        decision === 'approve'
          ? item.kind === 'discount'
            ? `Desconto aprovado e aplicado na cobrança ${item.protocol}.`
            : `Autorização de pagamento manual aprovada para ${item.protocol}.`
          : `Solicitação de autorização rejeitada para ${item.protocol}.`,
      );
      window.dispatchEvent(new Event('jn:notices-changed'));
      setRevision(n => n + 1);
      onChanged?.();
    } catch (cause) {
      const err =
        cause instanceof FinancialApprovalsError
          ? cause
          : new FinancialApprovalsError(503);
      setError(err.message);
      if (err.status === 409) setRevision(n => n + 1);
    } finally {
      setBusyId(null);
    }
  }

  async function executeApproved(item: FinancialApprovalItem) {
    const sessionId = item.session_id;
    if (busyId || !sessionId || !activeSessionIds.has(sessionId)) return;
    setBusyId(item.id);
    setError('');
    setFeedback('');
    try {
      await financialApprovalsApi.executePayment(item.id, {
        office_id: office,
        session_id: sessionId,
        expected_charge_version: item.charge_version_snapshot,
        idempotency_key: `exec-${crypto.randomUUID()}`,
      });
      setFeedback(
        `Pagamento manual autorizado concluído para ${item.protocol}.`,
      );
      window.dispatchEvent(new Event('jn:notices-changed'));
      setRevision(n => n + 1);
      onChanged?.();
    } catch (cause) {
      const err =
        cause instanceof FinancialApprovalsError
          ? cause
          : new FinancialApprovalsError(503);
      setError(err.message);
      if (err.status === 409) setRevision(n => n + 1);
    } finally {
      setBusyId(null);
    }
  }

  const { items, total, backendReady } = state;

  return (
    <section
      className="jn-approvals-panel"
      aria-label="Autorizações financeiras"
    >
      <div className="cash-panel-card jn-approvals-head-card">
        <div className="team-section-heading">
          <div>
            <h2>Autorizações financeiras</h2>
            <p className="customer-note">
              Aprove ou rejeite solicitações de pagamento manual e descontos
              dentro do seu escritório. Alterações na cobrança invalidam
              automaticamente pedidos pendentes.
            </p>
          </div>
          <button
            type="button"
            className="cash-circle-btn"
            aria-label="Atualizar autorizações"
            title="Atualizar autorizações"
            onClick={() => setRevision(n => n + 1)}
          >
            <RefreshCw size={17} aria-hidden="true" />
          </button>
        </div>

        <div className="jn-approvals-filters">
          <label className="team-field">
            Visão
            <select
              value={scope}
              onChange={e => setScope(e.target.value as typeof scope)}
            >
              <option value="all">Todas do meu escopo</option>
              <option value="assigned_to_me">
                Aguardando minha aprovação
              </option>
              <option value="requested_by_me">Solicitadas por mim</option>
            </select>
          </label>
          <label className="team-field">
            Tipo
            <select
              value={kind}
              onChange={e => setKind(e.target.value as typeof kind)}
            >
              <option value="all">Todos os tipos</option>
              <option value="manual_payment">Pagamento manual</option>
              <option value="discount">Desconto</option>
            </select>
          </label>
        </div>
      </div>

      {!backendReady && (
        <p role="note" className="customer-note">
          As filas persistidas de autorização financeira aguardam ativação das
          funções de banco de dados.
        </p>
      )}
      {feedback && (
        <p role="status" className="form-feedback">
          {feedback}
        </p>
      )}
      {error && (
        <p role="alert" className="form-feedback error">
          {error}
        </p>
      )}

      <div className="cash-panel-card jn-approvals-list-card">
        <div className="team-section-heading">
          <h3>Solicitações</h3>
          <span className="cash-sessions-count">
            {formatCashCount(total, 'autorização', 'autorizações')}
          </span>
        </div>

        {!items.length ? (
          <p className="team-empty">
            Nenhuma solicitação de autorização financeira encontrada neste
            filtro.
          </p>
        ) : (
          <ul
            className="finance-ledger"
            aria-label="Lista de autorizações financeiras"
            onScroll={handleListScroll}
          >
            {items.map(item => {
              const highlighted = highlightApprovalId === item.id;
              const isBusy = busyId === item.id;
              const hasLinkedCash = Boolean(
                item.session_id && activeSessionIds.has(item.session_id),
              );
              return (
                <li
                  key={item.id}
                  className={
                    highlighted ? 'jn-approval-highlighted' : undefined
                  }
                >
                  <div className="cash-session-heading">
                    <strong>
                      {item.kind === 'discount'
                        ? 'Desconto'
                        : 'Pagamento manual'}{' '}
                      · {item.protocol}
                    </strong>
                    <span
                      className={`jn-payment-state jn-approval-${item.status}`}
                    >
                      {financialApprovalStatusLabels[item.status]}
                    </span>
                  </div>
                  <p className="customer-note">
                    Cliente: {item.customer_name} · {item.service_summary}
                  </p>
                  <p className="customer-note">
                    Solicitante: {item.requester_name} · Aprovador:{' '}
                    {item.approver_name} · Criado em{' '}
                    {new Date(item.created_at).toLocaleString('pt-BR')} ·
                    Validade: {new Date(item.expires_at).toLocaleString('pt-BR')}
                  </p>

                  <dl className="jn-breakdown-grid">
                    <div>
                      <dt>Valor original</dt>
                      <dd>{cashMoney(item.original_cents)}</dd>
                    </div>
                    {item.kind === 'discount' ? (
                      <>
                        <div>
                          <dt>Desconto solicitado</dt>
                          <dd>
                            {cashMoney(item.discount_cents ?? 0)}
                            {item.discount_percent !== null
                              ? ` (${item.discount_percent}%)`
                              : ''}
                          </dd>
                        </div>
                        <div>
                          <dt>Valor final</dt>
                          <dd>
                            <strong>{cashMoney(item.final_cents)}</strong>
                          </dd>
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          <dt>Valor a registrar</dt>
                          <dd>
                            <strong>
                              {cashMoney(item.requested_amount_cents)}
                            </strong>
                          </dd>
                        </div>
                        {item.card_details && (
                          <>
                            <div>
                              <dt>Taxa do cartão</dt>
                              <dd>{cashMoney(item.card_details.fee_cents)}</dd>
                            </div>
                            <div>
                              <dt>Liquidação do cartão</dt>
                              <dd>
                                {item.card_details.settled_on
                                  ? `Liquidado em ${item.card_details.settled_on.split('-').reverse().join('/')}`
                                  : 'Pendente de liquidação'}
                              </dd>
                            </div>
                          </>
                        )}
                        <div>
                          <dt>Forma de pagamento</dt>
                          <dd>{item.payment_method_name ?? 'Não informada'}</dd>
                        </div>
                        {item.operation_date && (
                          <div>
                            <dt>Data da operação</dt>
                            <dd>
                              {item.operation_date
                                .split('-')
                                .reverse()
                                .join('/')}
                            </dd>
                          </div>
                        )}
                        {(item.destination_account_name || item.unit_name) && (
                          <div>
                            <dt>Conta / unidade de destino</dt>
                            <dd>
                              {[
                                item.destination_account_name,
                                item.unit_name,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </dd>
                          </div>
                        )}
                        {item.external_reference && (
                          <div>
                            <dt>Referência externa</dt>
                            <dd>{item.external_reference}</dd>
                          </div>
                        )}
                      </>
                    )}
                  </dl>

                  <p className="customer-note">
                    <strong>Justificativa:</strong> {item.justification}
                  </p>
                  {item.invalidation_reason && (
                    <p role="note" className="form-feedback error">
                      {item.invalidation_reason}
                    </p>
                  )}
                  {item.decision_note && (
                    <p className="customer-note">
                      <strong>Observação da decisão:</strong>{' '}
                      {item.decision_note}
                    </p>
                  )}

                  {item.can_decide && item.status === 'pending' && (
                    <div className="jn-approval-decision">
                      <label className="team-field">
                        Observação do aprovador (opcional)
                        <input
                          maxLength={300}
                          value={notes[item.id] ?? ''}
                          disabled={isBusy}
                          onChange={e =>
                            setNotes(old => ({
                              ...old,
                              [item.id]: e.target.value,
                            }))
                          }
                        />
                      </label>
                      <div className="account-actions">
                        <button
                          type="button"
                          className="cash-btn-primary is-compact"
                          disabled={isBusy}
                          onClick={() => void decide(item, 'approve')}
                        >
                          <CheckCircle2 size={16} aria-hidden="true" />
                          <span>Aprovar</span>
                        </button>
                        <button
                          type="button"
                          className="cash-btn-outline is-compact"
                          disabled={isBusy}
                          onClick={() => void decide(item, 'reject')}
                        >
                          <XCircle size={16} aria-hidden="true" />
                          <span>Rejeitar</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {item.can_execute &&
                    item.kind === 'manual_payment' &&
                    item.status === 'approved' && (
                      <div className="account-actions">
                        <button
                          type="button"
                          className="cash-btn-primary is-compact"
                          disabled={isBusy || !hasLinkedCash}
                          onClick={() => void executeApproved(item)}
                        >
                          Executar pagamento autorizado no caixa aberto
                        </button>
                        {!hasLinkedCash && (
                          <>
                            {onOpenCash && (
                              <button
                                type="button"
                                className="cash-btn-outline is-compact"
                                disabled={isBusy}
                                onClick={onOpenCash}
                              >
                                <DoorOpen size={16} aria-hidden="true" />
                                <span>Abrir meu caixa</span>
                              </button>
                            )}
                            <span className="customer-note">
                              O caixa vinculado precisa estar aberto. Se ele já
                              foi encerrado, solicite uma autorização no novo
                              caixa.
                            </span>
                          </>
                        )}
                      </div>
                    )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
