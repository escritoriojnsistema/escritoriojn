import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { CrossLink } from '../operation/CrossLink';
import { Search } from 'lucide-react';
import {
  requestStatusLabels,
  requestStatuses,
  type RequestFilterStatus,
  type RequestSummary,
} from '../../../shared/requests';
import { paths } from '../../app/routes';
import { requestsApi, requestsError, type RequestsError } from '../requests/api';
import {
  CHECKLIST_REQUESTS_BATCH_SIZE,
  SERVICES_AUTO_LOAD_CAP,
  formatChecklistRequestsTotal,
  mergeServicePages,
  shouldLoadMoreServicePages,
} from '../services/servicesListModel';

type AccumulatedRequests = {
  items: RequestSummary[];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
};

export function ChecklistRequestPicker({
  office,
  busy,
  onSelect,
  onFailure,
}: {
  office: string;
  busy: boolean;
  onSelect: (id: string) => void;
  onFailure: (error: RequestsError) => void;
}) {
  const [filter, setFilter] = useState<RequestFilterStatus>('');
  const [status, setStatus] = useState<RequestFilterStatus>('');
  const [query, setQuery] = useState('');
  const [input, setInput] = useState('');
  const [revision, setRevision] = useState(0);
  const [resource, setResource] = useState<{
    key: string;
    data?: AccumulatedRequests;
    error?: RequestsError;
  }>({ key: '' });

  const listController = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const requestIdRef = useRef(0);
  const alive = useRef(true);
  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;

  const listKey = `${office}:${query}:${status}:${revision}`;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      listController.current?.abort();
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(input.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    const controller = new AbortController();
    listController.current?.abort();
    listController.current = controller;
    loadingMoreRef.current = false;
    const requestId = ++requestIdRef.current;

    void (async () => {
      try {
        const first = await requestsApi.search(
          office,
          query,
          'queue',
          status,
          1,
          CHECKLIST_REQUESTS_BATCH_SIZE,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          !alive.current ||
          requestId !== requestIdRef.current
        ) {
          return;
        }
        let accumulated: AccumulatedRequests = {
          items: first.items,
          total: first.total,
          loadedPage: 1,
          lastBatchSize: first.items.length,
        };
        setResource({ key: listKey, data: accumulated });

        while (
          !controller.signal.aborted &&
          alive.current &&
          requestId === requestIdRef.current &&
          shouldLoadMoreServicePages({
            loadedCount: accumulated.items.length,
            total: accumulated.total,
            lastBatchSize: accumulated.lastBatchSize,
            pageSize: CHECKLIST_REQUESTS_BATCH_SIZE,
            maxItems: SERVICES_AUTO_LOAD_CAP,
          })
        ) {
          const nextPage = accumulated.loadedPage + 1;
          try {
            const next = await requestsApi.search(
              office,
              query,
              'queue',
              status,
              nextPage,
              CHECKLIST_REQUESTS_BATCH_SIZE,
              controller.signal,
            );
            if (
              controller.signal.aborted ||
              !alive.current ||
              requestId !== requestIdRef.current
            ) {
              return;
            }
            const merged = mergeServicePages(accumulated.items, next.items);
            const progressed = merged.length > accumulated.items.length;
            accumulated = {
              items: merged,
              total: next.total,
              loadedPage: nextPage,
              lastBatchSize: next.items.length,
            };
            setResource({ key: listKey, data: accumulated });
            if (!progressed) break;
          } catch (cause) {
            if (
              controller.signal.aborted ||
              !alive.current ||
              requestId !== requestIdRef.current
            ) {
              return;
            }
            const failure = requestsError(cause);
            if (failure.status === 401 || failure.status === 403) {
              setResource({ key: listKey, error: failure });
              onFailureRef.current(failure);
            }
            break;
          }
        }
      } catch (cause) {
        if (
          !controller.signal.aborted &&
          alive.current &&
          requestId === requestIdRef.current
        ) {
          const failure = requestsError(cause);
          setResource({ key: listKey, error: failure });
          if (failure.status === 401 || failure.status === 403) {
            onFailureRef.current(failure);
          }
        }
      }
    })();

    return () => controller.abort();
  }, [office, query, status, listKey]);

  const loadMore = useCallback(async () => {
    const current = resource.key === listKey ? resource.data : undefined;
    if (!current || loadingMoreRef.current) return;
    if (
      !shouldLoadMoreServicePages({
        loadedCount: current.items.length,
        total: current.total,
        lastBatchSize: current.lastBatchSize,
        pageSize: CHECKLIST_REQUESTS_BATCH_SIZE,
      })
    ) {
      return;
    }
    loadingMoreRef.current = true;
    const requestId = requestIdRef.current;
    const nextPage = current.loadedPage + 1;
    const signal = listController.current?.signal;
    try {
      const next = await requestsApi.search(
        office,
        query,
        'queue',
        status,
        nextPage,
        CHECKLIST_REQUESTS_BATCH_SIZE,
        signal,
      );
      if (
        signal?.aborted ||
        !alive.current ||
        requestId !== requestIdRef.current
      ) {
        return;
      }
      setResource(prev => {
        if (prev.key !== listKey || !prev.data) return prev;
        return {
          key: listKey,
          data: {
            items: mergeServicePages(prev.data.items, next.items),
            total: next.total,
            loadedPage: nextPage,
            lastBatchSize: next.items.length,
          },
        };
      });
    } catch (cause) {
      if (
        !signal?.aborted &&
        alive.current &&
        requestId === requestIdRef.current
      ) {
        const failure = requestsError(cause);
        if (failure.status === 401 || failure.status === 403) {
          setResource({ key: listKey, error: failure });
          onFailureRef.current(failure);
        }
      }
    } finally {
      loadingMoreRef.current = false;
    }
  }, [resource, listKey, office, query, status]);

  const handleScroll = useCallback(
    (event: UIEvent<HTMLUListElement>) => {
      const el = event.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
        void loadMore();
      }
    },
    [loadMore],
  );

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setQuery(input.trim());
    setStatus(filter);
    setRevision(n => n + 1);
  }

  const data = resource.data;
  const error = resource.error;

  return (
    <section className="checklist-picker" aria-label="Selecionar atendimento">
      <div className="checklist-picker-heading">
        <div>
          <h2>Atendimentos</h2>
          <p>Escolha uma solicitação para aplicar e conferir os checklists.</p>
        </div>
        {data && (
          <span className="checklist-count-pill">
            {data.total} {data.total === 1 ? 'solicitação' : 'solicitações'}
          </span>
        )}
      </div>

      <form className="checklist-picker-filters" onSubmit={handleSubmit}>
        <label className="team-field checklist-picker-search">
          Buscar solicitação
          <input
            type="search"
            autoComplete="off"
            maxLength={120}
            value={input}
            disabled={busy}
            onChange={e => setInput(e.target.value)}
          />
        </label>
        <label className="team-field checklist-picker-status">
          Status da solicitação
          <select
            value={filter}
            disabled={busy}
            onChange={e => {
              const next = e.target.value as RequestFilterStatus;
              setFilter(next);
              setStatus(next);
            }}
          >
            <option value="">Todos</option>
            {requestStatuses.map(s => (
              <option key={s} value={s}>
                {requestStatusLabels[s]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="services-circle-btn checklist-picker-submit"
          disabled={busy}
          aria-label="Buscar"
          title="Buscar"
        >
          <Search size={18} aria-hidden="true" />
        </button>
      </form>

      {error && (
        <p role="alert" className="form-feedback error">
          {error.message}
        </p>
      )}

      {data && (
        <>
          {!data.items.length ? (
            <p className="customer-note checklist-picker-empty">
              Nenhuma solicitação disponível. Abra um atendimento ou ajuste a
              busca.{' '}
              <CrossLink to={paths.requests} state={{ office_id: office }}>
                Ir para solicitações
              </CrossLink>
            </p>
          ) : (
            <ul
              className="checklist-request-list"
              onScroll={handleScroll}
            >
              {data.items.map(r => (
                <li key={r.id} className="checklist-request-row">
                  <div className="checklist-request-copy">
                    <strong>{r.title}</strong>
                    <small>{r.protocol}</small>
                  </div>
                  <button
                    type="button"
                    className="services-secondary-btn"
                    disabled={busy}
                    aria-label={`Escolher solicitação ${r.protocol}`}
                    onClick={() => onSelect(r.id)}
                  >
                    Escolher
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="checklist-list-footer">
            <span>{formatChecklistRequestsTotal(data.total)}</span>
          </div>
        </>
      )}
    </section>
  );
}
