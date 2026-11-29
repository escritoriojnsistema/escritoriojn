import { useCallback, useEffect, useRef, useState, type UIEvent } from 'react';
import '../requests/requests.css';
import '../settings/settings.css';
import { commercialRequest } from '../documentCommercial/api';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  mergeUniqueByKey,
  SETTINGS_AUTO_LOAD_CAP,
  SETTINGS_BATCH_SIZE,
  shouldLoadMoreSettingsPages,
} from '../settings/settingsListModel';
import {
  retentionClasses,
  retentionClassLabels,
  type RetentionCandidate,
  type RetentionClass,
  type RetentionItem,
  type RetentionPolicy,
  type RetentionState,
} from '../../../shared/retention';

type Props = {
  office?: string;
  officeId?: string;
  context?: { office_id: string };
  onPendingChange?: (pending: boolean) => void;
};

type AccumulatedRetention = RetentionState & {
  loadedPage: number;
  lastBatchSize: number;
};

const emptyPolicy = {
  data_class: 'request' as RetentionClass,
  document_type: '',
  legal_basis: '',
  justification: '',
  start_event: '' as '' | 'account_closed' | 'request_closed' | 'verified_event',
  period_days: '',
  review_at: '',
  backup_disposition: '',
  revision: 0,
  approved: false,
};

const emptyClassification = {
  data_class: 'request' as RetentionClass,
  document_type: '',
  verified_start_at: '',
  verified_start_reason: '',
};

