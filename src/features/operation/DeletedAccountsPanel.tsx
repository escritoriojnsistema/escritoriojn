import { useCallback, useEffect, useRef, useState, type UIEvent } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { DeletedAccountsPage } from '../../../shared/accountClosure';
import { CommercialError, commercialRequest } from '../documentCommercial/api';
import { workflowApi } from '../documentWorkflow/api';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  SETTINGS_AUTO_LOAD_CAP,
  SETTINGS_BATCH_SIZE,
  shouldLoadMoreSettingsPages,
} from '../settings/settingsListModel';
import '../settings/settings.css';

type Props = {
  office?: string;
  officeId?: string;
  context?: { office_id: string };
};

type AccumulatedDeletedAccounts = {
  items: DeletedAccountsPage['items'];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
};

export function DeletedAccountsPanel({ office, officeId, context }: Props) {
  const id = office ?? officeId ?? context?.office_id ?? '';
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<AccumulatedDeletedAccounts>();
  const [selected, setSelected] = useState('');
  const [docs, setDocs] = useState<{ id: string; title: string; ready: boolean }[]>(
    [],
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);

  const downloadController = useRef<AbortController | null>(null);
  const loadingMore = useRef(false);
  const loadKey = `${id}:${search}:${revision}`;
  const activeKeyRef = useRef(loadKey);
  activeKeyRef.current = loadKey;

  const failure = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : 'Não foi possível consultar.');
    if (e instanceof CommercialError && [401, 403].includes(e.status)) {
      setBlocked(true);
      setData(undefined);
      setSelected('');
      setDocs([]);
      downloadController.current?.abort();
    }
  }, []);

  const loadMore = useCallback(
    (nextPage: number, expectedKey: string) => {
      if (
        !id ||
        blocked ||
        loadingMore.current ||
        activeKeyRef.current !== expectedKey
      ) {
        return;
      }
      loadingMore.current = true;
      void commercialRequest<DeletedAccountsPage>(
        '/archives',
        { office_id: id, query: search, page: nextPage },
        undefined,
        '/api/account-closure',
      )
        .then(v => {
          if (activeKeyRef.current !== expectedKey) return;
          setData(prev => {
            if (!prev) return prev;
            return {
              items: mergeUniqueById(prev.items, v.items),
              total: v.total,
              loadedPage: nextPage,
              lastBatchSize: v.items.length,
            };
          });
        })
        .catch(() => {
          // Keep already loaded accounts if a background batch fails.
        })
        .finally(() => {
          if (activeKeyRef.current === expectedKey) {
            loadingMore.current = false;
          }
        });
    },
    [id, search, blocked],
  );

  useEffect(() => {
    setData(undefined);
    setSelected('');
    setDocs([]);
    loadingMore.current = false;
    if (!id || blocked) return;
    const expectedKey = loadKey;
    const c = new AbortController();
    void commercialRequest<DeletedAccountsPage>(
      '/archives',
      { office_id: id, query: search, page: 1 },
      c.signal,
      '/api/account-closure',
    )
      .then(v => {
        if (!c.signal.aborted) {
          setData({
            items: v.items,
            total: v.total,
            loadedPage: 1,
            lastBatchSize: v.items.length,
          });
        }
      })
      .catch(e => {
        if (!c.signal.aborted) failure(e);
      });
    return () => {
      c.abort();
      if (activeKeyRef.current === expectedKey) {
        loadingMore.current = false;
      }
    };
  }, [id, search, loadKey, blocked, failure]);

  useEffect(() => {
    if (!data || blocked) return;
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: data.items.length,
        total: data.total,
        lastBatchSize: data.lastBatchSize,
        pageSize: SETTINGS_BATCH_SIZE,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      })
    ) {
      loadMore(data.loadedPage + 1, loadKey);
    }
  }, [data, blocked, loadKey, loadMore]);

  function handleListScroll(event: UIEvent<HTMLUListElement>) {
    if (!data) return;
    const el = event.currentTarget;
    if (
      !isNearScrollBottom({
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
      })
    ) {
      return;
    }
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: data.items.length,
        total: data.total,
        lastBatchSize: data.lastBatchSize,
        pageSize: SETTINGS_BATCH_SIZE,
      })
    ) {
      loadMore(data.loadedPage + 1, loadKey);
    }
  }

  useEffect(() => {
    setDocs([]);
    if (!selected || blocked) return;
    const c = new AbortController();
    void commercialRequest<{ items: typeof docs }>(
      '/documents',
      { office_id: id, user_id: selected },
      c.signal,
      '/api/account-closure',
    )
      .then(v => {
        if (!c.signal.aborted) setDocs(v.items);
      })
      .catch(e => {
        if (!c.signal.aborted) failure(e);
      });
    return () => c.abort();
  }, [id, selected, blocked, failure]);

  useEffect(() => {
    if (!blocked) setError('');
  }, [id, search, selected, revision, blocked]);

  useEffect(
    () => () => {
      downloadController.current?.abort();
      downloadController.current = null;
    },
    [id],
  );

  async function download(publication: string) {
    if (downloadController.current || blocked) return;
    const c = new AbortController();
    downloadController.current = c;
    setBusy(true);
    setError('');
    try {
      const bytes = await workflowApi.download(id, publication, c.signal);
      if (c.signal.aborted) return;
      const url = URL.createObjectURL(bytes);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'documento.pdf';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      if (!c.signal.aborted) failure(e);
    } finally {
      if (downloadController.current === c) {
        downloadController.current = null;
        if (!c.signal.aborted) setBusy(false);
      }
    }
  }

  return (
    <section className="deleted-accounts-panel" aria-label="Contas excluídas">
      <h2>Contas excluídas</h2>
      <p>
        Acervo retido para consulta autorizada. A conta permanece encerrada;
        documentos quitados não geram nova cobrança.
      </p>
      {error && (
        <p role="alert" className="form-feedback error">
          {error}
        </p>
      )}
      <form
        className="deleted-accounts-search"
        onSubmit={e => {
          e.preventDefault();
          if (!blocked) {
            setSearch(query);
            setRevision(n => n + 1);
          }
        }}
      >
        <label className="team-field">
          Buscar nome ou documento
          <input
            value={query}
            disabled={blocked}
            maxLength={120}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
        <button className="secondary-button" disabled={blocked}>
          Buscar
        </button>
      </form>

      {data && !selected && (
        <>
          {data.items.length ? (
            <ul
              className="customer-list deleted-accounts-scroll-list"
              onScroll={handleListScroll}
            >
              {data.items.map(a => (
                <li key={a.id}>
                  <div>
                    <strong>{a.name}</strong>
                    <small>
                      Encerrada em{' '}
                      {new Date(a.closed_at).toLocaleDateString('pt-BR')}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="team-text-button"
                    onClick={() => setSelected(a.id)}
                  >
                    Consultar acervo
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="team-empty">Nenhuma conta excluída encontrada.</p>
          )}
          <div className="settings-list-footer">
            <span>
              {formatSettingsTotal(data.total, 'conta', 'contas')}
            </span>
          </div>
        </>
      )}

      {selected && (
        <>
          <button
            type="button"
            data-operation-local-return
            className="team-text-button"
            disabled={busy}
            onClick={() => {
              setSelected('');
              setDocs([]);
              setError('');
            }}
          >
            <ArrowLeft size={18} aria-hidden="true" />
            Voltar às contas excluídas
          </button>
          <h3>Documentos conservados</h3>
          {!docs.length && (
            <p className="team-empty">
              Nenhum documento acessível com suas permissões e vínculos atuais.
            </p>
          )}
          <ul className="customer-list">
            {docs.map(d => (
              <li key={d.id}>
                <strong>{d.title}</strong>
                <button
                  type="button"
                  className="team-text-button"
                  disabled={!d.ready || busy}
                  onClick={() => void download(d.id)}
                >
                  Consultar PDF e imprimir
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
