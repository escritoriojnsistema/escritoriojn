import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import type { CashConfiguration } from '../../../shared/cash';
import { cashAmountToCents } from '../../../shared/cash';
import type { FinanceOperation, FinanceStatement } from '../../../shared/finance';
import type {
  ManualPaymentChargeContext,
  ManualReceiptMethod,
} from '../../../shared/manualPaymentFlow';
import { paths } from '../../app/routes';
import { CrossLink } from '../operation/CrossLink';
import { useAuth } from '../auth/AuthProvider';
import { noticesChanged } from '../notifications/api';
import { cashApi, cashError, type CashError } from './api';
import { CashClosurePanel, type ClosureMode } from './CashClosurePanel';
import { CashCorrectionsPanel } from './CashCorrectionsPanel';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from './cashListModel';
import { CashPaymentsPanel } from './CashPaymentsPanel';
import { cashMoney } from './CashSessions';

const entryNames = {
  expense_paid: 'Despesa paga',
  transfer_out: 'Transferência · saída',
  transfer_in: 'Transferência · entrada',
  received: 'Pagamento recebido',
  refunded: 'Reembolso',
  reversed: 'Devolução com estorno (legado)',
  allocation_reversed: 'Alocação estornada',
  refund_paid: 'Devolução efetiva',
  reconciled: 'Conciliação',
  closed: 'Fechamento',
};

type Mode = 'reconcile' | 'close';

type Props = {
  closureIntent?: { mode: ClosureMode; nonce: number };
  onClosureTools: (
    value: { sessionId: string; canAdjust: boolean } | undefined,
  ) => void;
  office: string;
  sessionId: string;
  configuration?: CashConfiguration;
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  onChanged: () => void;
  paymentMethod?: ManualReceiptMethod;
  preselectedCharge?: ManualPaymentChargeContext;
  autoOpenRecord?: boolean;
  onAutoOpenConsumed?: () => void;
};

type StatementState = {
  statement: FinanceStatement;
  loadedPage: number;
  lastBatchSize: number;
};

export function CashStatement(props: Props) {
  const auth = useAuth();
  const context = auth.contexts.find(
    c => c.office_id === props.office && c.role_code !== 'client',
  );
  const scope = JSON.stringify([
    auth.sessionKey,
    props.office,
    props.sessionId,
    context?.user_id,
    context?.role_code,
    [...(context?.permissions ?? [])].sort(),
  ]);
  return <CashStatementView key={scope} {...props} />;
}

