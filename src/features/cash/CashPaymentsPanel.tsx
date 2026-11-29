import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type UIEvent,
} from 'react';
import type { CashConfiguration } from '../../../shared/cash';
import { cashAmountToCents, cashInteger } from '../../../shared/cash';
import { validChargeDate } from '../../../shared/charges';
import type {
  FinanceCharge,
  FinanceCharges,
  FinanceStatement,
} from '../../../shared/finance';
import {
  filterCompatibleUnitMethods,
  isChargeEligibleForManualPayment,
  manualReceiptMethods,
  type ManualPaymentChargeContext,
  type ManualReceiptMethod,
} from '../../../shared/manualPaymentFlow';
import type {
  Payment,
  PaymentOperation,
  PaymentsPage,
} from '../../../shared/payments';
import { validPaymentOperation } from '../../../shared/payments';
import { ManualPaymentApprovalForm } from '../approvals/ManualPaymentApprovalForm';
import { useAuth } from '../auth/AuthProvider';
import { cashApi, cashError, type CashError } from './api';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from './cashListModel';
import { cashMoney } from './CashSessions';
import { PaymentReceiptPanel } from './PaymentReceiptPanel';

type Props = {
  office: string;
  statement: FinanceStatement;
  configuration?: CashConfiguration;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onEditing: (editing: boolean) => void;
  onChanged: (statement: FinanceStatement) => void;
  onRefresh: () => void;
  onUnavailable: (error: CashError) => void;
  hidden?: boolean;
  onCorrect?: () => void;
  actions?: ReactNode;
  paymentMethod?: ManualReceiptMethod;
  preselectedCharge?: ManualPaymentChargeContext;
  autoOpenRecord?: boolean;
  onAutoOpenConsumed?: () => void;
};

type AllocationDraft = { charge: FinanceCharge; amount: string };
type Editor =
  | { kind: 'record' }
  | { kind: 'confirm' | 'reject' | 'settle'; payment: Payment };

type HistoryState = {
  page: PaymentsPage;
  loadedPage: number;
  lastBatchSize: number;
};

const paymentNames: Record<Payment['status'], string> = {
  pending: 'Pendente de confirmação',
  confirmed: 'Confirmado',
  rejected: 'Rejeitado',
  partially_reversed: 'Alocação estornada parcialmente',
  reversed: 'Alocação estornada integralmente',
};

const methodNames: Record<Payment['payment_type'], string> = {
  cash: 'Dinheiro',
  pix: 'PIX',
  card: 'Cartão',
  transfer: 'Transferência',
  boleto: 'Boleto manual',
};

