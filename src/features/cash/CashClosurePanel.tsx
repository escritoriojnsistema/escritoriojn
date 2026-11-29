import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { cashAmountToCents } from '../../../shared/cash';
import type {
  ClosureGroup,
  ClosureOperation,
  ClosureRecord,
  ClosureState,
} from '../../../shared/closures';
import { validClosureOperation } from '../../../shared/closures';
import type { FinanceStatement } from '../../../shared/finance';
import { cashApi, cashError, type CashError } from './api';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from './cashListModel';
import { cashMoney } from './CashSessions';

export type ClosureMode = 'reconcile' | 'close' | 'view' | 'adjust';

const names = {
  cash: 'Espécie',
  pix: 'PIX',
  card: 'Cartão (bruto)',
  transfer: 'Transferências e despesas',
  boleto: 'Boleto manual',
};

const kinds = {
  reconcile: 'Conciliação',
  close: 'Fechamento',
  adjust: 'Ajuste de conferência',
};

const money = (v: number | null) => (v === null ? 'Não informado' : cashMoney(v));

function counted(value: string, g: ClosureGroup) {
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const n = cashAmountToCents(negative ? trimmed.slice(1) : trimmed);
  return n === null || (negative && g.payment_type === 'cash')
    ? null
    : negative
      ? -n
      : n;
}

type Props = {
  office: string;
  statement: FinanceStatement;
  initialMode: ClosureMode;
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  onChanged: (value: FinanceStatement) => void;
  onRefresh: () => void;
  onUnavailable: (error: CashError) => void;
};

type ClosureAccumulated = {
  state: ClosureState;
  loadedRecordPage: number;
  lastRecordBatch: number;
  loadedSourcePage: number;
  lastSourceBatch: number;
};