function CashStatementView({
  closureIntent,
  onClosureTools,
  office,
  sessionId,
  configuration,
  onBack,
  onBusy,
  onChanged,
  paymentMethod,
  preselectedCharge,
  autoOpenRecord,
  onAutoOpenConsumed,
}: Props) {
  const auth = useAuth();
  const context = auth.contexts.find(
    c => c.office_id === office && c.role_code !== 'client',
  );
  const viewId = sessionId;

  const [state, setState] = useState<StatementState>();
  const [error, setError] = useState<CashError>();
  const [revision, setRevision] = useState(0);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [closureMode, setClosureMode] = useState<ClosureMode>();
  const [mode, setMode] = useState<Mode>();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [paymentEditing, setPaymentEditing] = useState(false);
  const [correctionEditing, setCorrectionEditing] = useState(false);

  const attempt = useRef<
    { signature: string; operation: FinanceOperation } | undefined
  >(undefined);
  const mutation = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const readAbort = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const readSeq = useRef(0);

  const data = state?.statement;
  const blocked = error?.status === 401 || error?.status === 403;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      mutation.current?.abort();
      readAbort.current?.abort();
      onBusy(false);
    };
  }, [onBusy]);

  useEffect(() => {
    if (blocked) return;
    const c = new AbortController();
    readAbort.current = c;
    loadingMoreRef.current = false;
    const seq = ++readSeq.current;
    setReading(true);

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        cashApi.statement(office, viewId, targetPage, signal),
      getItems: page => page.entries,
      getTotal: page => page.total,
      getKey: entry => entry.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: c.signal,
      isFatalError: cause => {
        const status = cashError(cause).status;
        return status === 401 || status === 403 || status === 404;
      },
      onProgress: progress => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setState({
            statement: {
              ...progress.firstPage,
              entries: progress.items,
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
          setState({
            statement: {
              ...result.firstPage,
              entries: result.items,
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
          const e = cashError(cause);
          setError(e);
          if ([401, 403, 404].includes(e.status)) setState(undefined);
        }
      })
      .finally(() => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setReading(false);
        }
      });

    return () => c.abort();
  }, [office, viewId, revision, blocked]);

  const loadMoreEntries = useCallback(async () => {
    if (!state || blocked || mutation.current || loadingMoreRef.current) return;
    if (
      !shouldLoadMoreCashPages({
        loadedCount: state.statement.entries.length,
        total: state.statement.total,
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
      const next = await cashApi.statement(
        office,
        viewId,
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setState(prev => {
        if (!prev) return prev;
        return {
          statement: {
            ...prev.statement,
            entries: mergeItemsByKey(
              prev.statement.entries,
              next.entries,
              item => item.id,
            ),
            total: next.total,
            page: 1,
          },
          loadedPage: nextPage,
          lastBatchSize: next.entries.length,
        };
      });
    } catch (cause) {
      if (!signal?.aborted && alive.current && seq === readSeq.current) {
        const issue = cashError(cause);
        if ([401, 403, 404].includes(issue.status)) {
          setError(issue);
          setState(undefined);
        }
      }
    } finally {
      loadingMoreRef.current = false;
    }
  }, [state, blocked, office, viewId]);

  const handleLedgerScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMoreEntries();
      }
    },
    [loadMoreEntries],
  );

  const paymentBusy = useCallback(
    (next: boolean) => {
      if (next) {
        readAbort.current?.abort();
        setReading(false);
      }
      setBusy(next);
      onBusy(next);
    },
    [onBusy],
  );

  const s = data?.session;
  const canOperate =
    s?.is_self &&
    s.status === 'open' &&
    s.can_operate &&
    context?.permissions.includes('cash.open');
  const canRefund =
    s?.is_self &&
    s.status === 'open' &&
    s.can_refund &&
    ['cash.open', 'charges.adjust', 'charges.read', 'requests.read'].every(
      permission => context?.permissions.includes(permission),
    );
  const editing = paymentEditing || correctionEditing || !!closureMode;

  useEffect(() => {
    if (data?.closures_enabled) {
      onClosureTools({
        sessionId,
        canAdjust:
          !!canOperate &&
          !!context &&
          ['owner', 'admin'].includes(context.role_code) &&
          context.permissions.includes('cash.closure.adjust'),
      });
    } else {
      onClosureTools(undefined);
    }
    return () => onClosureTools(undefined);
  }, [
    data?.closures_enabled,
    sessionId,
    canOperate,
    context?.role_code,
    context?.permissions,
    onClosureTools,
  ]);

  useEffect(() => {
    if (closureIntent && data?.closures_enabled && !busy) {
      cancel();
      setCorrectionEditing(false);
      setClosureMode(closureIntent.mode);
    }
  }, [closureIntent]);

  const adopt = (value: FinanceStatement) =>
    setState(previous => {
      const mergedStatement: FinanceStatement = previous?.statement
        .closures_enabled
        ? { ...value, closures_enabled: true, page: 1 }
        : { ...value, page: 1 };
      return {
        statement: mergedStatement,
        loadedPage: 1,
        lastBatchSize: value.entries.length,
      };
    });

  function cancel() {
    setMode(undefined);
    setAmount('');
    setReason('');
    setFeedback('');
    attempt.current = undefined;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || blocked || !s || !mode || !canOperate) return;
    const cents = cashAmountToCents(amount);
    const target = s;
    if (cents === null || !target || reason.trim().length < 5) {
      setFeedback(
        'Confira o valor, a seleção e o motivo (mínimo de cinco caracteres).',
      );
      return;
    }
    const details = {
      kind: mode,
      counted_cents: cents,
      reason: reason.trim(),
    };
    const signature = JSON.stringify([target.id, details]);
    if (attempt.current?.signature !== signature) {
      attempt.current = {
        signature,
        operation: {
          ...details,
          session_id: target.id,
          expected_version: target.version,
          idempotency_key: crypto.randomUUID(),
        } as FinanceOperation,
      };
    }
    const c = new AbortController();
    mutation.current = c;
    readAbort.current?.abort();
    setReading(false);
    setBusy(true);
    onBusy(true);
    setError(undefined);
    setFeedback('');
    try {
      const v = await cashApi.operate(
        office,
        attempt.current.operation,
        c.signal,
      );
      if (!c.signal.aborted) {
        cancel();
        adopt(v);
        setFeedback('Operação registrada e saldos atualizados.');
        onChanged();
        noticesChanged();
      }
    } catch (cause) {
      if (!c.signal.aborted) {
        const issue = cashError(cause);
        setError(issue);
        if ([401, 403, 404].includes(issue.status)) {
          setState(undefined);
        } else if (issue.status === 409) {
          cancel();
          setRevision(n => n + 1);
          setFeedback(
            'O estado mudou. Confira o extrato atualizado e selecione novamente a operação.',
          );
        }
      }
    } finally {
      if (alive.current) {
        mutation.current = null;
        setBusy(false);
        onBusy(false);
      }
    }
  }

  return (
    <section
      className="cash-statement"
      aria-label="Extrato e operações do caixa"
    >
      <div className="cash-subbar cash-panel-card">
        <button
          data-operation-local-return
          type="button"
          className="cash-btn-outline is-compact"
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>Voltar aos caixas</span>
        </button>
        <button
          type="button"
          className="cash-circle-btn"
          aria-label="Atualizar extrato"
          title="Atualizar extrato"
          disabled={busy || reading || blocked}
          onClick={() => setRevision(n => n + 1)}
        >
          <RefreshCw size={17} aria-hidden="true" />
        </button>
      </div>

      {error && (
        <p className="form-feedback error" role="alert">
          {error.message}
        </p>
      )}
      {feedback && (
        <p className="form-feedback" role="status">
          {feedback}
        </p>
      )}

      {s && !blocked && (
        <>
          {editing ? (
            <details className="cash-editing-summary cash-panel-card">
              <summary>
                {s.unit_name} · Espécie {cashMoney(s.cash_cents)} ·{' '}
                {s.status === 'open' ? 'Caixa aberto' : 'Caixa fechado'}
              </summary>
              <dl className="cash-totals finance-totals">
                <div>
                  <dt>Fundo inicial</dt>
                  <dd>{cashMoney(s.opening_cents)}</dd>
                </div>
                <div>
                  <dt>Saldo em espécie</dt>
                  <dd>{cashMoney(s.cash_cents)}</dd>
                </div>
                <div>
                  <dt>Recebimentos brutos</dt>
                  <dd>{cashMoney(s.received_cents)}</dd>
                </div>
                <div>
                  <dt>Devoluções efetivas</dt>
                  <dd>{cashMoney(s.refunded_cents)}</dd>
                </div>
                <div>
                  <dt>Movimento digital líquido</dt>
                  <dd>{cashMoney(s.digital_cents)}</dd>
                </div>
                <div>
                  <dt>Recebido após devoluções</dt>
                  <dd>{cashMoney(s.received_cents - s.refunded_cents)}</dd>
                </div>
              </dl>
            </details>
          ) : (
            <div className="cash-statement-overview cash-panel-card">
              <div className="cash-statement-title-row">
                <div>
                  <h2>
                    {s.unit_name} ·{' '}
                    {s.status === 'open' ? 'Caixa aberto' : 'Caixa fechado'}
                  </h2>
                  <p className="customer-note">
                    {s.is_self ? 'Minha operação' : s.operator_name} · Abertura{' '}
                    {new Date(s.opened_at).toLocaleString('pt-BR')}
                    {s.closed_at &&
                      ` · Fechamento ${new Date(s.closed_at).toLocaleString('pt-BR')}`}
                  </p>
                </div>
                <span
                  className={`cash-status-pill ${
                    s.status === 'open' ? 'is-open' : 'is-closed'
                  }`}
                >
                  {s.status === 'open' ? 'Aberto' : 'Fechado'}
                </span>
              </div>
              <dl className="cash-totals finance-totals">
                <div>
                  <dt>Fundo inicial</dt>
                  <dd>{cashMoney(s.opening_cents)}</dd>
                </div>
                <div>
                  <dt>Saldo em espécie</dt>
                  <dd>{cashMoney(s.cash_cents)}</dd>
                </div>
                <div>
                  <dt>Recebimentos brutos</dt>
                  <dd>{cashMoney(s.received_cents)}</dd>
                </div>
                <div>
                  <dt>Devoluções efetivas</dt>
                  <dd>{cashMoney(s.refunded_cents)}</dd>
                </div>
                <div>
                  <dt>Movimento digital líquido</dt>
                  <dd>{cashMoney(s.digital_cents)}</dd>
                </div>
                <div>
                  <dt>Recebido após devoluções</dt>
                  <dd>{cashMoney(s.received_cents - s.refunded_cents)}</dd>
                </div>
              </dl>
              <p className="customer-note">
                Registros manuais conferidos pelo operador. Recebimentos
                digitais não entram no numerário; sangrias, reforços e despesas
                em espécie constam no extrato.
              </p>
            </div>
          )}

          {correctionEditing && (
            <CashCorrectionsPanel
              office={office}
              statement={data}
              disabled={busy || reading}
              onBusy={paymentBusy}
              onCancel={() => setCorrectionEditing(false)}
              onChanged={(value, message) => {
                adopt(value);
                setCorrectionEditing(false);
                setFeedback(message);
                onChanged();
                noticesChanged();
              }}
              onRefresh={() => setRevision(n => n + 1)}
              onUnavailable={issue => {
                readAbort.current?.abort();
                setReading(false);
                setError(issue);
                setCorrectionEditing(false);
                setState(undefined);
              }}
            />
          )}

          {!editing && (!s.is_self || s.status === 'closed') && (
            <p className="customer-note cash-inline-note">
              Para corrigir um pagamento deste histórico, volte aos caixas e use
              Corrigir pagamento no seu próprio caixa aberto da mesma unidade.
            </p>
          )}

          <CashPaymentsPanel
            key={s.id}
            office={office}
            statement={data}
            configuration={configuration}
            disabled={
              busy || reading || !!mode || correctionEditing || !!closureMode
            }
            hidden={correctionEditing || !!closureMode}
            paymentMethod={paymentMethod}
            preselectedCharge={preselectedCharge}
            autoOpenRecord={autoOpenRecord}
            onAutoOpenConsumed={onAutoOpenConsumed}
            actions={
              canOperate && !mode && !closureMode ? (
                <>
                  <button
                    type="button"
                    className="cash-btn-outline is-compact"
                    disabled={busy}
                    onClick={() => {
                      cancel();
                      if (data.closures_enabled) {
                        setClosureMode('reconcile');
                        return;
                      }
                      setMode('reconcile');
                      setAmount((s.cash_cents / 100).toFixed(2).replace('.', ','));
                    }}
                  >
                    Conciliar caixa
                  </button>
                  <button
                    type="button"
                    className="cash-btn-outline is-compact"
                    disabled={busy}
                    onClick={() => {
                      cancel();
                      if (data.closures_enabled) {
                        setClosureMode('close');
                        return;
                      }
                      setMode('close');
                      setAmount((s.cash_cents / 100).toFixed(2).replace('.', ','));
                    }}
                  >
                    Fechar caixa
                  </button>
                </>
              ) : undefined
            }
            onCorrect={
              canRefund && !mode && !closureMode
                ? () => {
                    setFeedback('');
                    setCorrectionEditing(true);
                  }
                : undefined
            }
            onBusy={paymentBusy}
            onEditing={setPaymentEditing}
            onChanged={value => {
              adopt(value);
              setFeedback('');
              onChanged();
              noticesChanged();
            }}
            onRefresh={() => setRevision(n => n + 1)}
            onUnavailable={issue => {
              readAbort.current?.abort();
              setReading(false);
              setError(issue);
              cancel();
              setState(undefined);
            }}
          />

          {closureMode && (
            <CashClosurePanel
              key={`${closureMode}:${closureIntent?.nonce ?? 0}`}
              office={office}
              statement={data}
              initialMode={closureMode}
              onBack={() => setClosureMode(undefined)}
              onBusy={paymentBusy}
              onChanged={value => {
                adopt(value);
                onChanged();
                noticesChanged();
              }}
              onRefresh={() => setRevision(n => n + 1)}
              onUnavailable={issue => {
                readAbort.current?.abort();
                setReading(false);
                setError(issue);
                setClosureMode(undefined);
                setState(undefined);
              }}
            />
          )}

          {mode && (
            <form
              onSubmit={submit}
              className="finance-operation cash-panel-card"
              noValidate
            >
              <h3>
                {mode === 'reconcile' ? 'Conferir espécie' : 'Encerrar caixa'}
              </h3>
              <fieldset disabled={busy}>
                <div className="cash-config-grid">
                  <label className="team-field">
                    {mode === 'reconcile' || mode === 'close'
                      ? 'Espécie contada (R$)'
                      : 'Valor (R$)'}
                    <input
                      inputMode="decimal"
                      maxLength={14}
                      value={amount}
                      onChange={e => setAmount(e.target.value)}
                    />
                  </label>
                  <label className="team-field">
                    Motivo da operação
                    <textarea
                      value={reason}
                      maxLength={500}
                      rows={2}
                      onChange={e => setReason(e.target.value)}
                    />
                  </label>
                </div>
              </fieldset>
              {(mode === 'reconcile' || mode === 'close') && (
                <p className="customer-note">
                  Esperado: {cashMoney(s.cash_cents)} · Diferença:{' '}
                  {cashAmountToCents(amount) === null
                    ? 'Confira o valor'
                    : cashMoney(cashAmountToCents(amount)! - s.cash_cents)}
                  . A diferença será registrada e não altera o saldo.{' '}
                  {mode === 'close'
                    ? 'O caixa encerrado não aceita novos lançamentos.'
                    : ''}
                </p>
              )}
              <p className="customer-note">
                Confira o dinheiro físico antes de confirmar.
              </p>
              <div className="account-actions">
                <button className="cash-btn-primary" disabled={busy}>
                  Confirmar {mode === 'reconcile' ? 'conciliação' : 'fechamento'}
                </button>
                <button
                  type="button"
                  className="cash-btn-outline"
                  disabled={busy}
                  onClick={cancel}
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {!editing && (
            <section
              className="cash-ledger-card cash-panel-card"
              aria-label="Extrato"
            >
              <div className="team-section-heading">
                <h3>Extrato</h3>
                <span className="cash-sessions-count">
                  {formatCashCount(data.total, 'operação', 'operações')}
                </span>
              </div>
              {!data.entries.length ? (
                <p className="team-empty">Nenhuma operação após a abertura.</p>
              ) : (
                <ul className="finance-ledger" onScroll={handleLedgerScroll}>
                  {data.entries.map(e => (
                    <li key={e.id}>
                      <div className="cash-session-heading">
                        <strong>{entryNames[e.kind]}</strong>
                        <span>{cashMoney(e.amount_cents)}</span>
                      </div>
                      <p className="customer-note">
                        {new Date(e.created_at).toLocaleString('pt-BR')}
                        {e.protocol && ` · ${e.protocol}`}
                        {e.payment_method_name && ` · ${e.payment_method_name}`}
                        {e.account_name && ` · ${e.account_name}`}
                      </p>
                      {e.kind === 'allocation_reversed' && (
                        <p className="customer-note">
                          Estorno lógico da quitação, sem registro de saída de
                          dinheiro.
                        </p>
                      )}
                      {e.kind === 'refund_paid' && (
                        <p className="customer-note">
                          Devolução efetiva, sem novo estorno da quitação.
                        </p>
                      )}
                      {e.counted_cents !== null && (
                        <p className="customer-note">
                          Contado {cashMoney(e.counted_cents)} · Esperado{' '}
                          {cashMoney(e.expected_cents ?? 0)} · Diferença{' '}
                          {cashMoney(e.counted_cents - (e.expected_cents ?? 0))}
                        </p>
                      )}
                      <details>
                        <summary>Detalhes da operação</summary>
                        <p>{e.reason}</p>
                        {e.original_entry_id && (
                          <small>
                            Operação original: {e.original_entry_id}
                          </small>
                        )}
                        {e.request_id && (
                          <CrossLink
                            className="team-text-button"
                            to={paths.requests}
                            origin={{
                              office_id: office,
                              session_id: sessionId,
                              label: 'Voltar ao extrato do caixa',
                            }}
                            state={{ office_id: office, request_id: e.request_id }}
                          >
                            Consultar {e.protocol}
                          </CrossLink>
                        )}
                        <small>Referência: {e.id}</small>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
