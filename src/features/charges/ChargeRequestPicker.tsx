import { useCallback, useEffect, useRef, useState, type UIEvent } from 'react';
import { CrossLink } from '../operation/CrossLink';
import { Search } from 'lucide-react';
import {
  requestStatusLabels,
  requestStatuses,
  type RequestFilterStatus,
  type RequestPage,
} from '../../../shared/requests';
import { paths } from '../../app/routes';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
  formatCashCount,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from '../cash/cashListModel';
import {
  requestsApi,
  requestsError,
  type RequestsError,
} from '../requests/api';

type PickerState = {
  page: RequestPage;
  loadedPage: number;
  lastBatchSize: number;
};

export function ChargeRequestPicker({
  office,
  busy,
  onSelect,
  onFailure,
}: {
  office: string;
  size?: number;
  busy: boolean;
  onSelect: (id: string) => void;
  onFailure: (error: RequestsError) => void;
}) {
  const [filter, setFilter] = useState<RequestFilterStatus>('');
  const [status, setStatus] = useState<RequestFilterStatus>('');
  const [query, setQuery] = useState('');
  const [input, setInput] = useState('');
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<PickerState>();
  const [error, setError] = useState<RequestsError>();
  const [pending, setPending] = useState(false);

  const alive = useRef(true);
  const readAbort = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const readSeq = useRef(0);

  const data = state?.page;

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
    setPending(true);
    setError(undefined);

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        requestsApi.search(
          office,
          query,
          'queue',
          status,
          targetPage,
          CASH_LIST_BATCH_SIZE,
          signal,
        ),
      getItems: page => page.items,
      getTotal: page => page.total,
      getKey: item => item.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: controller.signal,
      isFatalError: cause => {
        const st = requestsError(cause).status;
        return st === 401 || st === 403;
      },
      onProgress: progress => {
        if (!controller.signal.aborted && alive.current && seq === readSeq.current) {
          setState({
            page: {
              ...progress.firstPage,
              items: progress.items,
              total: progress.total,
              page: 1,
            },
            loadedPage: progress.loadedPage,
            lastBatchSize: progress.lastBatchSize,
          });
        }
      },
    })
      .then(result => {
        if (!controller.signal.aborted && alive.current && seq === readSeq.current) {
          setState({
            page: {
              ...result.firstPage,
              items: result.items,
              total: result.total,
              page: 1,
            },
            loadedPage: result.loadedPage,
            lastBatchSize: result.lastBatchSize,
          });
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && alive.current && seq === readSeq.current) {
          const e = requestsError(cause);
          setError(e);
          if (e.status === 401 || e.status === 403) onFailure(e);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && alive.current && seq === readSeq.current) {
          setPending(false);
        }
      });

    return () => controller.abort();
  }, [office, query, status, revision, onFailure]);

  const loadMore = useCallback(async () => {
    if (!state || loadingMoreRef.current) return;
    if (
      !shouldLoadMoreCashPages({
        loadedCount: state.page.items.length,
        total: state.page.total,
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
      const next = await requestsApi.search(
        office,
        query,
        'queue',
        status,
        nextPage,
        CASH_LIST_BATCH_SIZE,
        signal ?? new AbortController().signal,
      );
      if (signal?.aborted || !alive.current || seq !== readSeq.current) return;
      setState(prev => {
        if (!prev) return prev;
        return {
          page: {
            ...prev.page,
            items: mergeItemsByKey(prev.page.items, next.items, item => item.id),
            total: next.total,
            page: 1,
          },
          loadedPage: nextPage,
          lastBatchSize: next.items.length,
        };
      });
    } catch {
      // Preserve loaded items on transient load-more failure
    } finally {
      loadingMoreRef.current = false;
    }
  }, [state, office, query, status]);

  const handleScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMore();
      }
    },
    [loadMore],
  );

  return (
    <section
      className="charges-picker-section"
      aria-label="Selecionar atendimento"
    >
      <form
        className="team-filters operation-filters cash-panel-card charges-filter-card"
        onSubmit={e => {
          e.preventDefault();
          setQuery(input.trim());
          setStatus(filter);
          setRevision(n => n + 1);
        }}
      >
        <label className="team-field">
          Buscar solicitação
          <input
            type="search"
            maxLength={120}
            value={input}
            disabled={busy}
            onChange={e => setInput(e.target.value)}
          />
        </label>
        <label className="team-field">
          Status da solicitação
          <select
            value={filter}
            disabled={busy}
            onChange={e => setFilter(e.target.value as RequestFilterStatus)}
          >
            <option value="">Todos</option>
            {requestStatuses.map(s => (
              <option key={s} value={s}>
                {requestStatusLabels[s]}
              </option>
            ))}
          </select>
        </label>
        <button className="cash-btn-outline" disabled={busy}>
          <Search size={17} aria-hidden="true" />
          <span>Buscar</span>
        </button>
      </form>

      {error && (
        <p role="alert" className="form-feedback error">
          {error.message}
        </p>
      )}

      {data && (
        <div className="cash-panel-card charges-picker-list-card">
          <div className="team-section-heading">
            <h3>Solicitações disponíveis</h3>
            <span className="cash-sessions-count">
              {formatCashCount(data.total, 'solicitação', 'solicitações')}
            </span>
          </div>
          {!data.items.length ? (
            <p className="customer-note">
              Nenhuma solicitação disponível. Abra um atendimento ou ajuste a
              busca.{' '}
              <CrossLink to={paths.requests} state={{ office_id: office }}>
                Ir para solicitações
              </CrossLink>
            </p>
          ) : (
            <ul className="request-option-list" onScroll={handleScroll}>
              {data.items.map(r => (
                <li key={r.id}>
                  <span>
                    <strong>{r.protocol}</strong> · {r.title}
                  </span>
                  <button
                    className="cash-btn-outline is-compact"
                    disabled={busy || pending}
                    aria-label={`Escolher solicitação ${r.protocol}`}
                    onClick={() => onSelect(r.id)}
                  >
                    Escolher
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
