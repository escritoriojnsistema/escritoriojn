import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from 'react';
import {
  importExample37,
  importReason37,
  parseImport37,
  type ImportHistory37,
  type ImportInput37,
  type ImportReport37,
} from '../../../shared/imports37';
import { commercialRequest, CommercialError } from '../documentCommercial/api';
import { usePendingNavigation33 } from '../portalIntake/usePendingNavigation33';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  SETTINGS_AUTO_LOAD_CAP,
  SETTINGS_BATCH_SIZE,
  shouldLoadMoreSettingsPages,
} from './settingsListModel';
import './imports37.css';

type Attempt = { action: 'apply' | 'reverse'; body: Record<string, unknown> };
type AccumulatedHistory = {
  items: ImportHistory37['items'];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
};

const money = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    v / 100,
  );

function download(value: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2) + '\n'], {
      type: 'application/json',
    }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ImportSettings({
  office,
  onPendingChange,
  onActionsChange,
}: {
  office: string;
  onPendingChange: (v: boolean) => void;
  onActionsChange: (v: ReactNode) => void;
}) {
  const [view, setView] = useState<'new' | 'history' | 'report' | 'reverse'>(
    'new',
  );
  const [input, setInput] = useState<ImportInput37>();
  const [report, setReport] = useState<ImportReport37>();
  const [history, setHistory] = useState<AccumulatedHistory>();
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [attempt, setAttempt] = useState<Attempt>();
  const [filter, setFilter] = useState('all');
  const [selectedBatch, setSelectedBatch] = useState('');
  const [historyTick, setHistoryTick] = useState(0);

  const alive = useRef(true);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const fileRef = useRef<HTMLInputElement>(null);
  const loadingMore = useRef(false);
  const historyKey = `${office}:${historyTick}`;
  const activeHistoryKey = useRef(historyKey);
  activeHistoryKey.current = historyKey;

  const locked = busy || !!attempt;
  const dirty = !!input && !report?.batch_id;
  const guard = locked || dirty;

  usePendingNavigation33(guard);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
      controller.current?.abort();
    };
  }, []);

  useEffect(() => {
    onPendingChange(guard);
    return () => onPendingChange(false);
  }, [guard, onPendingChange]);

  useEffect(() => {
    onActionsChange(
      blocked ? undefined : (
        <>
          <button
            className="imports37-menu-button"
            disabled={locked}
            onClick={() => download(importExample37, 'modelo-importacao37.json')}
          >
            Modelo de importação
          </button>
          {report && (
            <button
              className="imports37-menu-button"
              disabled={locked}
              onClick={() => download(report, 'relatorio-importacao37.json')}
            >
              Exportar relatório do lote
            </button>
          )}
        </>
      ),
    );
    return () => onActionsChange(undefined);
  }, [onActionsChange, report, locked, blocked]);

  const fail = useCallback((e: unknown) => {
    if (!alive.current) return;
    setError(e instanceof Error ? e.message : 'Não foi possível confirmar.');
    if (e instanceof CommercialError && [401, 403].includes(e.status)) {
      generation.current++;
      setBlocked(true);
      setInput(undefined);
      setReport(undefined);
      setHistory(undefined);
      setAttempt(undefined);
      setReason('');
      if (fileRef.current) fileRef.current.value = '';
    } else if (
      e instanceof CommercialError &&
      [404, 409, 422].includes(e.status)
    ) {
      setAttempt(undefined);
      setConfirmed(false);
      if (e.status === 409) {
        setReport(undefined);
        setView('new');
        setMessage('Confira novamente o lote antes de confirmar.');
      }
    }
  }, []);

  async function read(action: string, body: Record<string, unknown>) {
    if (locked || blocked) return;
    setBusy(true);
    setError('');
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    try {
      const d = await commercialRequest<ImportReport37>(
        '/' + action,
        { office_id: office, ...body },
        c.signal,
        '/api/imports',
      );
      if (!alive.current) return;
      setReport(d);
      setView('report');
      setConfirmed(false);
      setFilter('all');
    } catch (e) {
      if (!c.signal.aborted) fail(e);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const loadMoreHistory = useCallback(
    (nextPage: number, expectedKey: string) => {
      if (
        loadingMore.current ||
        blocked ||
        activeHistoryKey.current !== expectedKey
      ) {
        return;
      }
      loadingMore.current = true;
      void commercialRequest<ImportHistory37>(
        '/history',
        { office_id: office, page: nextPage, page_size: SETTINGS_BATCH_SIZE },
        undefined,
        '/api/imports',
      )
        .then(d => {
          if (!alive.current || activeHistoryKey.current !== expectedKey) return;
          setHistory(prev => {
            if (!prev) return prev;
            return {
              items: mergeUniqueById(prev.items, d.items),
              total: d.total,
              loadedPage: nextPage,
              lastBatchSize: d.items.length,
            };
          });
        })
        .catch(() => {
          // Keep already loaded history items if a background batch fails.
        })
        .finally(() => {
          if (activeHistoryKey.current === expectedKey) {
            loadingMore.current = false;
          }
        });
    },
    [office, blocked],
  );

  useEffect(() => {
    if (view !== 'history' || blocked) return;
    loadingMore.current = false;
    const expectedKey = historyKey;
    const c = new AbortController();
    setError('');
    void commercialRequest<ImportHistory37>(
      '/history',
      { office_id: office, page: 1, page_size: SETTINGS_BATCH_SIZE },
      c.signal,
      '/api/imports',
    )
      .then(d => {
        if (!c.signal.aborted && alive.current) {
          setHistory({
            items: d.items,
            total: d.total,
            loadedPage: 1,
            lastBatchSize: d.items.length,
          });
        }
      })
      .catch(e => {
        if (!c.signal.aborted) fail(e);
      });
    return () => {
      c.abort();
      if (activeHistoryKey.current === expectedKey) {
        loadingMore.current = false;
      }
    };
  }, [office, view, blocked, historyKey, fail]);

  useEffect(() => {
    if (view !== 'history' || blocked || !history) return;
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: history.items.length,
        total: history.total,
        lastBatchSize: history.lastBatchSize,
        pageSize: SETTINGS_BATCH_SIZE,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      })
    ) {
      loadMoreHistory(history.loadedPage + 1, historyKey);
    }
  }, [view, blocked, history, historyKey, loadMoreHistory]);

  function handleHistoryScroll(event: UIEvent<HTMLDivElement>) {
    if (!history) return;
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
        loadedCount: history.items.length,
        total: history.total,
        lastBatchSize: history.lastBatchSize,
        pageSize: SETTINGS_BATCH_SIZE,
      })
    ) {
      loadMoreHistory(history.loadedPage + 1, historyKey);
    }
  }

  async function choose(file: File | undefined) {
    if (locked || blocked) return;
    const g = ++generation.current;
    setError('');
    setMessage('');
    setReport(undefined);
    setInput(undefined);
    setConfirmed(false);
    if (!file) return;
    try {
      if (file.size > 262144) {
        throw Error('Use um JSON de até 256 KiB e 100 linhas.');
      }
      const parsed = parseImport37(await file.text());
      if (alive.current && generation.current === g) setInput(parsed);
    } catch (e) {
      if (alive.current && generation.current === g) {
        fail(e);
        if (fileRef.current) fileRef.current.value = '';
      }
    }
  }

  function reset() {
    if (locked) return;
    generation.current++;
    setInput(undefined);
    setReport(undefined);
    setReason('');
    setMessage('');
    setError('');
    setConfirmed(false);
    setView('new');
    if (fileRef.current) fileRef.current.value = '';
  }

  async function mutate() {
    if (busy || blocked || !report) return;
    const next: Attempt =
      attempt ??
      ({
        action: view === 'reverse' ? 'reverse' : 'apply',
        body:
          view === 'reverse'
            ? {
                office_id: office,
                batch_id: report.batch_id,
                fingerprint: report.fingerprint,
                reason: reason.trim(),
                key: crypto.randomUUID(),
              }
            : {
                office_id: office,
                input,
                fingerprint: report.fingerprint,
                key: crypto.randomUUID(),
              },
      } as Attempt);

    if (
      !attempt &&
      (!confirmed ||
        (next.action === 'apply' && (!report.ready || !input)) ||
        (next.action === 'reverse' && reason.trim().length < 5))
    ) {
      return;
    }

    setAttempt(next);
    setBusy(true);
    setError('');
    setMessage('');
    const c = new AbortController();
    controller.current = c;
    try {
      const d = await commercialRequest<ImportReport37>(
        '/' + next.action,
        next.body,
        c.signal,
        '/api/imports',
      );
      if (!alive.current) return;
      setReport(d);
      setInput(undefined);
      setAttempt(undefined);
      setConfirmed(false);
      setView('report');
      setHistoryTick(n => n + 1);
      setMessage(
        d.status === 'reversed'
          ? 'Reversão confirmada. Cadastros, arquivos e operações posteriores foram preservados.'
          : 'Lote confirmado. Nenhum recebimento ou liberação foi criado.',
      );
    } catch (e) {
      if (!c.signal.aborted) fail(e);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const filtered =
    report?.rows.filter(
      r =>
        filter === 'all' ||
        (filter === 'rejected'
          ? r.outcome === 'rejected'
          : r.outcome === 'create' || r.outcome === 'link'),
    ) ?? [];

  const activeSelectedBatch =
    history && history.items.some(i => i.id === selectedBatch)
      ? selectedBatch
      : (history?.items[0]?.id ?? '');

  return (
    <section className="imports37" aria-label="Importação de dados antigos">
      <div
        className="settings-tabs imports37-tabs"
        role="tablist"
        aria-label="Áreas da importação"
      >
        <button
          type="button"
          role="tab"
          aria-selected={view !== 'history'}
          disabled={locked || blocked}
          onClick={reset}
        >
          Novo lote
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'history'}
          disabled={guard || blocked}
          onClick={() => {
            setView('history');
            setReport(undefined);
            setMessage('');
          }}
        >
          Histórico
        </button>
      </div>

      {error && (
        <p role="alert" className="form-feedback error">
          {error}
          {attempt && ' Repita a mesma tentativa antes de sair.'}
        </p>
      )}
      {message && (
        <p role="status" className="form-feedback">
          {message}
        </p>
      )}

      <p className="imports37-note">
        Não gera receita, recebimento ou liberação de documento.
      </p>

      {view === 'new' ? (
        <div className="imports37-card">
          <label className="team-field">
            Arquivo do lote (JSON)
            <input
              aria-label="Arquivo do lote (JSON)"
              aria-describedby="import37-hint"
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              disabled={locked || blocked}
              onChange={e => void choose(e.target.files?.[0])}
            />
            <small id="import37-hint">
              Até 100 linhas / 256 KiB. Modelo disponível no menu lateral. Dados
              reais só após conferência.
            </small>
          </label>
          {input && (
            <div className="imports37-summary">
              <p>
                {input.source} · corte {input.as_of} · {input.rows.length}{' '}
                linhas · débitos {money(input.expected_debit_cents)} / créditos{' '}
                {money(input.expected_credit_cents)}
              </p>
            </div>
          )}
          <div className="imports37-actions">
            <button
              type="button"
              className="primary-button"
              disabled={!input || locked || blocked}
              onClick={() => input && void read('preview', { input })}
            >
              Conferir lote
            </button>
            <button
              type="button"
              className="team-text-button"
              disabled={!input || locked || blocked}
              onClick={reset}
            >
              Descartar arquivo
            </button>
          </div>
        </div>
      ) : view === 'history' ? (
        <div className="imports37-card">
          {history && history.items.length > 0 ? (
            <>
              <div className="imports37-history-toolbar">
                <label className="team-field">
                  Lote do histórico
                  <select
                    value={activeSelectedBatch}
                    disabled={locked || blocked}
                    onChange={e => setSelectedBatch(e.target.value)}
                  >
                    {history.items.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.source}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="secondary-button imports37-open-batch"
                  disabled={locked || blocked || !activeSelectedBatch}
                  onClick={() =>
                    void read('detail', { batch_id: activeSelectedBatch })
                  }
                >
                  Conferir lote selecionado
                </button>
              </div>
              <div
                className="imports37-history-scroll"
                onScroll={handleHistoryScroll}
              >
                {history.items.map(item => (
                  <article className="imports37-history" key={item.id}>
                    <div>
                      <strong>{item.source}</strong>
                      <span>
                        {item.as_of} ·{' '}
                        {item.status === 'reversed' ? 'Revertido' : 'Confirmado'}{' '}
                        · {money(item.debit_cents)} a receber /{' '}
                        {money(item.credit_cents)} de crédito inicial
                      </span>
                    </div>
                    <button
                      type="button"
                      className="team-text-button"
                      disabled={locked || blocked}
                      onClick={() => void read('detail', { batch_id: item.id })}
                    >
                      Conferir
                    </button>
                  </article>
                ))}
              </div>
              <div className="settings-list-footer">
                <span>
                  {formatSettingsTotal(history.total, 'lote', 'lotes')}
                </span>
              </div>
            </>
          ) : history?.total === 0 ? (
            <p className="team-empty">
              Nenhum lote confirmado neste escritório.
            </p>
          ) : null}
        </div>
      ) : report && view === 'reverse' ? (
        <div className="imports37-card">
          <h2>Reverter efeitos de abertura</h2>
          <p>
            A reversão inativa as obrigações e créditos iniciais deste lote.
            Cadastros, arquivos, vínculos e operações posteriores permanecem no
            histórico. Nenhum pagamento será apagado ou estornado.
          </p>
          <label className="team-field">
            Motivo da reversão
            <textarea
              rows={3}
              minLength={5}
              maxLength={500}
              value={reason}
              disabled={locked || blocked}
              onChange={e => setReason(e.target.value)}
            />
          </label>
          <label className="imports37-check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={locked || blocked}
              onChange={e => setConfirmed(e.target.checked)}
            />
            Conferi o plano de reversão sem exclusão de histórico.
          </label>
          <div className="imports37-actions">
            <button
              type="button"
              className="primary-button"
              disabled={
                busy ||
                blocked ||
                (!attempt && (!confirmed || reason.trim().length < 5))
              }
              onClick={() => void mutate()}
            >
              {attempt ? 'Repetir confirmação' : 'Confirmar reversão'}
            </button>
            <button
              type="button"
              className="team-text-button"
              disabled={locked}
              onClick={() => {
                setView('report');
                setConfirmed(false);
              }}
            >
              Cancelar reversão
            </button>
          </div>
        </div>
      ) : (
        report && (
          <div className="imports37-card">
            <div className="imports37-summary">
              <strong>{report.source}</strong>
              <span>
                Corte {report.as_of} ·{' '}
                {report.status === 'preview'
                  ? 'Prévia sem gravação'
                  : report.status === 'applied'
                    ? 'Lote confirmado'
                    : 'Lote revertido'}
              </span>
              <span>
                Débitos {money(report.debit_cents)} / fonte{' '}
                {money(report.expected_debit_cents)} · Créditos{' '}
                {money(report.credit_cents)} / fonte{' '}
                {money(report.expected_credit_cents)}
              </span>
            </div>

            <div className="imports37-filters">
              <label className="team-field">
                Linhas
                <select
                  value={filter}
                  disabled={locked}
                  onChange={e => setFilter(e.target.value)}
                >
                  <option value="all">Todas ({report.rows.length})</option>
                  <option value="rejected">Rejeitadas</option>
                  <option value="accepted">Aceitas</option>
                </select>
              </label>
            </div>

            <div className="imports37-rows-scroll">
              <ol className="imports37-rows">
                {filtered.map(r => (
                  <li key={r.row}>
                    <div>
                      <strong>
                        {r.row}. {r.source_id} · {r.name || 'Sem nome válido'}
                      </strong>
                      <span>
                        {importReason37[r.reason] ?? 'Confira esta linha.'}
                      </span>
                    </div>
                    <span>{money(r.opening_cents)}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="settings-list-footer">
              <span>
                {formatSettingsTotal(filtered.length, 'linha', 'linhas')}
              </span>
            </div>

            {report.status === 'preview' ? (
              <>
                <label className="imports37-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={locked || !report.ready || blocked}
                    onChange={e => setConfirmed(e.target.checked)}
                  />
                  Conferi origem, linhas aceitas e totais da fonte.
                </label>
                {!report.ready && (
                  <p role="note" className="imports37-alert-note">
                    Ajuste a fonte e os totais ou confira referências existentes
                    antes de confirmar.
                  </p>
                )}
                <div className="imports37-actions">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={
                      busy ||
                      blocked ||
                      (!attempt && (!report.ready || !confirmed))
                    }
                    onClick={() => void mutate()}
                  >
                    {attempt ? 'Repetir confirmação' : 'Confirmar lote'}
                  </button>
                  <button
                    type="button"
                    className="team-text-button"
                    disabled={locked}
                    onClick={() => {
                      setReport(undefined);
                      setConfirmed(false);
                      setView('new');
                    }}
                  >
                    Corrigir arquivo
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="imports37-note">
                  Saldo inicial separado dos serviços, sem recebimento ou
                  compensação. Cadastros exigem conferência; arquivos conservam
                  as regras de Anexos e entrega.
                </p>
                {report.status === 'applied' && (
                  <button
                    type="button"
                    className="team-text-button"
                    disabled={locked || blocked}
                    onClick={() => {
                      setView('reverse');
                      setConfirmed(false);
                      setReason('');
                      setMessage('');
                    }}
                  >
                    Plano de reversão
                  </button>
                )}
              </>
            )}
          </div>
        )
      )}
    </section>
  );
}