export function RetentionSettingsPanel({
  office,
  officeId,
  context,
  onPendingChange,
}: Props) {
  const id = office ?? officeId ?? context?.office_id ?? '';
  const [state, setState] = useState<AccumulatedRetention>();
  const [reload, setReload] = useState(0);
  const [policy, setPolicy] = useState(emptyPolicy);
  const [selected, setSelected] = useState<RetentionCandidate | RetentionItem>();
  const [classification, setClassification] = useState(emptyClassification);
  const [hold, setHold] = useState({
    user_id: '',
    data_class: 'request' as RetentionClass,
    reason: '',
    release_id: null as string | null,
  });
  const [confirmed, setConfirmed] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [scheduleConsent, setScheduleConsent] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [view, setView] = useState<'policies' | 'items' | 'holds'>('items');
  const [policyEditor, setPolicyEditor] = useState(false);

  const denied = useRef(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const loadingMore = useRef(false);
  const loadKey = `${id}:${reload}`;
  const activeKeyRef = useRef(loadKey);
  activeKeyRef.current = loadKey;

  const block = useCallback(() => {
    denied.current = true;
    setBlocked(true);
    setPolicyEditor(false);
    setState(undefined);
    setPolicy(emptyPolicy);
    setSelected(undefined);
    setClassification(emptyClassification);
    setScheduleConsent(false);
    setHold({ user_id: '', data_class: 'request', reason: '', release_id: null });
    setConfirmed('');
    setMessage('');
  }, []);

  useEffect(() => setScheduleConsent(false), [selected]);
  useEffect(() => {
    onPendingChange?.(busy);
    return () => onPendingChange?.(false);
  }, [busy, onPendingChange]);

  useEffect(() => {
    denied.current = false;
    loadingMore.current = false;
    setBlocked(false);
    setBusy(false);
    setState(undefined);
    setPolicy(emptyPolicy);
    setSelected(undefined);
    setHold({ user_id: '', data_class: 'request', reason: '', release_id: null });
    setConfirmed('');
    setError('');
    setMessage('');
    return () => pending.current?.abort();
  }, [id]);

  const loadMore = useCallback(
    (nextPage: number, expectedKey: string) => {
      if (
        !id ||
        denied.current ||
        loadingMore.current ||
        activeKeyRef.current !== expectedKey
      ) {
        return;
      }
      loadingMore.current = true;
      void commercialRequest<RetentionState>(
        '/state',
        { office_id: id, page: nextPage },
        undefined,
        '/api/retention',
      )
        .then(v => {
          if (denied.current || activeKeyRef.current !== expectedKey) return;
          const batchSize = Math.max(v.items.length, v.candidates.length);
          setState(prev => {
            if (!prev) return prev;
            return {
              ...v,
              items: mergeUniqueById(prev.items, v.items),
              candidates: mergeUniqueByKey(
                prev.candidates,
                v.candidates,
                c => `${c.target_kind}:${c.target_id}`,
              ),
              loadedPage: nextPage,
              lastBatchSize: batchSize,
            };
          });
        })
        .catch(() => {
          // Keep loaded pages intact on background batch failure.
        })
        .finally(() => {
          if (activeKeyRef.current === expectedKey) {
            loadingMore.current = false;
          }
        });
    },
    [id],
  );

  useEffect(() => {
    if (!id || denied.current) return;
    loadingMore.current = false;
    const expectedKey = loadKey;
    const c = new AbortController();
    void commercialRequest<RetentionState>(
      '/state',
      { office_id: id, page: 1 },
      c.signal,
      '/api/retention',
    )
      .then(v => {
        if (!c.signal.aborted && !denied.current) {
          setState({
            ...v,
            loadedPage: 1,
            lastBatchSize: Math.max(v.items.length, v.candidates.length),
          });
          setError('');
        }
      })
      .catch(e => {
        if (!c.signal.aborted) {
          if (e?.status === 401 || e?.status === 403) block();
          setError(
            e instanceof Error ? e.message : 'Não foi possível consultar.',
          );
        }
      });
    return () => {
      c.abort();
      if (activeKeyRef.current === expectedKey) {
        loadingMore.current = false;
      }
    };
  }, [id, loadKey, block]);

  useEffect(() => {
    if (!state || denied.current) return;
    const maxLoaded = Math.max(state.items.length, state.candidates.length);
    const maxTotal = Math.max(state.total, state.candidate_total);
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: maxLoaded,
        total: maxTotal,
        lastBatchSize: state.lastBatchSize,
        pageSize: SETTINGS_BATCH_SIZE,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      })
    ) {
      loadMore(state.loadedPage + 1, loadKey);
    }
  }, [state, loadKey, loadMore]);

  function handleListScroll(event: UIEvent<HTMLUListElement>) {
    if (!state) return;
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
    const maxLoaded = Math.max(state.items.length, state.candidates.length);
    const maxTotal = Math.max(state.total, state.candidate_total);
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: maxLoaded,
        total: maxTotal,
        lastBatchSize: state.lastBatchSize,
        pageSize: SETTINGS_BATCH_SIZE,
      })
    ) {
      loadMore(state.loadedPage + 1, loadKey);
    }
  }

  async function mutate(action: string, body: Record<string, unknown>) {
    if (busy || denied.current) return false;
    const c = new AbortController();
    pending.current = c;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await commercialRequest(
        '/' + action,
        { office_id: id, ...body },
        c.signal,
        '/api/retention',
      );
      if (!c.signal.aborted && !denied.current) {
        setReload(n => n + 1);
        setConfirmed('');
        setMessage('Decisão registrada.');
        return true;
      }
    } catch (e) {
      if (!c.signal.aborted) {
        if (
          (e as { status?: number })?.status === 401 ||
          (e as { status?: number })?.status === 403
        ) {
          block();
        }
        setError(
          e instanceof Error ? e.message : 'Não foi possível registrar.',
        );
      }
    } finally {
      if (!c.signal.aborted) setBusy(false);
    }
    return false;
  }

  function edit(p: RetentionPolicy) {
    setPolicyEditor(true);
    setPolicy({
      data_class: p.data_class,
      document_type: p.document_type,
      legal_basis: p.legal_basis,
      justification: p.justification,
      start_event: p.start_event,
      period_days: String(p.period_days),
      review_at: p.review_at.slice(0, 10),
      backup_disposition: p.backup_disposition,
      revision: p.revision,
      approved: false,
    });
  }

  const date = (v: string | null) =>
    v ? new Date(v).toLocaleDateString('pt-BR') : 'Sem política vigente';

  const labels: Record<RetentionItem['status'], string> = {
    pending_review: 'Revisão pendente',
    review_overdue: 'Revisão vencida: decisão necessária',
    retained: 'Conservar até o prazo',
    due: 'Prazo vencido',
    held: 'Suspenso por obrigação ou litígio',
    reserved: 'Descarte autorizado, em processamento',
    purged: 'Conteúdo e arquivos do item eliminados',
  };

  return (
    <section
      className="requests-main retention-panel"
      aria-label="Políticas de retenção"
    >
      <h2>Retenção e descarte</h2>
      <p>
        Nenhum prazo legal é presumido. Classifique e revise antes de autorizar
        descarte.
      </p>
      <details>
        <summary className="retention-summary">
          Critérios de retenção e alcance do descarte
        </summary>
        <p>
          O gestor define fundamento, finalidade e prazo por classe e tipo
          documental. A revisão pendente vence em 30 dias do encerramento; seu
          vencimento não autoriza descarte automático.
        </p>
        <p>
          O descarte elimina PDFs, fontes textuais, entradas e cópias pessoais
          das versões. Cadastros, atendimentos, financeiro, IDs, hashes e
          eventos seguem finalidades e prazos independentes. Anexos importados
          exigem decisão própria. Backups seguem a destinação documentada pelo
          gestor.
        </p>
      </details>

      <div
        className="settings-tabs"
        role="tablist"
        aria-label="Áreas de retenção"
      >
        {(
          [
            { id: 'policies', label: 'Políticas' },
            { id: 'items', label: 'Itens e prazos' },
            { id: 'holds', label: 'Suspensões' },
          ] as const
        ).map(tab => (
          <button
            type="button"
            role="tab"
            key={tab.id}
            disabled={busy}
            aria-selected={view === tab.id}
            onClick={() => setView(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="form-feedback error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="form-feedback">
          {message}
        </p>
      )}

      {view === 'policies' &&
        (policyEditor ? (
          <form
            onSubmit={e => {
              e.preventDefault();
              void mutate('policy', {
                input: {
                  ...policy,
                  period_days: Number(policy.period_days),
                  review_at: new Date(
                    policy.review_at + 'T23:59:59Z',
                  ).toISOString(),
                },
              }).then(ok => {
                if (ok) {
                  setPolicy(emptyPolicy);
                  setPolicyEditor(false);
                }
              });
            }}
          >
            <h3>Aprovar política específica</h3>
            <p>
              Nenhum prazo legal é presumido. Confira fundamento, finalidade,
              marco e destinação antes de autorizar a execução.
            </p>
            <div className="request-grid retention-grid">
              <label className="team-field">
                Classe
                <select
                  value={policy.data_class}
                  onChange={e =>
                    setPolicy({
                      ...emptyPolicy,
                      data_class: e.target.value as RetentionClass,
                    })
                  }
                >
                  {retentionClasses.map(c => (
                    <option key={c} value={c}>
                      {retentionClassLabels[c]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="team-field">
                Tipo documental
                <input
                  required
                  maxLength={100}
                  value={policy.document_type}
                  onChange={e =>
                    setPolicy({
                      ...policy,
                      document_type: e.target.value,
                      revision: 0,
                      approved: false,
                    })
                  }
                />
              </label>
              <label className="team-field">
                Fundamento legal ou hipótese aplicável
                <input
                  required
                  maxLength={2000}
                  value={policy.legal_basis}
                  onChange={e =>
                    setPolicy({ ...policy, legal_basis: e.target.value })
                  }
                />
              </label>
              <label className="team-field">
                Finalidade e justificativa
                <textarea
                  required
                  maxLength={2000}
                  value={policy.justification}
                  onChange={e =>
                    setPolicy({ ...policy, justification: e.target.value })
                  }
                />
              </label>
              <label className="team-field">
                Marco inicial
                <select
                  required
                  value={policy.start_event}
                  onChange={e =>
                    setPolicy({
                      ...policy,
                      start_event: e.target.value as typeof policy.start_event,
                    })
                  }
                >
                  <option value="">Selecionar marco verificado</option>
                  <option value="account_closed">Encerramento da conta</option>
                  <option value="request_closed">
                    Conclusão ou cancelamento do atendimento
                  </option>
                  <option value="verified_event">
                    Evento legal verificado, informado por item
                  </option>
                </select>
              </label>
              <label className="team-field">
                Prazo em dias (zero exige descarte após o marco)
                <input
                  required
                  type="number"
                  min={0}
                  max={36525}
                  value={policy.period_days}
                  onChange={e =>
                    setPolicy({ ...policy, period_days: e.target.value })
                  }
                />
              </label>
              <label className="team-field">
                Revisar esta política até
                <input
                  required
                  type="date"
                  value={policy.review_at}
                  onChange={e =>
                    setPolicy({ ...policy, review_at: e.target.value })
                  }
                />
              </label>
              <label className="team-field">
                Destinação de cópias e backups
                <textarea
                  required
                  maxLength={2000}
                  value={policy.backup_disposition}
                  onChange={e =>
                    setPolicy({
                      ...policy,
                      backup_disposition: e.target.value,
                    })
                  }
                />
              </label>
            </div>
            <label className="retention-check">
              <input
                type="checkbox"
                required
                checked={policy.approved}
                onChange={e =>
                  setPolicy({ ...policy, approved: e.target.checked })
                }
              />
              Aprovo esta finalidade, fundamento e prazo e autorizo a execução
              automática para os itens classificados deste tipo, inclusive os já
              classificados.
            </label>
            <div className="account-actions">
              <button
                className="secondary-button retention-btn"
                disabled={busy || blocked}
              >
                Aprovar política
              </button>
              <button
                data-operation-local-return
                className="secondary-button retention-btn"
                type="button"
                onClick={() => {
                  setPolicy(emptyPolicy);
                  setPolicyEditor(false);
                }}
              >
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="account-actions">
              <button
                className="secondary-button retention-btn"
                type="button"
                disabled={busy || blocked || !state}
                onClick={() => {
                  setPolicy(emptyPolicy);
                  setPolicyEditor(true);
                }}
              >
                Nova política
              </button>
            </div>
            {state && (
              <>
                <h3>Políticas aprovadas</h3>
                {state.policies.length ? (
                  <ul className="customer-list">
                    {state.policies.map(p => (
                      <li key={p.data_class + ':' + p.document_type}>
                        <div>
                          <strong>
                            {retentionClassLabels[p.data_class]} ·{' '}
                            {p.document_type}
                          </strong>
                          <small>
                            {p.period_days} dias · revisão {date(p.review_at)} ·
                            versão {p.revision}
                          </small>
                          <small>Aprovação {date(p.approved_at)}</small>
                        </div>
                        <button
                          className="secondary-button retention-btn"
                          type="button"
                          onClick={() => edit(p)}
                        >
                          Revisar política
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="team-empty">Nenhuma política aprovada.</p>
                )}
                <div className="settings-list-footer">
                  <span>
                    {formatSettingsTotal(
                      state.policies.length,
                      'política',
                      'políticas',
                    )}
                  </span>
                </div>
              </>
            )}
          </>
        ))}

      {state && view === 'items' && (
        <>
          {hold.user_id ? null : selected ? (
            <form
              onSubmit={e => {
                e.preventDefault();
                void mutate('classify', {
                  input: {
                    user_id: selected.user_id,
                    target_kind: selected.target_kind,
                    target_id: selected.target_id,
                    ...classification,
                    verified_start_at: classification.verified_start_at
                      ? new Date(
                          classification.verified_start_at + 'T00:00:00Z',
                        ).toISOString()
                      : null,
                    verified_start_reason:
                      classification.verified_start_reason || null,
                    revision: 'revision' in selected ? selected.revision : 0,
                  },
                }).then(ok => {
                  if (ok) setSelected(undefined);
                });
              }}
            >
              <h3>Classificar o item selecionado</h3>
              <p>
                {selected.title ??
                  ('document_type' in selected
                    ? selected.document_type
                    : 'Item selecionado')}
              </p>
              <p>
                A classificação autoriza o descarte automático somente com
                política vigente e prazo vencido. Suspensões e impedimentos
                continuam obrigatórios.
              </p>
              <div className="request-grid retention-grid">
                <label className="team-field">
                  Classe
                  <select
                    value={classification.data_class}
                    onChange={e =>
                      setClassification({
                        ...classification,
                        data_class: e.target.value as RetentionClass,
                      })
                    }
                  >
                    {retentionClasses.map(c => (
                      <option key={c} value={c}>
                        {retentionClassLabels[c]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="team-field">
                  Tipo documental
                  <input
                    required
                    maxLength={100}
                    value={classification.document_type}
                    onChange={e =>
                      setClassification({
                        ...classification,
                        document_type: e.target.value,
                      })
                    }
                  />
                </label>
                <label className="team-field">
                  Data do evento legal verificado, quando aplicável
                  <input
                    type="date"
                    max={new Date().toISOString().slice(0, 10)}
                    value={classification.verified_start_at}
                    onChange={e =>
                      setClassification({
                        ...classification,
                        verified_start_at: e.target.value,
                      })
                    }
                  />
                </label>
                <label className="team-field">
                  Referência e justificativa da data verificada
                  <textarea
                    maxLength={1000}
                    required={!!classification.verified_start_at}
                    value={classification.verified_start_reason}
                    onChange={e =>
                      setClassification({
                        ...classification,
                        verified_start_reason: e.target.value,
                      })
                    }
                  />
                </label>
              </div>
              <label className="retention-check">
                <input
                  type="checkbox"
                  required
                  checked={scheduleConsent}
                  onChange={e => setScheduleConsent(e.target.checked)}
                />
                Autorizo a eliminação automática deste item quando a política
                estiver aprovada e vigente e seu prazo vencer, respeitando
                suspensões e impedimentos.
              </label>
              <div className="account-actions">
                <button
                  className="secondary-button retention-btn"
                  disabled={busy || blocked}
                >
                  Classificar e autorizar agendamento
                </button>
                <button
                  data-operation-local-return
                  className="secondary-button retention-btn"
                  type="button"
                  onClick={() => setSelected(undefined)}
                >
                  Cancelar
                </button>
              </div>
            </form>
          ) : (
            <>
              <details>
                <summary className="retention-summary">
                  Classificação pendente · {state.candidate_total}
                </summary>
                <h3>Classificação pendente</h3>
                <p>
                  {state.candidate_total} arquivo(s) ou documento(s) sem
                  classificação. Documentos assinados importados exigem
                  classificação própria do anexo.
                </p>
                {state.candidates.length ? (
                  <ul
                    className="customer-list retention-scroll-list"
                    onScroll={handleListScroll}
                  >
                    {state.candidates.map(c => (
                      <li key={c.target_kind + c.target_id}>
                        <div>
                          <strong>{c.title}</strong>
                          <small>Revisar até {date(c.review_due_at)}</small>
                        </div>
                        <button
                          className="secondary-button retention-btn"
                          type="button"
                          onClick={() => {
                            setSelected(c);
                            setClassification(emptyClassification);
                          }}
                        >
                          Classificar
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="team-empty">Nenhuma pendência de classificação.</p>
                )}
              </details>

              <h3>Decisões e prazos · {state.total} item(ns)</h3>
              {state.items.length ? (
                <ul
                  className="customer-list retention-scroll-list"
                  onScroll={handleListScroll}
                >
                  {state.items.map(i => (
                    <li key={i.id}>
                      <div>
                        <strong>{i.title ?? i.document_type}</strong>
                        <small>
                          {labels[i.status]} · prazo {date(i.deadline)}
                        </small>
                        <details>
                          <summary className="retention-summary">
                            Decisões do item
                          </summary>
                          <small>
                            {retentionClassLabels[i.data_class]} ·{' '}
                            {i.document_type} · tentativas {i.attempts}
                          </small>
                          {!['reserved', 'purged'].includes(i.status) && (
                            <div className="account-actions">
                              <button
                                className="secondary-button retention-btn"
                                type="button"
                                onClick={() => {
                                  setSelected(i);
                                  setClassification({
                                    data_class: i.data_class,
                                    document_type: i.document_type,
                                    verified_start_at:
                                      i.verified_start_at?.slice(0, 10) ?? '',
                                    verified_start_reason:
                                      i.verified_start_reason ?? '',
                                  });
                                }}
                              >
                                Reclassificar
                              </button>
                              <button
                                className="secondary-button retention-btn"
                                type="button"
                                onClick={() =>
                                  setHold({
                                    user_id: i.user_id,
                                    data_class: i.data_class,
                                    reason: '',
                                    release_id: null,
                                  })
                                }
                              >
                                Suspender descarte
                              </button>
                            </div>
                          )}
                          {['due', 'reserved'].includes(i.status) && (
                            <>
                              <p>
                                O descarte elimina os PDFs e suas fontes,
                                entradas e cópias pessoais deste item. Registros
                                com finalidades independentes permanecem sob
                                suas próprias políticas.
                              </p>
                              <label className="retention-check">
                                <input
                                  type="checkbox"
                                  checked={confirmed === i.id}
                                  onChange={e =>
                                    setConfirmed(e.target.checked ? i.id : '')
                                  }
                                />
                                Confirmo a eliminação irreversível do conteúdo e
                                arquivos deste item.
                              </label>
                              <button
                                className="secondary-button retention-btn"
                                type="button"
                                disabled={busy || confirmed !== i.id}
                                onClick={() =>
                                  void mutate('reserve', {
                                    id: i.id,
                                    revision: i.revision,
                                  })
                                }
                              >
                                {i.status === 'reserved'
                                  ? 'Reautorizar retentativa'
                                  : 'Autorizar descarte'}
                              </button>
                            </>
                          )}
                        </details>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="team-empty">Nenhum item registrado.</p>
              )}

              <div className="settings-list-footer">
                <span>
                  {formatSettingsTotal(state.total, 'item', 'itens')}
                </span>
              </div>
            </>
          )}
        </>
      )}

      {state && view === 'holds' && !hold.user_id && (
        <>
          <h3>Suspensões vigentes</h3>
          {state.holds.length ? (
            <ul className="customer-list">
              {state.holds.map(h => (
                <li key={h.id}>
                  <div>
                    <strong>{retentionClassLabels[h.data_class]}</strong>
                    <small>
                      {h.reason} · {date(h.created_at)}
                    </small>
                  </div>
                  <button
                    className="secondary-button retention-btn"
                    type="button"
                    onClick={() =>
                      setHold({
                        user_id: h.user_id,
                        data_class: h.data_class,
                        reason: '',
                        release_id: h.id,
                      })
                    }
                  >
                    Liberar suspensão
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="team-empty">Nenhuma suspensão vigente.</p>
          )}
          <div className="settings-list-footer">
            <span>
              {formatSettingsTotal(
                state.holds.length,
                'suspensão',
                'suspensões',
              )}
            </span>
          </div>
        </>
      )}

      {view !== 'policies' && hold.user_id && (
        <form
          onSubmit={e => {
            e.preventDefault();
            void mutate('hold', { input: hold }).then(ok => {
              if (ok) {
                setHold({
                  user_id: '',
                  data_class: 'request',
                  reason: '',
                  release_id: null,
                });
              }
            });
          }}
        >
          <h3>{hold.release_id ? 'Liberar suspensão' : 'Suspender descarte'}</h3>
          <p>{retentionClassLabels[hold.data_class]}</p>
          <label className="team-field">
            Motivo
            <input
              required
              maxLength={1000}
              value={hold.reason}
              onChange={e => setHold({ ...hold, reason: e.target.value })}
            />
          </label>
          <div className="account-actions">
            <button
              className="secondary-button retention-btn"
              disabled={busy || blocked}
            >
              {hold.release_id ? 'Liberar suspensão' : 'Registrar suspensão'}
            </button>
            <button
              data-operation-local-return
              className="secondary-button retention-btn"
              type="button"
              onClick={() => setHold({ ...hold, user_id: '' })}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