export function CashClosurePanel({
  office,
  statement,
  initialMode,
  onBack,
  onBusy,
  onChanged,
  onRefresh,
  onUnavailable,
}: Props) {
  const [acc, setAcc] = useState<ClosureAccumulated>();
  const [mode, setMode] = useState<ClosureMode>(initialMode);
  const [selected, setSelected] = useState<ClosureRecord>();
  const [reviewing, setReviewing] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [error, setError] = useState<CashError>();
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [revision, setRevision] = useState(0);

  const alive = useRef(true);
  const read = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const loadingMoreRecordsRef = useRef(false);
  const loadingMoreSourcesRef = useRef(false);
  const readSeq = useRef(0);
  const attempt = useRef<
    { signature: string; operation: ClosureOperation } | undefined
  >(undefined);
  const heading = useRef<HTMLHeadingElement>(null);

  const data = acc?.state;

  useEffect(() => {
    heading.current?.focus();
    alive.current = true;
    return () => {
      alive.current = false;
      read.current?.abort();
      mutation.current?.abort();
      onBusy(false);
    };
  }, [onBusy]);

  useEffect(() => {
    const c = new AbortController();
    read.current = c;
    loadingMoreRecordsRef.current = false;
    loadingMoreSourcesRef.current = false;
    const seq = ++readSeq.current;
    setReading(true);

    async function loadAll() {
      const first = await cashApi.closureState(
        office,
        statement.session.id,
        1,
        1,
        c.signal,
      );
      if (c.signal.aborted || !alive.current || seq !== readSeq.current) return;

      let records = mergeItemsByKey([], first.records, item => item.id);
      let sources = mergeItemsByKey([], first.sources, item => item.id);
      let total = first.total;
      let sourcesTotal = first.sources_total;
      let loadedRecordPage = 1;
      let lastRecordBatch = first.records.length;
      let loadedSourcePage = 1;
      let lastSourceBatch = first.sources.length;

      const publish = () => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setAcc({
            state: {
              ...first,
              records,
              sources,
              total,
              sources_total: sourcesTotal,
            },
            loadedRecordPage,
            lastRecordBatch,
            loadedSourcePage,
            lastSourceBatch,
          });
          setError(undefined);
        }
      };

      publish();

      while (
        !c.signal.aborted &&
        (shouldLoadMoreCashPages({
          loadedCount: records.length,
          total,
          lastBatchSize: lastRecordBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        }) ||
          shouldLoadMoreCashPages({
            loadedCount: sources.length,
            total: sourcesTotal,
            lastBatchSize: lastSourceBatch,
            pageSize: CASH_LIST_BATCH_SIZE,
            maxItems: CASH_LIST_AUTO_LOAD_CAP,
          }))
      ) {
        const wantRecords = shouldLoadMoreCashPages({
          loadedCount: records.length,
          total,
          lastBatchSize: lastRecordBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        });
        const wantSources = shouldLoadMoreCashPages({
          loadedCount: sources.length,
          total: sourcesTotal,
          lastBatchSize: lastSourceBatch,
          pageSize: CASH_LIST_BATCH_SIZE,
          maxItems: CASH_LIST_AUTO_LOAD_CAP,
        });
        const nextRecordPage = wantRecords
          ? loadedRecordPage + 1
          : loadedRecordPage;
        const nextSourcePage = wantSources
          ? loadedSourcePage + 1
          : loadedSourcePage;
        try {
          const next = await cashApi.closureState(
            office,
            statement.session.id,
            nextRecordPage,
            nextSourcePage,
            c.signal,
          );
          if (c.signal.aborted || !alive.current || seq !== readSeq.current) {
            return;
          }
          let progressed = false;
          if (wantRecords) {
            const before = records.length;
            records = mergeItemsByKey(records, next.records, item => item.id);
            total = next.total;
            loadedRecordPage = nextRecordPage;
            lastRecordBatch = next.records.length;
            if (records.length > before) progressed = true;
          }
          if (wantSources) {
            const before = sources.length;
            sources = mergeItemsByKey(sources, next.sources, item => item.id);
            sourcesTotal = next.sources_total;
            loadedSourcePage = nextSourcePage;
            lastSourceBatch = next.sources.length;
            if (sources.length > before) progressed = true;
          }
          publish();
          if (!progressed) break;
        } catch (cause) {
          if (c.signal.aborted) return;
          const e = cashError(cause);
          if ([401, 403, 404].includes(e.status)) throw cause;
          break;
        }
      }
    }

    void loadAll()
      .catch(cause => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          const e = cashError(cause);
          setError(e);
          if ([401, 403, 404].includes(e.status)) onUnavailable(e);
        }
      })
      .finally(() => {
        if (!c.signal.aborted && alive.current && seq === readSeq.current) {
          setReading(false);
        }
      });

    return () => c.abort();
  }, [office, statement.session.id, revision, onUnavailable]);

  const loadMoreRecords = useCallback(async () => {
    if (!acc || mutation.current || loadingMoreRecordsRef.current) return;
    if (
      !shouldLoadMoreCashPages({
        loadedCount: acc.state.records.length,
        total: acc.state.total,
        lastBatchSize: acc.lastRecordBatch,
        pageSize: CASH_LIST_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreRecordsRef.current = true;
    const seq = readSeq.current;
    const nextPage = acc.loadedRecordPage + 1;
    const signal = read.current?.signal;
    try {
      const next = await cashApi.closureState(
        office,
        statement.session.id,
        nextPage,
        1,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setAcc(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          state: {
            ...prev.state,
            records: mergeItemsByKey(
              prev.state.records,
              next.records,
              item => item.id,
            ),
            total: next.total,
          },
          loadedRecordPage: nextPage,
          lastRecordBatch: next.records.length,
        };
      });
    } catch {
      // Keep already loaded records intact on transient error
    } finally {
      loadingMoreRecordsRef.current = false;
    }
  }, [acc, office, statement.session.id]);

  const loadMoreSources = useCallback(async () => {
    if (!acc || mutation.current || loadingMoreSourcesRef.current) return;
    if (
      !shouldLoadMoreCashPages({
        loadedCount: acc.state.sources.length,
        total: acc.state.sources_total,
        lastBatchSize: acc.lastSourceBatch,
        pageSize: CASH_LIST_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreSourcesRef.current = true;
    const seq = readSeq.current;
    const nextSourcePage = acc.loadedSourcePage + 1;
    const signal = read.current?.signal;
    try {
      const next = await cashApi.closureState(
        office,
        statement.session.id,
        1,
        nextSourcePage,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setAcc(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          state: {
            ...prev.state,
            sources: mergeItemsByKey(
              prev.state.sources,
              next.sources,
              item => item.id,
            ),
            sources_total: next.sources_total,
          },
          loadedSourcePage: nextSourcePage,
          lastSourceBatch: next.sources.length,
        };
      });
    } catch {
      // Keep already loaded sources intact on transient error
    } finally {
      loadingMoreSourcesRef.current = false;
    }
  }, [acc, office, statement.session.id]);

  const handleRecordsScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMoreRecords();
      }
    },
    [loadMoreRecords],
  );

  const handleSourcesScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMoreSources();
      }
    },
    [loadMoreSources],
  );

  function reset() {
    setCounts({});
    setReason('');
    setReviewing(false);
    attempt.current = undefined;
    setFeedback('');
    setError(undefined);
  }

  useEffect(() => {
    reset();
    setSelected(undefined);
    setMode(initialMode);
  }, [initialMode]);

  const locked = busy || reading;
  const lines = mode === 'adjust' ? selected?.groups : data?.groups;
  const editing =
    (mode === 'close' ||
      mode === 'reconcile' ||
      (mode === 'adjust' && !!selected)) &&
    !reviewing;
  const mayRecord =
    data?.can_record &&
    statement.session.is_self &&
    statement.session.status === 'open';
  const mayAdjust = data?.can_adjust && mayRecord;
  const allowed = reviewing
    ? selected?.can_review
    : mode === 'adjust'
      ? mayAdjust
      : mayRecord;
  const complete =
    !!lines && lines.every(g => counted(counts[g.key] ?? '', g) !== null);
  const differences =
    lines?.map(g => {
      const n = counted(counts[g.key] ?? '', g);
      return n === null ? null : n - g.expected_cents;
    }) ?? [];
  const diffCount = differences.filter(d => d !== null && d !== 0).length;
  const absolute = differences.reduce<number>(
    (n, d) => n + Math.abs(d ?? 0),
    0,
  );

  async function selectSource(id: string) {
    if (locked) return;
    const c = new AbortController();
    read.current?.abort();
    read.current = c;
    setReading(true);
    setError(undefined);
    reset();
    try {
      const value = await cashApi.closureRecord(office, id, c.signal);
      if (!c.signal.aborted) setSelected(value);
    } catch (cause) {
      if (!c.signal.aborted) {
        const e = cashError(cause);
        setError(e);
        if ([401, 403, 404].includes(e.status)) onUnavailable(e);
      }
    } finally {
      if (!c.signal.aborted) setReading(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || mutation.current || !data || !allowed) return;
    const common = {
      session_id: statement.session.id,
      expected_version: data.session_version,
      idempotency_key: crypto.randomUUID(),
      reason: reason.trim(),
    };
    const op: ClosureOperation =
      reviewing && selected
        ? {
            ...common,
            kind: 'review',
            record_id: selected.id,
            expected_record_version: 1,
            decision,
          }
        : mode === 'adjust' && selected
          ? {
              ...common,
              kind: 'adjust',
              source_id: selected.id,
              counts: lines!.map(g => ({
                key: g.key,
                counted_cents: counted(counts[g.key] ?? '', g)!,
              })),
            }
          : {
              ...common,
              kind: mode === 'reconcile' ? 'reconcile' : 'close',
              counts: (lines ?? []).map(g => ({
                key: g.key,
                counted_cents: counted(counts[g.key] ?? '', g)!,
              })),
            };
    if (!validClosureOperation(op) || (!reviewing && !complete)) {
      setFeedback(
        'Confira todos os meios e informe uma justificativa de cinco a 500 caracteres.',
      );
      return;
    }
    const { idempotency_key: _, ...payload } = op;
    const signature = JSON.stringify(payload);
    if (attempt.current?.signature !== signature) {
      attempt.current = { signature, operation: op };
    }
    const c = new AbortController();
    mutation.current = c;
    read.current?.abort();
    setReading(false);
    setBusy(true);
    onBusy(true);
    setError(undefined);
    setFeedback('');

    try {
      const result = await cashApi.closureOperate(
        office,
        attempt.current.operation,
        c.signal,
      );
      if (!c.signal.aborted) {
        const exists = data.records.some(r => r.id === result.record.id);
        setAcc(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            state: {
              ...prev.state,
              session_version: result.statement.session.version,
              status: result.statement.session.status,
              can_record:
                result.statement.session.status === 'open' &&
                prev.state.can_record,
              can_adjust:
                result.statement.session.status === 'open' &&
                prev.state.can_adjust,
              records: [
                result.record,
                ...prev.state.records.filter(r => r.id !== result.record.id),
              ],
              total: prev.state.total + (exists ? 0 : 1),
            },
          };
        });
        reset();
        setMode('view');
        setSelected(result.record);
        onChanged(result.statement);
      }
    } catch (cause) {
      if (!c.signal.aborted) {
        const e = cashError(cause);
        setError(e);
        if ([401, 403, 404].includes(e.status)) onUnavailable(e);
        else if (e.status === 409) {
          reset();
          setSelected(undefined);
          setAcc(undefined);
          setRevision(n => n + 1);
          onRefresh();
          setFeedback(
            'O caixa mudou. Faça uma nova conferência dos valores oficiais.',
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

  const title = reviewing
    ? 'Revisar divergência'
    : mode === 'close'
      ? 'Conferir e fechar caixa'
      : mode === 'reconcile'
        ? 'Conferir meios do caixa'
        : mode === 'adjust'
          ? 'Ajustar conferência anterior'
          : 'Conferências do caixa';

  return (
    <section
      className="cash-closure-panel cash-panel-card"
      aria-label="Conferência e fechamento"
    >
      <div className="team-section-heading">
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {title}
          </h2>
          <p className="customer-note">
            {statement.session.unit_name} ·{' '}
            {statement.session.status === 'open'
              ? 'Caixa aberto'
              : 'Caixa fechado'}
          </p>
        </div>
        <button
          data-operation-local-return
          type="button"
          className="cash-btn-outline is-compact"
          disabled={busy}
          onClick={onBack}
        >
          Voltar ao extrato
        </button>
      </div>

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

      {!data && (
        <div className="account-actions">
          <button
            className="cash-btn-outline"
            type="button"
            disabled={locked}
            onClick={() => setRevision(n => n + 1)}
          >
            Atualizar conferência
          </button>
        </div>
      )}

      {data && mode === 'adjust' && !selected && (
        <>
          <div className="team-section-heading">
            <p className="customer-note">
              Selecione um fechamento seu da mesma unidade. O ajuste fica nesta
              nova sessão e conserva o fechamento original, sem movimentar
              dinheiro.
            </p>
            <span className="cash-sessions-count">
              {formatCashCount(data.sources_total, 'fechamento', 'fechamentos')}
            </span>
          </div>
          {!data.sources.length ? (
            <p className="team-empty">
              Nenhum fechamento desta etapa disponível para ajuste.
            </p>
          ) : (
            <ul
              className="closure-history"
              aria-label="Fechamentos para ajuste"
              onScroll={handleSourcesScroll}
            >
              {data.sources.map(src => (
                <li key={src.id}>
                  <div>
                    <strong>
                      {new Date(src.created_at).toLocaleString('pt-BR')}
                    </strong>
                    <p className="customer-note">
                      {src.actor_name} · Diferenças absolutas{' '}
                      {cashMoney(src.absolute_difference_cents)}
                    </p>
                  </div>
                  <button
                    className="cash-btn-outline is-compact"
                    type="button"
                    disabled={locked || !mayAdjust}
                    onClick={() => void selectSource(src.id)}
                  >
                    Selecionar fechamento anterior
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {data && editing && lines && (
        <form className="cash-closure-editor" onSubmit={submit} noValidate>
          <fieldset disabled={locked || !allowed}>
            <div className="closure-fields">
              {lines.map(g => {
                const n = counted(counts[g.key] ?? '', g);
                const difference = n === null ? null : n - g.expected_cents;
                return (
                  <div className="closure-row" key={g.key}>
                    <div>
                      <strong>{names[g.payment_type]}</strong>
                      <span>{g.account_name}</span>
                      <small>
                        Esperado {cashMoney(g.expected_cents)} · Diferença{' '}
                        {difference === null ? '—' : cashMoney(difference)}
                      </small>
                    </div>
                    <label className="team-field">
                      <span className="sr-only">
                        Conferido · {names[g.payment_type]} · {g.account_name}{' '}
                        (R$)
                      </span>
                      <span aria-hidden="true">Conferido (R$)</span>
                      <input
                        inputMode="decimal"
                        maxLength={17}
                        value={counts[g.key] ?? ''}
                        onChange={e =>
                          setCounts(v => ({ ...v, [g.key]: e.target.value }))
                        }
                      />
                    </label>
                    {g.payment_type === 'card' && (
                      <details className="closure-card">
                        <summary>Taxa e liquidação do cartão</summary>
                        <p className="customer-note">
                          Bruto {cashMoney(g.received_cents)} · Devoluções{' '}
                          {cashMoney(g.returned_cents)} · Taxa{' '}
                          {money(g.fee_cents)} · Líquido após devoluções{' '}
                          {money(g.net_cents)} · Créditos liquidados{' '}
                          {money(g.settled_cents)} · Créditos pendentes{' '}
                          {money(g.pending_cents)}. Confira o bruto; pendência
                          não é saldo bancário.
                        </p>
                      </details>
                    )}
                  </div>
                );
              })}
            </div>
            <label className="team-field closure-reason">
              Justificativa da conferência
              <textarea
                rows={2}
                maxLength={1000}
                value={reason}
                onChange={e => setReason(e.target.value)}
              />
            </label>
          </fieldset>
          <p className="closure-difference" role="status">
            {complete
              ? `${diffCount} meios com diferença · Soma absoluta ${cashMoney(absolute)}`
              : 'Informe o valor conferido de todos os meios.'}
          </p>
          <p className="customer-note">
            {mode === 'adjust'
              ? 'O original permanece imutável. Este ajuste de conferência não altera o saldo.'
              : mode === 'close'
                ? 'A diferença fica registrada. Após confirmar, esta sessão não aceita novos lançamentos.'
                : 'A conferência registra a diferença sem alterar o saldo.'}
          </p>
          <div className="account-actions">
            <button
              className="cash-btn-primary"
              disabled={locked || !allowed}
            >
              {mode === 'close'
                ? 'Confirmar fechamento'
                : mode === 'reconcile'
                  ? 'Registrar conciliação'
                  : 'Registrar ajuste de conferência'}
            </button>
          </div>
        </form>
      )}

      {data && mode === 'view' && !selected && (
        <>
          <div className="team-section-heading">
            <span className="cash-sessions-count">
              {formatCashCount(data.total, 'conferência', 'conferências')}
            </span>
          </div>
          {!data.records.length ? (
            <p className="team-empty">
              Nenhuma conferência desta etapa. Fechamentos anteriores permanecem
              no extrato legado.
            </p>
          ) : (
            <ul
              className="closure-history"
              aria-label="Histórico de conferências"
              onScroll={handleRecordsScroll}
            >
              {data.records.map(r => (
                <li key={r.id}>
                  <div>
                    <strong>
                      {kinds[r.kind]} ·{' '}
                      {new Date(r.created_at).toLocaleString('pt-BR')}
                    </strong>
                    <p className="customer-note">
                      {r.actor_name} ·{' '}
                      {r.has_difference
                        ? `${r.differences_count} meios com diferença · ${cashMoney(r.absolute_difference_cents)}`
                        : 'Sem divergência'}
                      {r.review
                        ? ` · Revisão ${r.review.decision === 'approve' ? 'aprovada' : 'rejeitada'}`
                        : r.has_difference
                          ? ' · Pendente de revisão'
                          : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="cash-btn-outline is-compact"
                    disabled={locked}
                    onClick={() => {
                      reset();
                      setSelected(r);
                    }}
                  >
                    Abrir conferência
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {selected && mode === 'view' && !reviewing && (
        <article className="closure-record">
          <h3>{kinds[selected.kind]}</h3>
          <p className="customer-note">
            {selected.actor_name} ·{' '}
            {new Date(selected.created_at).toLocaleString('pt-BR')} ·{' '}
            {selected.reason}
          </p>
          <p className="closure-difference">
            {selected.review
              ? `Revisão ${selected.review.decision === 'approve' ? 'aprovada' : 'rejeitada'}`
              : selected.has_difference
                ? 'Divergência pendente de revisão'
                : 'Conferência sem divergência'}
          </p>
          <p className="customer-note">
            {selected.differences_count} meios com diferença · Soma absoluta{' '}
            {cashMoney(selected.absolute_difference_cents)}
          </p>
          <ul className="closure-record-lines">
            {selected.groups.map(g => (
              <li key={g.key}>
                <strong>
                  {names[g.payment_type]} · {g.account_name}
                </strong>
                <span>
                  Esperado {cashMoney(g.expected_cents)} · Conferido{' '}
                  {cashMoney(g.counted_cents)} · Diferença{' '}
                  {cashMoney(g.difference_cents)}
                </span>
                {g.payment_type === 'card' && (
                  <small>
                    Taxa {money(g.fee_cents)} · Líquido {money(g.net_cents)} ·
                    Créditos liquidados {money(g.settled_cents)} · Pendentes{' '}
                    {money(g.pending_cents)}
                  </small>
                )}
              </li>
            ))}
          </ul>
          {selected.source_id && (
            <p className="customer-note">
              Fechamento original: {selected.source_id}. Ajuste sem movimentação
              financeira.
            </p>
          )}
          {selected.review && (
            <p className="customer-note">
              {selected.review.actor_name} ·{' '}
              {new Date(selected.review.created_at).toLocaleString('pt-BR')} ·{' '}
              {selected.review.reason}. A decisão conserva todas as diferenças.
            </p>
          )}
          <div className="account-actions">
            {selected.can_review && (
              <button
                type="button"
                className="cash-btn-primary"
                disabled={locked}
                onClick={() => {
                  setReason('');
                  setReviewing(true);
                }}
              >
                Revisar divergência
              </button>
            )}
            <button
              data-operation-local-return
              type="button"
              className="cash-btn-outline"
              disabled={locked}
              onClick={() => {
                reset();
                setSelected(undefined);
              }}
            >
              Voltar às conferências
            </button>
          </div>
        </article>
      )}

      {reviewing && selected && (
        <form className="cash-closure-editor" onSubmit={submit} noValidate>
          <p className="customer-note">
            Soma absoluta {cashMoney(selected.absolute_difference_cents)}. A
            revisão não apaga contagens ou diferenças.
          </p>
          <fieldset disabled={locked}>
            <label className="team-field">
              Decisão da revisão
              <select
                value={decision}
                onChange={e =>
                  setDecision(e.target.value as 'approve' | 'reject')
                }
              >
                <option value="approve">Aprovar justificativa</option>
                <option value="reject">Rejeitar justificativa</option>
              </select>
            </label>
            <label className="team-field closure-reason">
              Justificativa da revisão
              <textarea
                rows={2}
                maxLength={1000}
                value={reason}
                onChange={e => setReason(e.target.value)}
              />
            </label>
          </fieldset>
          <div className="account-actions">
            <button
              className="cash-btn-primary"
              disabled={locked || !selected.can_review}
            >
              Registrar revisão
            </button>
            <button
              type="button"
              className="cash-btn-outline"
              disabled={locked}
              onClick={() => {
                reset();
              }}
            >
              Cancelar revisão
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
