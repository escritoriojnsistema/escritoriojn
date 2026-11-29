import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import type { CashDashboard } from '../../../shared/cash';
import { cashAmountToCents } from '../../../shared/cash';
import type {
  Expense,
  ExpenseOperation,
  Finance17Page,
  TransferOperation,
} from '../../../shared/expenses';
import {
  validExpenseOperation,
  validTransferOperation,
} from '../../../shared/expenses';
import type { FinanceSession } from '../../../shared/finance';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { cashApi, cashError, type CashError } from './api';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectCashDashboardPages,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from './cashListModel';
import { cashMoney } from './CashSessions';
import '../team/team.css';
import '../customers/customers.css';
import './cash.css';

type Editor =
  | { kind: 'create' }
  | { kind: 'approve' | 'pay'; expense: Expense }
  | { kind: 'movement' };

const names = {
  pending: 'Aguardando aprovação',
  approved: 'Aprovada',
  paid: 'Paga',
};

const movementNames = {
  sangria: 'Sangria',
  reforco: 'Reforço',
  transfer: 'Transferência',
};

type Finance17State = {
  page: Finance17Page;
  loadedPage: number;
  lastExpenseBatch: number;
  lastTransferBatch: number;
};

export default function ExpensesPage({
  embedded = false,
  office: fixedOffice,
}: {
  embedded?: boolean;
  office?: string;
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
      c.permissions.includes('cash.read') &&
      ['expenses.read', 'cash.transfer'].some(p => c.permissions.includes(p)),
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
    <ExpensesWorkspace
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

function ExpensesWorkspace({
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
  const mayRead = context.permissions.includes('expenses.read');
  const mayTransfer = context.permissions.includes('cash.transfer');

  const [tab, setTab] = useState<'expenses' | 'transfers'>(
    mayRead ? 'expenses' : 'transfers',
  );
  const [f17State, setF17State] = useState<Finance17State>();
  const [dashboard, setDashboard] = useState<CashDashboard>();
  const [session, setSession] = useState<FinanceSession>();
  const [sessionId, setSessionId] = useState('');
  const [revision, setRevision] = useState(0);

  const [editor, setEditor] = useState<Editor>();
  const [category, setCategory] = useState('');
  const [payee, setPayee] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const [kind, setKind] = useState<TransferOperation['kind']>('sangria');
  const [source, setSource] = useState('');
  const [destination, setDestination] = useState('');
  const [account, setAccount] = useState('');

  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<CashError>();
  const [sessionError, setSessionError] = useState<CashError>();
  const [feedback, setFeedback] = useState('');

  const alive = useRef(true);
  const mutation = useRef<AbortController | null>(null);
  const read = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const readSeq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const attempt = useRef<
    { signature: string; operation: ExpenseOperation | TransferOperation } | undefined
  >(undefined);

  const data = f17State?.page;
  const blocked = [error?.status, sessionError?.status].some(
    s => s === 401 || s === 403,
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      mutation.current?.abort();
      read.current?.abort();
    };
  }, []);

  const reset = useCallback(() => {
    setEditor(undefined);
    setCategory('');
    setPayee('');
    setDescription('');
    setDate('');
    setAmount('');
    setEvidence('');
    setReason('');
    setSource('');
    setDestination('');
    setAccount('');
    setKind('sangria');
    attempt.current = undefined;
  }, []);

  const fail = useCallback(
    (cause: unknown, fromSession = false) => {
      const e = cashError(cause);
      if (fromSession) setSessionError(e);
      else setError(e);
      if ([401, 403].includes(e.status)) {
        read.current?.abort();
        setF17State(undefined);
        setSession(undefined);
        setDashboard(undefined);
        reset();
      } else if (e.status === 404) {
        setF17State(undefined);
        setSession(undefined);
        reset();
      }
    },
    [reset],
  );

  useEffect(() => {
    if (blocked) return;
    const c = new AbortController();
    void collectCashDashboardPages({
      fetchPage: (targetPage, signal) =>
        cashApi.dashboard(office, 'own', targetPage, 5, signal),
      pageSize: 5,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: c.signal,
      isFatalError: cause => {
        const st = cashError(cause).status;
        return st === 401 || st === 403 || st === 404;
      },
    })
      .then(result => {
        if (!c.signal.aborted && alive.current) {
          const v = result.dashboard;
          setDashboard(v);
          setSessionError(undefined);
          setSessionId(old =>
            v.sessions.some(s => s.id === old)
              ? old
              : (v.sessions.find(s => s.status === 'open')?.id ?? ''),
          );
        }
      })
      .catch(e => {
        if (!c.signal.aborted && alive.current) fail(e, true);
      });
    return () => c.abort();
  }, [office, blocked, fail]);

  useEffect(() => {
    if (blocked || !dashboard || mutation.current) return;
    const c = new AbortController();
    read.current = c;
    loadingMoreRef.current = false;
    const seq = ++readSeq.current;
    setReading(true);

    async function loadAll() {
      const [first, stmt] = await Promise.all([
        cashApi.finance17(office, sessionId || null, 1, c.signal),
        sessionId
          ? cashApi.statement(office, sessionId, 1, c.signal)
          : Promise.resolve(undefined),
      ]);
      if (c.signal.aborted || !alive.current || seq !== readSeq.current) return;

      let expenses = mergeItemsByKey([], first.expenses, item => item.id);
      let transfers = mergeItemsByKey([], first.transfers, item => item.id);
      let total = first.total;
      let transfersTotal = first.transfers_total;
      let loadedPage = 1;
      let lastExpenseBatch = first.expenses.length;
      let lastTransferBatch = first.transfers.length;

      const publish = () => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setF17State({
            page: {
              ...first,
              expenses,
              transfers,
              total,
              transfers_total: transfersTotal,
            },
            loadedPage,
            lastExpenseBatch,
            lastTransferBatch,
          });
          setSession(stmt?.session);
          setError(undefined);
        }
      };

      publish();

      while (
        !c.signal.aborted &&
        (shouldLoadMoreCashPages({
          loadedCount: expenses.length,
          total,
          lastBatchSize: lastExpenseBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        }) ||
          shouldLoadMoreCashPages({
            loadedCount: transfers.length,
            total: transfersTotal,
            lastBatchSize: lastTransferBatch,
            pageSize: CASH_LIST_BATCH_SIZE,
            maxItems: CASH_LIST_AUTO_LOAD_CAP,
          }))
      ) {
        const nextPage = loadedPage + 1;
        try {
          const next = await cashApi.finance17(
            office,
            sessionId || null,
            nextPage,
            c.signal,
          );
          if (c.signal.aborted || !alive.current || seq !== readSeq.current) {
            return;
          }
          const beforeE = expenses.length;
          const beforeT = transfers.length;
          expenses = mergeItemsByKey(expenses, next.expenses, item => item.id);
          transfers = mergeItemsByKey(
            transfers,
            next.transfers,
            item => item.id,
          );
          total = next.total;
          transfersTotal = next.transfers_total;
          loadedPage = nextPage;
          lastExpenseBatch = next.expenses.length;
          lastTransferBatch = next.transfers.length;
          publish();
          if (expenses.length === beforeE && transfers.length === beforeT) {
            break;
          }
        } catch (cause) {
          if (c.signal.aborted) return;
          const issue = cashError(cause);
          if ([401, 403, 404].includes(issue.status)) throw cause;
          break;
        }
      }
    }

    void loadAll()
      .catch(e => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          fail(e);
        }
      })
      .finally(() => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setReading(false);
        }
      });

    return () => c.abort();
  }, [office, sessionId, revision, dashboard, blocked, fail]);

  const loadMore = useCallback(async () => {
    if (!f17State || blocked || mutation.current || loadingMoreRef.current) {
      return;
    }
    const wantMore =
      tab === 'expenses'
        ? shouldLoadMoreCashPages({
            loadedCount: f17State.page.expenses.length,
            total: f17State.page.total,
            lastBatchSize: f17State.lastExpenseBatch,
            pageSize: CASH_LIST_BATCH_SIZE,
          })
        : shouldLoadMoreCashPages({
            loadedCount: f17State.page.transfers.length,
            total: f17State.page.transfers_total,
            lastBatchSize: f17State.lastTransferBatch,
            pageSize: CASH_LIST_BATCH_SIZE,
          });
    if (!wantMore) return;

    loadingMoreRef.current = true;
    const seq = readSeq.current;
    const nextPage = f17State.loadedPage + 1;
    const signal = read.current?.signal;
    try {
      const next = await cashApi.finance17(
        office,
        sessionId || null,
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setF17State(prev => {
        if (!prev) return prev;
        return {
          page: {
            ...prev.page,
            expenses: mergeItemsByKey(
              prev.page.expenses,
              next.expenses,
              item => item.id,
            ),
            transfers: mergeItemsByKey(
              prev.page.transfers,
              next.transfers,
              item => item.id,
            ),
            total: next.total,
            transfers_total: next.transfers_total,
          },
          loadedPage: nextPage,
          lastExpenseBatch: next.expenses.length,
          lastTransferBatch: next.transfers.length,
        };
      });
    } catch {
      // Keep already loaded items intact on transient load-more failure
    } finally {
      loadingMoreRef.current = false;
    }
  }, [f17State, blocked, tab, office, sessionId]);

  const handleListScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMore();
      }
    },
    [loadMore],
  );

  useEffect(() => {
    if (editor) heading.current?.focus();
  }, [editor?.kind]);

  const ownOpen =
    session?.is_self &&
    session.status === 'open' &&
    session.can_operate &&
    context.permissions.includes('cash.open');
  const cashAccount =
    session?.cash_account_id ??
    dashboard?.sessions.find(s => s.id === sessionId)?.cash_account_id;
  const accounts = (data?.accounts ?? []).filter(
    a =>
      a.unit_id === session?.unit_id &&
      (a.type !== 'cash' || a.id === cashAccount),
  );

  function start(value: Editor) {
    if (busy || reading || blocked) return;
    reset();
    setFeedback('');
    setError(undefined);
    setEditor(value);
    if (value.kind === 'movement' && !cashAccount) setKind('transfer');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || mutation.current || blocked || !editor || !data) return;
    const cents = cashAmountToCents(amount);
    const base = { evidence: evidence.trim() };
    let details: Record<string, unknown>;

    if (editor.kind === 'create') {
      details = {
        ...base,
        kind: 'create',
        category: category.trim(),
        payee: payee.trim(),
        description: description.trim(),
        due_date: date,
        amount_cents: cents,
      };
    } else if (editor.kind === 'approve') {
      details = {
        ...base,
        kind: 'approve',
        expense_id: editor.expense.id,
        expected_version: editor.expense.version,
      };
    } else if (editor.kind === 'pay') {
      if (!ownOpen || !session) return;
      details = {
        ...base,
        kind: 'pay',
        expense_id: editor.expense.id,
        expected_version: editor.expense.version,
        session_id: session.id,
        expected_session_version: session.version,
        account_id: account,
      };
    } else {
      if (!ownOpen || !session) return;
      details = {
        ...base,
        kind,
        session_id: session.id,
        expected_session_version: session.version,
        source_account_id: kind === 'sangria' ? cashAccount : source,
        destination_account_id: kind === 'reforco' ? cashAccount : destination,
        amount_cents: cents,
        reason: reason.trim(),
      };
    }

    const signature = JSON.stringify(details);
    const operation =
      attempt.current?.signature === signature
        ? attempt.current.operation
        : { ...details, idempotency_key: crypto.randomUUID() };
    const movement = editor.kind === 'movement';
    if (
      !(movement
        ? validTransferOperation(operation)
        : validExpenseOperation(operation))
    ) {
      setFeedback(
        'Confira os campos, o valor positivo, as contas distintas e a evidência (5 a 500 caracteres).',
      );
      return;
    }

    attempt.current = {
      signature,
      operation: operation as ExpenseOperation | TransferOperation,
    };
    const c = new AbortController();
    mutation.current = c;
    read.current?.abort();
    setReading(false);
    setBusy(true);
    setError(undefined);
    setFeedback('');

    try {
      if (movement) {
        const result = await cashApi.transfer(
          office,
          operation as TransferOperation,
          c.signal,
        );
        if (c.signal.aborted || !alive.current) return;
        setF17State(old =>
          old
            ? {
                ...old,
                page: {
                  ...old.page,
                  transfers: [
                    result.transfer,
                    ...old.page.transfers.filter(
                      t => t.id !== result.transfer.id,
                    ),
                  ],
                  transfers_total: old.page.transfers_total + 1,
                },
              }
            : old,
        );
      } else {
        const result = await cashApi.expense(
          office,
          operation as ExpenseOperation,
          c.signal,
        );
        if (c.signal.aborted || !alive.current) return;
        setF17State(old =>
          old
            ? {
                ...old,
                page: {
                  ...old.page,
                  expenses:
                    editor.kind === 'create'
                      ? [
                          result.expense,
                          ...old.page.expenses.filter(
                            e => e.id !== result.expense.id,
                          ),
                        ]
                      : old.page.expenses.map(e =>
                          e.id === result.expense.id ? result.expense : e,
                        ),
                  total: old.page.total + (editor.kind === 'create' ? 1 : 0),
                },
              }
            : old,
        );
      }
      reset();
      setFeedback(
        movement
          ? 'Movimentação registrada com saída e entrada vinculadas, sem nova receita.'
          : 'Despesa registrada. Histórico e comprovantes preservados.',
      );
      setRevision(n => n + 1);
    } catch (cause) {
      if (!c.signal.aborted && alive.current) {
        const e = cashError(cause);
        fail(e);
        if (e.status === 409) {
          reset();
          setRevision(n => n + 1);
          setFeedback(
            'O estado mudou. Confira os dados atualizados e selecione novamente a operação.',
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
    !embedded && contexts.length > 1 && !editor ? (
      <label className="cash-office-select" htmlFor="expenses-office-select">
        <span>Escritório</span>
        <select
          id="expenses-office-select"
          disabled={busy}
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

  const innerBody = (
    <>
      {error && (
        <p role="alert" className="form-feedback error">
          {error.message}
        </p>
      )}
      {sessionError && (
        <p role="alert" className="form-feedback error">
          {sessionError.message}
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
      ) : (
        <>
          {!editor && (
            <div className="team-toolbar cash-toolbar expense-subtoolbar">
              <div
                className="team-tabs cash-tabs"
                role="tablist"
                aria-label="Área financeira"
              >
                {mayRead && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'expenses'}
                    disabled={busy}
                    onClick={() => setTab('expenses')}
                  >
                    Despesas
                  </button>
                )}
                {mayTransfer && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'transfers'}
                    disabled={busy}
                    onClick={() => setTab('transfers')}
                  >
                    Movimentação
                  </button>
                )}
              </div>
              <button
                type="button"
                className="cash-circle-btn"
                aria-label="Atualizar despesas e movimentos"
                title="Atualizar despesas e movimentos"
                disabled={busy || reading}
                onClick={() => setRevision(n => n + 1)}
              >
                <RefreshCw size={17} aria-hidden="true" />
              </button>
            </div>
          )}

          {(!editor ||
            editor.kind === 'pay' ||
            editor.kind === 'movement') && (
            <section
              className="expense-session cash-panel-card"
              aria-label="Sessão para saídas"
            >
              {editor && session ? (
                <p className="customer-note">
                  {session.unit_name} · Espécie {cashMoney(session.cash_cents)}
                </p>
              ) : (
                <>
                  <label className="team-field">
                    Meu caixa
                    <select
                      disabled={busy || !!editor}
                      value={sessionId}
                      onChange={e => {
                        setSessionId(e.target.value);
                        setSession(undefined);
                      }}
                    >
                      <option value="">Sem caixa selecionado</option>
                      {dashboard?.sessions.map(s => (
                        <option key={s.id} value={s.id}>
                          {s.unit_name} ·{' '}
                          {s.status === 'open' ? 'Aberto' : 'Fechado'} ·{' '}
                          {s.account_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {session && (
                    <p className="customer-note">
                      Espécie disponível:{' '}
                      <strong>{cashMoney(session.cash_cents)}</strong>. Somente
                      seu caixa aberto permite saídas. A conta de origem precisa
                      ter fundos registrados nesta sessão.
                    </p>
                  )}
                </>
              )}
            </section>
          )}

          {editor ? (
            <form
              className="finance-operation expense-editor cash-panel-card"
              onSubmit={submit}
              onKeyDown={e => {
                if (e.key === 'Escape' && !busy) reset();
              }}
              noValidate
            >
              <h2 ref={heading} tabIndex={-1}>
                {editor.kind === 'create'
                  ? 'Nova despesa'
                  : editor.kind === 'approve'
                    ? 'Aprovar despesa'
                    : editor.kind === 'pay'
                      ? 'Pagar despesa'
                      : 'Nova movimentação'}
              </h2>
              {(editor.kind === 'approve' || editor.kind === 'pay') && (
                <p className="customer-note">
                  {editor.expense.payee} · {editor.expense.description} ·{' '}
                  {cashMoney(editor.expense.amount_cents)}
                </p>
              )}
              <fieldset disabled={busy}>
                <div className="cash-config-grid expense-fields">
                  {editor.kind === 'create' && (
                    <>
                      <label className="team-field">
                        Categoria
                        <input
                          maxLength={120}
                          value={category}
                          onChange={e => setCategory(e.target.value)}
                        />
                      </label>
                      <label className="team-field">
                        Favorecido
                        <input
                          maxLength={120}
                          value={payee}
                          onChange={e => setPayee(e.target.value)}
                        />
                      </label>
                      <label className="team-field expense-wide">
                        Descrição
                        <input
                          maxLength={300}
                          value={description}
                          onChange={e => setDescription(e.target.value)}
                        />
                      </label>
                      <label className="team-field">
                        Vencimento
                        <input
                          type="date"
                          min="1900-01-01"
                          max="9999-12-31"
                          value={date}
                          onChange={e => setDate(e.target.value)}
                        />
                      </label>
                    </>
                  )}
                  {editor.kind === 'movement' && (
                    <>
                      <label className="team-field">
                        Tipo de movimentação
                        <select
                          value={kind}
                          onChange={e => {
                            setKind(
                              e.target.value as TransferOperation['kind'],
                            );
                            setSource('');
                            setDestination('');
                          }}
                        >
                          {cashAccount && (
                            <>
                              <option value="sangria">Sangria</option>
                              <option value="reforco">Reforço</option>
                            </>
                          )}
                          <option value="transfer">
                            Transferência entre contas
                          </option>
                        </select>
                      </label>
                      {kind !== 'sangria' && (
                        <label className="team-field">
                          Conta de origem
                          <select
                            value={source}
                            onChange={e => setSource(e.target.value)}
                          >
                            <option value="">Selecione</option>
                            {accounts
                              .filter(
                                a => kind !== 'reforco' || a.id !== cashAccount,
                              )
                              .map(a => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      {kind !== 'reforco' && (
                        <label className="team-field">
                          Conta de destino
                          <select
                            value={destination}
                            onChange={e => setDestination(e.target.value)}
                          >
                            <option value="">Selecione</option>
                            {accounts
                              .filter(
                                a =>
                                  a.id !==
                                  (kind === 'sangria' ? cashAccount : source),
                              )
                              .map(a => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                    </>
                  )}
                  {(editor.kind === 'create' ||
                    editor.kind === 'movement') && (
                    <label className="team-field">
                      Valor (R$)
                      <input
                        inputMode="decimal"
                        maxLength={14}
                        value={amount}
                        onChange={e => setAmount(e.target.value)}
                      />
                    </label>
                  )}
                  {editor.kind === 'pay' && (
                    <label className="team-field expense-wide">
                      Conta de pagamento
                      <select
                        value={account}
                        onChange={e => setAccount(e.target.value)}
                      >
                        <option value="">Selecione</option>
                        {accounts
                          .filter(
                            a => a.type !== 'cash' || a.id === cashAccount,
                          )
                          .map(a => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  {editor.kind === 'movement' && (
                    <label className="team-field">
                      Motivo
                      <textarea
                        rows={2}
                        maxLength={500}
                        value={reason}
                        onChange={e => setReason(e.target.value)}
                      />
                    </label>
                  )}
                  <label
                    className={`team-field ${
                      editor.kind === 'movement' ? '' : 'expense-wide'
                    }`}
                  >
                    Comprovante / evidência
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={evidence}
                      onChange={e => setEvidence(e.target.value)}
                      placeholder="Referência do comprovante e conferência realizada"
                    />
                  </label>
                </div>
              </fieldset>
              <div className="account-actions">
                <button className="cash-btn-primary" disabled={busy}>
                  {editor.kind === 'create'
                    ? 'Registrar despesa'
                    : editor.kind === 'approve'
                      ? 'Confirmar aprovação'
                      : editor.kind === 'pay'
                        ? 'Confirmar pagamento da despesa'
                        : 'Confirmar movimentação'}
                </button>
                <button
                  data-operation-local-return
                  type="button"
                  className="cash-btn-outline"
                  disabled={busy}
                  onClick={() => {
                    reset();
                    setFeedback('');
                  }}
                >
                  Cancelar
                </button>
              </div>
              <p className="customer-note">
                {editor.kind === 'movement'
                  ? 'Registre somente uma transferência já realizada e conferida. Nenhum valor é enviado automaticamente.'
                  : editor.kind === 'create'
                    ? 'O registro fica pendente até aprovação. O comprovante textual não confirma pagamento.'
                    : 'Confira o comprovante antes de confirmar. A decisão e a evidência serão preservadas.'}
              </p>
            </form>
          ) : (
            data && (
              <section
                className="cash-panel-card expense-list-card"
                aria-label={
                  tab === 'expenses' ? 'Contas a pagar' : 'Transferências'
                }
              >
                <div className="team-section-heading">
                  <div className="cash-payments-title-group">
                    <h2>
                      {tab === 'expenses' ? 'Contas a pagar' : 'Movimentações'}
                    </h2>
                    <span className="cash-sessions-count">
                      {formatCashCount(
                        tab === 'expenses' ? data.total : data.transfers_total,
                        'registro',
                        'registros',
                      )}
                    </span>
                  </div>
                  {tab === 'expenses' && data.can_create && (
                    <button
                      type="button"
                      className="cash-btn-primary is-compact"
                      disabled={busy || reading}
                      onClick={() => start({ kind: 'create' })}
                    >
                      Nova despesa
                    </button>
                  )}
                  {tab === 'transfers' && data.can_transfer && (
                    <button
                      type="button"
                      className="cash-btn-primary is-compact"
                      disabled={busy || reading || !ownOpen}
                      onClick={() => start({ kind: 'movement' })}
                    >
                      Nova movimentação
                    </button>
                  )}
                </div>

                {data.accounts_total > data.accounts.length && (
                  <p className="form-feedback">
                    {data.accounts.length} de {data.accounts_total} contas
                    disponíveis. Consulte a configuração do Caixa para a conta
                    que não aparece.
                  </p>
                )}

                {tab === 'expenses' ? (
                  !data.expenses.length ? (
                    <p className="team-empty">
                      Nenhuma conta a pagar registrada.
                    </p>
                  ) : (
                    <ul
                      className="finance-ledger"
                      aria-label="Despesas registradas"
                      onScroll={handleListScroll}
                    >
                      {data.expenses.map(e => (
                        <li key={e.id}>
                          <div className="cash-session-heading">
                            <strong>
                              {e.payee} · {cashMoney(e.amount_cents)}
                            </strong>
                            <span
                              className={`cash-expense-status is-${e.status}`}
                            >
                              {names[e.status]}
                            </span>
                          </div>
                          <p className="customer-note">
                            {e.category} · Vencimento{' '}
                            {e.due_date.split('-').reverse().join('/')} ·{' '}
                            {e.description}
                          </p>
                          <details>
                            <summary>Comprovantes e histórico</summary>
                            <p>Registro: {e.evidence}</p>
                            {e.approval_evidence && (
                              <p>
                                Aprovação: {e.approval_evidence} ·{' '}
                                {e.approved_at &&
                                  new Date(e.approved_at).toLocaleString(
                                    'pt-BR',
                                  )}
                              </p>
                            )}
                            {e.payment_evidence && (
                              <p>
                                Pagamento: {e.payment_evidence} ·{' '}
                                {e.paid_at &&
                                  new Date(e.paid_at).toLocaleString('pt-BR')}
                              </p>
                            )}
                          </details>
                          <div className="account-actions">
                            {e.status === 'pending' && data.can_approve && (
                              <button
                                type="button"
                                className="cash-btn-outline is-compact"
                                disabled={busy || reading}
                                onClick={() =>
                                  start({ kind: 'approve', expense: e })
                                }
                              >
                                Aprovar despesa
                              </button>
                            )}
                            {e.status === 'approved' && data.can_pay && (
                              <button
                                type="button"
                                className="cash-btn-primary is-compact"
                                disabled={busy || reading || !ownOpen}
                                onClick={() =>
                                  start({ kind: 'pay', expense: e })
                                }
                              >
                                Pagar despesa
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )
                ) : !data.transfers.length ? (
                  <p className="team-empty">
                    Nenhuma movimentação registrada neste caixa.
                  </p>
                ) : (
                  <ul
                    className="finance-ledger"
                    aria-label="Movimentações registradas"
                    onScroll={handleListScroll}
                  >
                    {data.transfers.map(t => (
                      <li key={t.id}>
                        <div className="cash-session-heading">
                          <strong>{movementNames[t.kind]}</strong>
                          <span>{cashMoney(t.amount_cents)}</span>
                        </div>
                        <p className="customer-note">
                          {t.source_account_name} → {t.destination_account_name}{' '}
                          · {new Date(t.created_at).toLocaleString('pt-BR')}
                        </p>
                        <details>
                          <summary>Comprovante da movimentação</summary>
                          <p>{t.reason}</p>
                          <p>{t.evidence}</p>
                          <small>Referência vinculada: {t.id}</small>
                        </details>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          )}
        </>
      )}
    </>
  );

  if (embedded) {
    return <div className="expense-main is-embedded">{innerBody}</div>;
  }

  return (
    <OperationLayout busy={busy} viewportLock>
      <div className="cash-main team-main expense-main is-viewport-screen">
        <OperationHeading
          context={context}
          showRole={false}
          title="Despesas e movimentações"
          description="Contas a pagar, saídas e transferências vinculadas."
          action={officeSelector}
        />
        <div className="cash-body-scroll">{innerBody}</div>
      </div>
    </OperationLayout>
  );
}