const moneyInput = (cents: number) =>
  `${Math.trunc(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
const knownMoney = (cents: number | null) =>
  cents === null ? 'Sem informação' : cashMoney(cents);
const dateLabel = (date: string) => date.split('-').reverse().join('/');

export function CashPaymentsPanel({
  office,
  statement,
  configuration,
  disabled,
  onBusy,
  onEditing,
  onChanged,
  onRefresh,
  onUnavailable,
  hidden = false,
  onCorrect,
  actions,
  paymentMethod,
  preselectedCharge,
  autoOpenRecord = false,
  onAutoOpenConsumed,
}: Props) {
  const auth = useAuth();
  const context = auth.contexts.find(
    c => c.office_id === office && c.role_code !== 'client',
  );
  const s = statement.session;

  const [receiptPayment, setReceiptPayment] = useState<string>();
  const [editor, setEditor] = useState<Editor>();
  const [pickerOpen, setPickerOpen] = useState(true);
  const [allocations, setAllocations] = useState<AllocationDraft[]>([]);
  const [methodId, setMethodId] = useState('');
  const [status, setStatus] = useState<'confirmed' | 'pending'>('confirmed');
  const [presented, setPresented] = useState('');
  const [fee, setFee] = useState('');
  const [settlement, setSettlement] = useState<'pending' | 'settled'>(
    'pending',
  );
  const [settledOn, setSettledOn] = useState('');
  const [reference, setReference] = useState('');
  const [evidence, setEvidence] = useState('');

  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [searchRevision, setSearchRevision] = useState(0);
  const [candidates, setCandidates] = useState<FinanceCharges>();
  const [chargeReading, setChargeReading] = useState(false);
  const [chargeError, setChargeError] = useState<CashError>();

  const [historyState, setHistoryState] = useState<HistoryState>(() => ({
    page: statement.payments ?? { items: [], total: 0, page: 1 },
    loadedPage: 1,
    lastBatchSize: statement.payments?.items.length ?? 0,
  }));
  const [historyReady, setHistoryReady] = useState(!!statement.payments);
  const [historyReading, setHistoryReading] = useState(false);
  const [historyError, setHistoryError] = useState<CashError>();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CashError>();
  const [feedback, setFeedback] = useState('');
  const [validation, setValidation] = useState('');

  const mutation = useRef<AbortController | null>(null);
  const historyRead = useRef<AbortController | null>(null);
  const chargeRead = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const historyLoadingMoreRef = useRef(false);
  const historySeq = useRef(0);
  const attempt = useRef<
    { signature: string; operation: PaymentOperation } | undefined
  >(undefined);
  const restoreFocus = useRef(false);
  const callbacks = useRef({
    onBusy,
    onEditing,
    onUnavailable,
    onAutoOpenConsumed,
  });
  callbacks.current = { onBusy, onEditing, onUnavailable, onAutoOpenConsumed };

  const amountFocus = useRef<HTMLInputElement>(null);
  const pickerFocus = useRef<HTMLInputElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const correctButton = useRef<HTMLButtonElement>(null);
  const wasHidden = useRef(false);
  const autoOpenedRef = useRef(false);
  const [requestingApproval, setRequestingApproval] = useState(false);

  const history = historyState.page;

  const hasAuthority =
    s.is_self &&
    ['cash.open', 'charges.read', 'requests.read'].every(p =>
      context?.permissions.includes(p),
    );
  const canDirectManualPayment =
    context?.role_code === 'owner' ||
    (context?.role_code === 'admin' &&
      Boolean(context?.permissions.includes('payments.manual.approve')));
  const canRecord =
    hasAuthority &&
    s.status === 'open' &&
    s.can_operate &&
    statement.can_receive;
  const locked = disabled || busy;

  const methods = filterCompatibleUnitMethods(
    configuration,
    s.unit_id,
    s.cash_account_id,
  );
  const method =
    methods.find(m => m.id === methodId) ||
    (methodId === ''
      ? paymentMethod
        ? methods.find(item => item.type === paymentMethod)
        : methods[0]
      : undefined);

  const total = allocations.reduce(
    (sum, a) => sum + (cashAmountToCents(a.amount) ?? 0),
    0,
  );
  const totalValid =
    allocations.length > 0 &&
    cashInteger(total, 1) &&
    allocations.every(a => {
      const n = cashAmountToCents(a.amount);
      return n !== null && cashInteger(n, 1) && n <= a.charge.balance_cents;
    });
  const presentedCents = cashAmountToCents(presented);
  const feeCents = cashAmountToCents(fee);
  const cardDetails =
    method?.type === 'card' &&
    feeCents !== null &&
    cashInteger(feeCents) &&
    feeCents <= total &&
    (settlement === 'pending' || validChargeDate(settledOn))
      ? {
          fee_cents: feeCents,
          settled_on: settlement === 'settled' ? settledOn : null,
        }
      : undefined;

  const loadHistory = useCallback(() => {
    historyRead.current?.abort();
    const c = new AbortController();
    historyRead.current = c;
    historyLoadingMoreRef.current = false;
    const seq = ++historySeq.current;
    setHistoryReading(true);

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        cashApi.payments(office, s.id, targetPage, signal),
      getItems: page => page.items,
      getTotal: page => page.total,
      getKey: payment => payment.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: c.signal,
      isFatalError: cause => {
        const st = cashError(cause).status;
        return st === 401 || st === 403 || st === 404;
      },
      onProgress: progress => {
        if (!c.signal.aborted && alive.current && seq === historySeq.current) {
          setHistoryState({
            page: {
              ...progress.firstPage,
              items: progress.items,
              total: progress.total,
              page: 1,
            },
            loadedPage: progress.loadedPage,
            lastBatchSize: progress.lastBatchSize,
          });
          setHistoryReady(true);
          setHistoryError(undefined);
        }
      },
    })
      .then(result => {
        if (!c.signal.aborted && alive.current && seq === historySeq.current) {
          setHistoryState({
            page: {
              ...result.firstPage,
              items: result.items,
              total: result.total,
              page: 1,
            },
            loadedPage: result.loadedPage,
            lastBatchSize: result.lastBatchSize,
          });
          setHistoryReady(true);
          setHistoryError(undefined);
        }
      })
      .catch(cause => {
        if (!c.signal.aborted && alive.current && seq === historySeq.current) {
          const e = cashError(cause);
          setHistoryError(e);
          if ([401, 403, 404].includes(e.status)) {
            callbacks.current.onUnavailable(e);
          }
        }
      })
      .finally(() => {
        if (!c.signal.aborted && alive.current && seq === historySeq.current) {
          setHistoryReading(false);
        }
      });
  }, [office, s.id]);

  const loadMoreHistory = useCallback(async () => {
    if (
      hidden ||
      mutation.current ||
      historyLoadingMoreRef.current ||
      !historyReady
    ) {
      return;
    }
    if (
      !shouldLoadMoreCashPages({
        loadedCount: historyState.page.items.length,
        total: historyState.page.total,
        lastBatchSize: historyState.lastBatchSize,
        pageSize: CASH_LIST_BATCH_SIZE,
      })
    ) {
      return;
    }
    historyLoadingMoreRef.current = true;
    const seq = historySeq.current;
    const nextPage = historyState.loadedPage + 1;
    const signal = historyRead.current?.signal;
    try {
      const next = await cashApi.payments(
        office,
        s.id,
        nextPage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== historySeq.current) {
        return;
      }
      setHistoryState(prev => ({
        page: {
          ...prev.page,
          items: mergeItemsByKey(prev.page.items, next.items, item => item.id),
          total: next.total,
          page: 1,
        },
        loadedPage: nextPage,
        lastBatchSize: next.items.length,
      }));
    } catch (cause) {
      if (!signal?.aborted && alive.current && seq === historySeq.current) {
        const issue = cashError(cause);
        if ([401, 403, 404].includes(issue.status)) {
          callbacks.current.onUnavailable(issue);
        }
      }
    } finally {
      historyLoadingMoreRef.current = false;
    }
  }, [hidden, historyReady, historyState, office, s.id]);

  const handleHistoryScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMoreHistory();
      }
    },
    [loadMoreHistory],
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      mutation.current?.abort();
      historyRead.current?.abort();
      chargeRead.current?.abort();
      callbacks.current.onBusy(false);
      callbacks.current.onEditing(false);
    };
  }, []);

  useEffect(() => {
    if (hidden) {
      historyRead.current?.abort();
      chargeRead.current?.abort();
      setHistoryReading(false);
      setChargeReading(false);
    } else if (wasHidden.current) {
      correctButton.current?.focus();
      if (!historyReady && !statement.payments) loadHistory();
    }
    wasHidden.current = hidden;
  }, [hidden, historyReady, statement.payments, loadHistory]);

  useEffect(() => {
    if (editor) editorHeading.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      (openButton.current ?? panelHeading.current)?.focus();
    }
  }, [editor]);

  useEffect(() => {
    if (editor?.kind === 'record') {
      if (pickerOpen) pickerFocus.current?.focus();
      else amountFocus.current?.focus();
    }
  }, [editor?.kind, pickerOpen, allocations.length]);

  useEffect(() => {
    if (statement.payments) {
      historyRead.current?.abort();
      setHistoryReading(false);
      setHistoryState({
        page: { ...statement.payments, page: 1 },
        loadedPage: 1,
        lastBatchSize: statement.payments.items.length,
      });
      setHistoryReady(true);
      setHistoryError(undefined);
    } else if (!hidden) {
      loadHistory();
    }
  }, [statement, hidden, loadHistory]);

  useEffect(() => {
    if (!autoOpenRecord || autoOpenedRef.current || !canRecord || locked || editor) {
      return;
    }
    autoOpenedRef.current = true;
    setError(undefined);
    setFeedback('');
    setEditor({ kind: 'record' });
    callbacks.current.onEditing(true);
    if (preselectedCharge && isChargeEligibleForManualPayment(preselectedCharge)) {
      const seeded: FinanceCharge = {
        id: preselectedCharge.charge_id,
        version: preselectedCharge.charge_version,
        request_id: preselectedCharge.request_id,
        protocol: preselectedCharge.protocol,
        due_cents: preselectedCharge.due_cents,
        paid_cents: preselectedCharge.paid_cents,
        balance_cents: preselectedCharge.balance_cents,
        status: 'open',
        installments: preselectedCharge.installments ?? [],
        services: preselectedCharge.service_summary
          ? [preselectedCharge.service_summary]
          : [],
      };
      setAllocations([
        { charge: seeded, amount: moneyInput(seeded.balance_cents) },
      ]);
      setPickerOpen(false);
    }
    callbacks.current.onAutoOpenConsumed?.();
  }, [autoOpenRecord, canRecord, locked, editor, preselectedCharge]);

  useEffect(() => () => historyRead.current?.abort(), [office, s.id]);

  useEffect(() => {
    if (editor?.kind !== 'record') return;
    const c = new AbortController();
    chargeRead.current = c;
    setChargeReading(true);
    setCandidates(undefined);
    setChargeError(undefined);

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        cashApi.eligibleCharges(office, search, targetPage, signal),
      getItems: page => page.items,
      getTotal: page => page.total,
      getKey: charge => charge.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: c.signal,
      isFatalError: cause => {
        const st = cashError(cause).status;
        return st === 401 || st === 403 || st === 404;
      },
      onProgress: progress => {
        if (!c.signal.aborted) {
          setCandidates({
            ...progress.firstPage,
            items: progress.items,
            total: progress.total,
            page: 1,
          });
        }
      },
    })
      .then(result => {
        if (!c.signal.aborted) {
          setCandidates({
            ...result.firstPage,
            items: result.items,
            total: result.total,
            page: 1,
          });
        }
      })
      .catch(cause => {
        if (!c.signal.aborted) {
          const e = cashError(cause);
          setChargeError(e);
          if ([401, 403, 404].includes(e.status)) {
            callbacks.current.onUnavailable(e);
          }
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setChargeReading(false);
      });

    return () => c.abort();
  }, [office, editor?.kind, search, searchRevision]);

  function clearEditor(focus = false) {
    setEditor(undefined);
    setRequestingApproval(false);
    onEditing(false);
    setPickerOpen(true);
    setAllocations([]);
    setMethodId('');
    setStatus('confirmed');
    setPresented('');
    setFee('');
    setSettlement('pending');
    setSettledOn('');
    setReference('');
    setEvidence('');
    setQuery('');
    setSearch('');
    setCandidates(undefined);
    setChargeError(undefined);
    setValidation('');
    attempt.current = undefined;
    restoreFocus.current = focus;
  }

  function start(next: Editor) {
    if (locked || mutation.current) return;
    clearEditor();
    setError(undefined);
    setFeedback('');
    setEditor(next);
    onEditing(true);
  }

  function addCharge(id: string) {
    if (
      locked ||
      allocations.length >= 10 ||
      allocations.some(a => a.charge.id === id)
    ) {
      return;
    }
    const charge = candidates?.items.find(
      c => c.id === id && c.balance_cents > 0 && c.status === 'open',
    );
    if (charge) {
      setAllocations(old => [
        ...old,
        { charge, amount: moneyInput(charge.balance_cents) },
      ]);
      setPickerOpen(false);
    }
  }

  function searchCharges() {
    if (locked) return;
    setSearch(query.trim());
    setSearchRevision(n => n + 1);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || mutation.current || !editor || !hasAuthority) return;
    let details:
      | Omit<
          Extract<PaymentOperation, { kind: 'record' }>,
          'session_id' | 'expected_version' | 'idempotency_key' | 'evidence'
        >
      | { kind: 'confirm' | 'reject'; payment_id: string }
      | { kind: 'settle'; payment_id: string; settled_on: string };

    if (editor.kind === 'record') {
      if (status === 'confirmed' && !canDirectManualPayment) {
        setValidation(
          'Seu perfil exige aprovação para confirmar pagamentos manuais. Utilize Solicitar autorização.',
        );
        return;
      }
      if (!canRecord || !method || !totalValid || allocations.length > 10) {
        setValidation(
          'Selecione de uma a dez cobranças e informe valores positivos até o saldo disponível.',
        );
        return;
      }
      if (
        method.type === 'cash' &&
        (presentedCents === null ||
          !cashInteger(presentedCents, 1) ||
          presentedCents < total)
      ) {
        setValidation(
          'Informe o valor apresentado em dinheiro, igual ou maior que o valor aplicado.',
        );
        return;
      }
      if (
        method.type === 'card' &&
        (feeCents === null || !cashInteger(feeCents) || feeCents > total)
      ) {
        setValidation(
          'Informe a taxa do cartão, de zero até o valor bruto.',
        );
        return;
      }
      details = {
        kind: 'record',
        payment_method_id: method.id,
        status,
        allocations: allocations.map(a => ({
          charge_id: a.charge.id,
          expected_charge_version: a.charge.version,
          amount_cents: cashAmountToCents(a.amount)!,
        })),
        presented_cents: method.type === 'cash' ? presentedCents : null,
        fee_cents: method.type === 'card' ? feeCents! : 0,
        settlement: method.type === 'card' ? settlement : 'not_applicable',
        settled_on:
          method.type === 'card' && settlement === 'settled' ? settledOn : null,
        external_reference: reference.trim() || null,
      };
    } else {
      if (editor.kind === 'confirm' && (!canRecord || !canDirectManualPayment)) {
        setValidation(
          'Apenas o super administrador ou administrador autorizado pode confirmar pagamentos pendentes.',
        );
        return;
      }
      details =
        editor.kind === 'settle'
          ? {
              kind: 'settle',
              payment_id: editor.payment.id,
              settled_on: settledOn,
            }
          : { kind: editor.kind, payment_id: editor.payment.id };
    }

    const payload = { ...details, session_id: s.id, evidence: evidence.trim() };
    const signature = JSON.stringify(payload);
    const operation =
      attempt.current?.signature === signature
        ? attempt.current.operation
        : ({
            ...payload,
            expected_version: s.version,
            idempotency_key: crypto.randomUUID(),
          } as PaymentOperation);

    if (!validPaymentOperation(operation)) {
      setValidation(
        'Confira a evidência (5 a 500 caracteres), os valores e a data de liquidação, quando aplicável.',
      );
      return;
    }

    attempt.current = { signature, operation };
    const c = new AbortController();
    mutation.current = c;
    historyRead.current?.abort();
    chargeRead.current?.abort();
    setHistoryReading(false);
    setChargeReading(false);
    setBusy(true);
    onBusy(true);
    setError(undefined);
    setValidation('');
    setFeedback('');

    try {
      const value = await cashApi.payment(office, operation, c.signal);
      if (c.signal.aborted || !alive.current) return;
      clearEditor();
      if (value.payments) {
        setHistoryState({
          page: { ...value.payments, page: 1 },
          loadedPage: 1,
          lastBatchSize: value.payments.items.length,
        });
        setHistoryReady(true);
        setHistoryError(undefined);
      }
      onChanged(value);
      setFeedback(
        operation.kind === 'record' && operation.status === 'pending'
          ? 'Pagamento pendente registrado. Nenhum saldo foi aplicado.'
          : operation.kind === 'reject'
            ? 'Pagamento rejeitado. O histórico foi preservado.'
            : operation.kind === 'settle'
              ? 'Liquidação manual registrada.'
              : 'Pagamento confirmado e saldos atualizados.',
      );
    } catch (cause) {
      if (c.signal.aborted || !alive.current) return;
      const e = cashError(cause);
      setError(e);
      if ([401, 403, 404].includes(e.status)) {
        clearEditor();
        setHistoryState({
          page: { items: [], total: 0, page: 1 },
          loadedPage: 1,
          lastBatchSize: 0,
        });
        setHistoryReady(false);
        onUnavailable(e);
      } else if (e.status === 409) {
        clearEditor();
        loadHistory();
        onRefresh();
        setFeedback(
          'O estado mudou. Confira o extrato atualizado e selecione novamente as cobranças ou a decisão.',
        );
      }
    } finally {
      if (alive.current && mutation.current === c) {
        mutation.current = null;
        setBusy(false);
        onBusy(false);
      }
    }
  }

  const actionTitle =
    editor?.kind === 'record'
      ? 'Registrar recebimento'
      : editor?.kind === 'confirm'
        ? 'Confirmar pagamento'
        : editor?.kind === 'reject'
          ? 'Rejeitar pagamento'
          : 'Registrar liquidação';

  if (hidden) return null;
  if (receiptPayment) {
    return (
      <PaymentReceiptPanel
        key={receiptPayment}
        office={office}
        paymentId={receiptPayment}
        onBack={() => {
          setReceiptPayment(undefined);
          onEditing(false);
        }}
        onBusy={onBusy}
        onUnavailable={onUnavailable}
      />
    );
  }

  return (
    <section
      className="cash-payments cash-panel-card"
      aria-label="Recebimentos e pagamentos"
    >
      {!editor && (
        <div className="team-section-heading cash-payments-header">
          <div className="cash-payments-title-group">
            <h3 ref={panelHeading} tabIndex={-1}>
              Pagamentos
            </h3>
            {historyReady && (
              <span className="cash-sessions-count">
                {formatCashCount(history.total, 'pagamento', 'pagamentos')}
              </span>
            )}
          </div>
          <div className="account-actions">
            {canRecord && (
              <button
                ref={openButton}
                type="button"
                className="cash-btn-primary is-compact"
                disabled={locked}
                onClick={() => start({ kind: 'record' })}
              >
                Registrar recebimento
              </button>
            )}
            {onCorrect && (
              <button
                ref={correctButton}
                type="button"
                className="cash-btn-outline is-compact"
                disabled={locked}
                onClick={onCorrect}
              >
                Corrigir pagamento
              </button>
            )}
            {actions}
            <button
              type="button"
              className="cash-btn-outline is-compact"
              disabled={locked || historyReading}
              onClick={() => loadHistory()}
            >
              Atualizar pagamentos
            </button>
          </div>
        </div>
      )}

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

      {editor && !requestingApproval && (
        <form
          className="finance-operation cash-payment-editor"
          onSubmit={submit}
          noValidate
          onKeyDown={event => {
            if (event.key === 'Escape' && !locked) {
              event.preventDefault();
              clearEditor(true);
              setError(undefined);
            }
          }}
        >
          <h4 ref={editorHeading} tabIndex={-1}>
            {actionTitle}
          </h4>
          <fieldset disabled={locked}>
            {editor.kind === 'record' ? (
              <>
                {(pickerOpen || allocations.length === 0) && (
                  <div className="cash-charge-picker" id="cash-charge-picker">
                    <div className="cash-list-filters">
                      <label className="team-field">
                        Buscar cobrança
                        <input
                          ref={pickerFocus}
                          value={query}
                          maxLength={120}
                          placeholder="Protocolo ou atendimento"
                          onChange={e => setQuery(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              searchCharges();
                            }
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="cash-btn-outline"
                        disabled={chargeReading}
                        onClick={searchCharges}
                      >
                        Buscar cobrança
                      </button>
                    </div>
                    {chargeError && (
                      <p className="form-feedback error" role="alert">
                        {chargeError.message}
                      </p>
                    )}
                    <label className="team-field">
                      Cobrança
                      <select
                        value=""
                        disabled={
                          chargeReading ||
                          allocations.length >= 10 ||
                          !candidates
                        }
                        onChange={e => addCharge(e.target.value)}
                      >
                        <option value="">
                          Selecione para adicionar ao recebimento
                        </option>
                        {candidates?.items
                          .filter(
                            c =>
                              c.balance_cents > 0 &&
                              c.status === 'open' &&
                              !allocations.some(a => a.charge.id === c.id),
                          )
                          .map(c => (
                            <option key={c.id} value={c.id}>
                              {c.protocol} · {cashMoney(c.balance_cents)} em
                              aberto
                            </option>
                          ))}
                      </select>
                    </label>
                    {candidates && (
                      <p className="customer-note">
                        {allocations.length}/10 cobranças selecionadas ·{' '}
                        {formatCashCount(
                          candidates.total,
                          'cobrança elegível',
                          'cobranças elegíveis',
                        )}
                        . Valores parciais são permitidos.
                        {!candidates.items.length &&
                          ' Nenhuma cobrança elegível encontrada neste filtro.'}
                      </p>
                    )}
                  </div>
                )}

                {allocations.length > 0 && allocations.length < 10 && (
                  <button
                    type="button"
                    className="team-text-button cash-add-charge"
                    aria-expanded={pickerOpen}
                    aria-controls="cash-charge-picker"
                    onClick={() => setPickerOpen(v => !v)}
                  >
                    {pickerOpen ? 'Concluir seleção' : 'Adicionar cobrança'}
                  </button>
                )}

                <ul
                  className="cash-allocation-list"
                  aria-label="Cobranças selecionadas"
                >
                  {allocations.map(({ charge, amount }, index) => (
                    <li key={charge.id}>
                      <div>
                        <strong>{charge.protocol}</strong>
                        <span className="customer-note">
                          Saldo {cashMoney(charge.balance_cents)}
                        </span>
                      </div>
                      <label className="team-field">
                        Valor para {charge.protocol} (R$)
                        <input
                          ref={
                            index === allocations.length - 1
                              ? amountFocus
                              : undefined
                          }
                          inputMode="decimal"
                          maxLength={14}
                          value={amount}
                          onChange={e =>
                            setAllocations(old =>
                              old.map(a =>
                                a.charge.id === charge.id
                                  ? { ...a, amount: e.target.value }
                                  : a,
                              ),
                            )
                          }
                        />
                      </label>
                      <button
                        type="button"
                        className="team-text-button"
                        aria-label={`Remover ${charge.protocol}`}
                        onClick={() => {
                          setAllocations(old =>
                            old.filter(a => a.charge.id !== charge.id),
                          );
                          if (allocations.length === 1) setPickerOpen(true);
                        }}
                      >
                        Remover
                      </button>
                    </li>
                  ))}
                </ul>

                <div className="cash-config-grid cash-receipt-fields">
                  <label className="team-field">
                    Forma de pagamento
                    <select
                      value={method?.id ?? ''}
                      onChange={e => {
                        setMethodId(e.target.value);
                        setPresented('');
                        setFee('');
                        setSettlement('pending');
                        setSettledOn('');
                      }}
                    >
                      {!method && (
                        <option value="">
                          {!methods.length
                            ? 'Configure uma forma ativa para esta unidade'
                            : 'Selecione a forma de pagamento'}
                        </option>
                      )}
                      {methods.map(m => (
                        <option key={m.id} value={m.id}>
                          {m.type === 'pix' ||
                          m.type === 'boleto' ||
                          m.type === 'card'
                            ? `${manualReceiptMethods[m.type]} · `
                            : ''}
                          {m.name} ·{' '}
                          {
                            configuration?.accounts.find(
                              a => a.id === m.destination_account_id,
                            )?.name
                          }
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="team-field">
                    Confirmação do pagamento
                    <select
                      value={status}
                      onChange={e =>
                        setStatus(e.target.value as typeof status)
                      }
                    >
                      <option value="confirmed">Confirmado manualmente</option>
                      <option value="pending">Pendente de confirmação</option>
                    </select>
                  </label>

                  {method?.type === 'cash' && (
                    <label className="team-field">
                      Valor apresentado (R$)
                      <input
                        inputMode="decimal"
                        maxLength={14}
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
                          maxLength={14}
                          value={fee}
                          onChange={e => setFee(e.target.value)}
                        />
                      </label>
                      <label className="team-field">
                        Liquidação do cartão
                        <select
                          value={settlement}
                          onChange={e =>
                            setSettlement(e.target.value as typeof settlement)
                          }
                        >
                          <option value="pending">
                            Pendente de liquidação
                          </option>
                          <option value="settled">
                            Liquidado manualmente
                          </option>
                        </select>
                      </label>
                      {settlement === 'settled' && (
                        <label className="team-field">
                          Data de liquidação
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

                <dl
                  className="cash-totals cash-payment-totals"
                  aria-label="Resumo do recebimento"
                >
                  <div>
                    <dt>
                      {method?.type === 'card'
                        ? 'Valor bruto'
                        : 'Valor aplicado'}
                    </dt>
                    <dd>{totalValid ? cashMoney(total) : 'Confira os valores'}</dd>
                  </div>
                  {method?.type === 'cash' && (
                    <>
                      <div>
                        <dt>Valor apresentado</dt>
                        <dd>
                          {presentedCents === null
                            ? 'Informe o valor'
                            : cashMoney(presentedCents)}
                        </dd>
                      </div>
                      <div>
                        <dt>Troco</dt>
                        <dd>
                          {totalValid &&
                          presentedCents !== null &&
                          presentedCents >= total
                            ? cashMoney(presentedCents - total)
                            : 'Confira os valores'}
                        </dd>
                      </div>
                    </>
                  )}
                  {method?.type === 'card' && (
                    <>
                      <div>
                        <dt>Taxa</dt>
                        <dd>
                          {feeCents === null
                            ? 'Informe a taxa'
                            : cashMoney(feeCents)}
                        </dd>
                      </div>
                      <div>
                        <dt>Valor líquido</dt>
                        <dd>
                          {totalValid &&
                          feeCents !== null &&
                          feeCents <= total
                            ? cashMoney(total - feeCents)
                            : 'Confira os valores'}
                        </dd>
                      </div>
                    </>
                  )}
                </dl>

                <p className="customer-note">
                  {status === 'pending'
                    ? 'A pendência não reserva saldo, não quita cobranças e não entra nos recebimentos confirmados.'
                    : 'Confirme somente após conferir o pagamento recebido.'}{' '}
                  {method?.type === 'cash'
                    ? 'Somente o valor aplicado entra no saldo em espécie.'
                    : method?.type === 'card'
                      ? 'A taxa é um custo separado e não reduz o valor pago na cobrança. Liquidação conferida manualmente.'
                      : 'PIX e transferências externas: confirme o crédito real na conta de destino e informe o identificador da transação na referência externa.'}{' '}
                  Cortesias autorizadas e revisões marcadas como Correção de
                  documento — sem nova cobrança não exigem lançamento no caixa.
                </p>

                <details className="cash-payment-reference">
                  <summary>
                    Referência externa / comprovante PIX (opcional)
                  </summary>
                  <label className="team-field">
                    Identificador da transação ou referência externa
                    <input
                      value={reference}
                      maxLength={120}
                      placeholder="Ex.: E2E PIX ou NSU"
                      onChange={e => setReference(e.target.value)}
                    />
                  </label>
                </details>
              </>
            ) : (
              <>
                <p className="customer-note">
                  {editor.payment.method_name} ·{' '}
                  {cashMoney(editor.payment.amount_cents)} ·{' '}
                  {paymentNames[editor.payment.status]}
                </p>
                {editor.kind === 'settle' && (
                  <label className="team-field">
                    Data de liquidação
                    <input
                      type="date"
                      value={settledOn}
                      onChange={e => setSettledOn(e.target.value)}
                    />
                  </label>
                )}
                <p className="customer-note">
                  {editor.kind === 'confirm'
                    ? 'Confira o recebimento. Todas as cobranças serão verificadas novamente antes da confirmação.'
                    : editor.kind === 'reject'
                      ? 'Informe a razão da rejeição. O registro pendente permanece no histórico sem aplicar saldo.'
                      : 'Registre a data e a conferência da liquidação efetiva do cartão.'}
                </p>
              </>
            )}

            <label className="team-field cash-evidence">
              Evidência da operação
              <textarea
                value={evidence}
                minLength={5}
                maxLength={500}
                rows={2}
                placeholder="Descreva a conferência realizada"
                onChange={e => setEvidence(e.target.value)}
              />
            </label>
          </fieldset>

          {validation && (
            <p className="form-feedback error" role="alert">
              {validation}
            </p>
          )}

          <div className="account-actions">
            {(editor.kind !== 'record' ||
              status === 'pending' ||
              canDirectManualPayment) && (
              <button
                className="cash-btn-primary"
                disabled={
                  locked || (editor.kind === 'record' && chargeReading)
                }
              >
                {editor.kind === 'record'
                  ? status === 'pending'
                    ? 'Registrar pendência'
                    : 'Confirmar recebimento'
                  : actionTitle}
              </button>
            )}
            {editor.kind === 'record' &&
              status === 'confirmed' &&
              !canDirectManualPayment && (
                <button
                  type="button"
                  className="cash-btn-primary"
                  disabled={
                    locked ||
                    chargeReading ||
                    allocations.length !== 1 ||
                    !method ||
                    !totalValid
                  }
                  onClick={() => {
                    if (method?.type === 'card' && !cardDetails) {
                      setValidation(
                        'Informe a taxa e confira a data de liquidação do cartão.',
                      );
                      return;
                    }
                    setValidation('');
                    setRequestingApproval(true);
                  }}
                >
                  Solicitar autorização
                </button>
              )}
            <button
              type="button"
              className="cash-btn-outline"
              disabled={locked}
              onClick={() => {
                clearEditor(true);
                setError(undefined);
              }}
            >
              Cancelar
            </button>
          </div>

          {editor.kind === 'record' &&
            status === 'confirmed' &&
            !canDirectManualPayment && (
              <p className="customer-note">
                Seu perfil exige autorização de um administrador ou super
                administrador do escritório para confirmar pagamentos manuais.
                Selecione uma cobrança, escolha a forma de pagamento e clique em
                Solicitar autorização.
              </p>
            )}
        </form>
      )}

      {editor?.kind === 'record' &&
        requestingApproval &&
        allocations.length === 1 &&
        method &&
        totalValid && (
          <ManualPaymentApprovalForm
            office={office}
            chargeId={allocations[0].charge.id}
            chargeVersion={allocations[0].charge.version}
            requestId={allocations[0].charge.request_id}
            protocol={allocations[0].charge.protocol}
            sessionId={s.id}
            unitId={s.unit_id}
            unitName={
              configuration?.units.find(u => u.id === s.unit_id)?.name
            }
            destinationAccountId={method.destination_account_id}
            destinationAccountName={
              configuration?.accounts.find(
                a => a.id === method.destination_account_id,
              )?.name
            }
            paymentMethodId={method.id}
            paymentMethodName={method.name}
            amountCents={cashAmountToCents(allocations[0].amount)!}
            cardDetails={cardDetails}
            initialExternalReference={reference}
            initialJustification={evidence}
            disabled={locked}
            onSubmitted={() => {
              clearEditor(true);
              setFeedback(
                'Solicitação de autorização de pagamento manual enviada ao aprovador selecionado.',
              );
            }}
            onCancel={() => setRequestingApproval(false)}
          />
        )}

      {!editor && s.status === 'closed' && hasAuthority && (
        <p className="customer-note">
          Caixa fechado: novos recebimentos e confirmações estão bloqueados.
          Pendências podem ser rejeitadas e cartões confirmados podem ter sua
          liquidação registrada.
        </p>
      )}

      {!editor && historyError && (
        <p className="form-feedback error" role="alert">
          {historyError.message}
        </p>
      )}

      {!editor && !!history.destinations?.length && (
        <section
          className="cash-payment-destinations"
          aria-label="Totais por destino"
        >
          <h4>Totais por destino</h4>
          <p className="customer-note">
            Toda a sessão · recebimentos confirmados e devoluções.
          </p>
          <ul>
            {history.destinations.map((destination, index) => (
              <li
                key={`${destination.account_name}:${destination.payment_type}:${index}`}
              >
                <strong>
                  {destination.account_name} ·{' '}
                  {methodNames[destination.payment_type]}
                </strong>
                <dl className="cash-totals cash-destination-totals">
                  <div>
                    <dt>Recebido bruto</dt>
                    <dd>{cashMoney(destination.received_cents)}</dd>
                  </div>
                  <div>
                    <dt>Devolvido</dt>
                    <dd>{cashMoney(destination.returned_cents)}</dd>
                  </div>
                  <div>
                    <dt>Taxas</dt>
                    <dd>{knownMoney(destination.fee_cents)}</dd>
                  </div>
                  <div>
                    <dt>Após taxas e devoluções</dt>
                    <dd>{knownMoney(destination.net_cents)}</dd>
                  </div>
                  {destination.payment_type === 'card' && (
                    <div>
                      <dt>Liquidado</dt>
                      <dd>{knownMoney(destination.settled_cents)}</dd>
                    </div>
                  )}
                </dl>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!editor &&
        historyReady &&
        (!history.items.length ? (
          <p className="team-empty">Nenhum pagamento registrado neste caixa.</p>
        ) : (
          <ul
            className="cash-payment-history"
            aria-label="Histórico de pagamentos"
            onScroll={handleHistoryScroll}
          >
            {history.items.map(payment => (
              <li key={payment.id}>
                <div className="cash-session-heading">
                  <strong>
                    {payment.method_name} · {cashMoney(payment.amount_cents)}
                  </strong>
                  <span
                    className={`cash-payment-status cash-payment-${payment.status}`}
                  >
                    {paymentNames[payment.status]}
                  </span>
                </div>
                <p className="customer-note">
                  {new Date(payment.created_at).toLocaleString('pt-BR')} ·{' '}
                  {payment.account_name}
                  {payment.legacy && ' · Registro anterior'}
                </p>
                <ul className="cash-payment-allocation-summary">
                  {payment.allocations.map(a => (
                    <li key={a.id ?? a.charge_id}>
                      {a.protocol} · Original {cashMoney(a.amount_cents)}
                      {a.reversed_cents !== undefined &&
                        ` · Estornado ${cashMoney(a.reversed_cents)}`}
                      {a.refunded_cents !== undefined &&
                        ` · Devolvido ${cashMoney(a.refunded_cents)}`}
                      {a.pending_refund_cents !== undefined &&
                        ` · Devolução pendente ${cashMoney(a.pending_refund_cents)}`}
                    </li>
                  ))}
                </ul>
                {(payment.reversed_cents !== undefined ||
                  payment.refunded_cents !== undefined ||
                  payment.pending_refund_cents !== undefined) && (
                  <dl
                    className="cash-totals cash-payment-corrections"
                    aria-label="Estornos e devoluções do pagamento"
                  >
                    {payment.reversed_cents !== undefined && (
                      <div>
                        <dt>Estornado da quitação</dt>
                        <dd>{cashMoney(payment.reversed_cents)}</dd>
                      </div>
                    )}
                    {payment.refunded_cents !== undefined && (
                      <div>
                        <dt>Devolvido efetivamente</dt>
                        <dd>{cashMoney(payment.refunded_cents)}</dd>
                      </div>
                    )}
                    {payment.pending_refund_cents !== undefined && (
                      <div>
                        <dt>Devolução pendente</dt>
                        <dd>{cashMoney(payment.pending_refund_cents)}</dd>
                      </div>
                    )}
                  </dl>
                )}
                {payment.status === 'pending' && (
                  <p className="customer-note">
                    Sem efeito nos saldos até a confirmação.
                  </p>
                )}
                {payment.payment_type === 'cash' && (
                  <dl className="cash-totals cash-payment-totals">
                    <div>
                      <dt>Aplicado no recebimento original</dt>
                      <dd>{cashMoney(payment.amount_cents)}</dd>
                    </div>
                    <div>
                      <dt>Apresentado</dt>
                      <dd>{knownMoney(payment.presented_cents)}</dd>
                    </div>
                    <div>
                      <dt>Troco</dt>
                      <dd>{knownMoney(payment.change_cents)}</dd>
                    </div>
                  </dl>
                )}
                {payment.payment_type === 'card' && (
                  <>
                    <dl className="cash-totals cash-payment-totals">
                      <div>
                        <dt>Bruto</dt>
                        <dd>{cashMoney(payment.amount_cents)}</dd>
                      </div>
                      <div>
                        <dt>Taxa</dt>
                        <dd>{knownMoney(payment.fee_cents)}</dd>
                      </div>
                      <div>
                        <dt>Líquido</dt>
                        <dd>{knownMoney(payment.net_cents)}</dd>
                      </div>
                    </dl>
                    <p className="customer-note">
                      {payment.settlement === 'settled'
                        ? `Liquidado em ${
                            payment.settled_on
                              ? dateLabel(payment.settled_on)
                              : 'data sem informação'
                          }`
                        : payment.settlement === 'pending'
                          ? 'Pendente de liquidação'
                          : 'Liquidação: sem informação'}
                    </p>
                  </>
                )}
                <details className="cash-payment-reference">
                  <summary>Detalhes do pagamento</summary>
                  <p>Referência lógica: {payment.reference}</p>
                  <p>Evidência: {payment.evidence ?? 'Sem informação'}</p>
                  {payment.external_reference && (
                    <p>Referência externa: {payment.external_reference}</p>
                  )}
                  <p>Registro de controle interno, sem emissão de nota fiscal.</p>
                  {context?.permissions.includes('receipts.read') &&
                    ['confirmed', 'partially_reversed', 'reversed'].includes(
                      payment.status,
                    ) && (
                      <button
                        type="button"
                        className="team-text-button"
                        disabled={locked}
                        onClick={() => {
                          setReceiptPayment(payment.id);
                          onEditing(true);
                        }}
                      >
                        Abrir recibo
                      </button>
                    )}
                </details>
                {!editor && hasAuthority && (
                  <div className="account-actions">
                    {payment.status === 'pending' && (
                      <>
                        {canRecord && canDirectManualPayment && (
                          <button
                            type="button"
                            className="team-text-button"
                            disabled={locked}
                            onClick={() => start({ kind: 'confirm', payment })}
                          >
                            Confirmar pagamento
                          </button>
                        )}
                        <button
                          type="button"
                          className="team-text-button"
                          disabled={locked}
                          onClick={() => start({ kind: 'reject', payment })}
                        >
                          Rejeitar pagamento
                        </button>
                      </>
                    )}
                    {payment.payment_type === 'card' &&
                      payment.settlement === 'pending' &&
                      ['confirmed', 'partially_reversed', 'reversed'].includes(
                        payment.status,
                      ) && (
                        <button
                          type="button"
                          className="team-text-button"
                          disabled={locked}
                          onClick={() => start({ kind: 'settle', payment })}
                        >
                          Registrar liquidação
                        </button>
                      )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
