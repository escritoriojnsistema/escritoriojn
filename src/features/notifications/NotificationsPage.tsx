import { useEffect, useRef, useState, type UIEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { Search } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import type { NotificationFilter, NotificationRead } from '../../../shared/notifications';
import { paths } from '../../app/routes';
import { CrossLink } from '../operation/CrossLink';
import { OperationalAccess } from '../operation/OperationalAccess';
import { OperationHeading } from '../operation/OperationLayout';
import { notificationsApi, NotificationsError, noticesChanged } from './api';
import {
  NOTIFICATIONS_BATCH_SIZE,
  collectNotificationPages,
  formatNotificationsTotal,
  mergeNotices,
  type AccumulatedNotices,
} from './notificationsListModel';
import { useNotificationRead } from './NotificationReadProvider';
import { isApprovalNotice, noticeDestination, noticeText } from './presentation';
import '../team/team.css';
import '../customers/customers.css';
import '../checklists/checklists.css';
import './notifications.css';

export default function NotificationsPage({ client = false }: { client?: boolean }) {
  return (
    <OperationalAccess client={client} viewportLock>
      {contexts => <OfficeInbox contexts={contexts} client={client} />}
    </OperationalAccess>
  );
}

function OfficeInbox({
  contexts,
  client,
}: {
  contexts: AccessContext[];
  client: boolean;
}) {
  const location = useLocation();
  const state = location.state as { office_id?: string } | null;
  const [office, setOffice] = useState(
    () =>
      contexts.find(c => c.office_id === state?.office_id)?.office_id ??
      contexts[0].office_id,
  );

  // A bell click can target the same route. Apply its authorized office on a
  // new navigation; ordinary context/token refresh preserves manual selection.
  useEffect(() => {
    if (contexts.some(c => c.office_id === state?.office_id)) {
      setOffice(state!.office_id!);
    }
  }, [location.key, state?.office_id]);

  const context = contexts.find(c => c.office_id === office) ?? contexts[0];

  return (
    <div className="notifications-main is-viewport-screen">
      <div className="notifications-header-row">
        <OperationHeading
          context={context}
          showRole={false}
          title="Notificações"
          description={
            client
              ? 'Avisos dos seus atendimentos, pagamentos e valores devidos.'
              : 'Avisos dos seus atendimentos e pendências.'
          }
        />
        {contexts.length > 1 && (
          <label className="notifications-office-select">
            <span>Escritório</span>
            <select
              value={office}
              onChange={e => setOffice(e.target.value)}
            >
              {contexts.map(c => (
                <option value={c.office_id} key={c.office_id}>
                  {c.office_name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <Inbox key={context.office_id} office={context.office_id} client={client} />
    </div>
  );
}

function Inbox({ office, client }: { office: string; client: boolean }) {
  const markOnOpen = useNotificationRead();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [read, setRead] = useState<NotificationRead>('all');
  const [kind, setKind] = useState<NotificationFilter>('all');
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<AccumulatedNotices>();
  const [error, setError] = useState<NotificationsError>();
  const [pending, setPending] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const generation = useRef(0);
  const mutation = useRef<AbortController | undefined>(undefined);
  const moreController = useRef<AbortController | undefined>(undefined);
  const blocked = error?.status === 401 || error?.status === 403;

  useEffect(
    () => () => {
      mutation.current?.abort();
      moreController.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const refresh = () => {
      if (!saving && !blocked && document.visibilityState === 'visible') {
        setRevision(n => n + 1);
      }
    };
    window.addEventListener('jn:inbox-update', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('jn:inbox-update', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [saving, blocked]);

  useEffect(() => {
    if (blocked) return;
    moreController.current?.abort();
    moreController.current = undefined;
    setLoadingMore(false);

    const controller = new AbortController();
    const current = ++generation.current;
    setPending(true);

    void collectNotificationPages(
      (page, size, sig) =>
        notificationsApi.search(office, query, read, kind, page, size, sig),
      controller.signal,
      {
        batchSize: NOTIFICATIONS_BATCH_SIZE,
        isFatalError: cause =>
          cause instanceof NotificationsError &&
          (cause.status === 401 || cause.status === 403),
      },
    )
      .then(v => {
        if (!controller.signal.aborted && current === generation.current) {
          setData(v);
          setError(undefined);
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && current === generation.current) {
          const e =
            cause instanceof NotificationsError
              ? cause
              : new NotificationsError(503);
          setError(e);
          if (e.status === 401 || e.status === 403) setData(undefined);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && current === generation.current) {
          setPending(false);
        }
      });

    return () => controller.abort();
  }, [office, query, read, kind, revision, blocked]);

  async function loadMore() {
    if (
      !data ||
      !data.has_more ||
      pending ||
      loadingMore ||
      saving ||
      blocked
    ) {
      return;
    }
    const nextPage = data.loaded_page + 1;
    const currentGen = generation.current;
    const controller = new AbortController();
    moreController.current = controller;
    setLoadingMore(true);

    try {
      const next = await notificationsApi.search(
        office,
        query,
        read,
        kind,
        nextPage,
        NOTIFICATIONS_BATCH_SIZE,
        controller.signal,
      );
      if (controller.signal.aborted || currentGen !== generation.current) return;
      setData(old => {
        if (!old) return old;
        const merged = mergeNotices(old.items, next.items);
        return {
          ...old,
          items: merged,
          total: next.total,
          unread: next.unread,
          loaded_page: nextPage,
          has_more:
            merged.length < next.total &&
            next.items.length >= NOTIFICATIONS_BATCH_SIZE &&
            merged.length > old.items.length,
        };
      });
    } catch (cause) {
      if (controller.signal.aborted || currentGen !== generation.current) return;
      const e =
        cause instanceof NotificationsError
          ? cause
          : new NotificationsError(503);
      if (e.status === 401 || e.status === 403) {
        setError(e);
        setData(undefined);
      }
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
      if (moreController.current === controller) moreController.current = undefined;
    }
  }

  function handleListScroll(event: UIEvent<HTMLDivElement>) {
    if (!data?.has_more || loadingMore || pending || saving || blocked) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) {
      void loadMore();
    }
  }

  async function mark(id: string) {
    if (saving || blocked || mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setSaving(true);
    setFeedback('');
    try {
      await notificationsApi.read(office, id, controller.signal);
      if (controller.signal.aborted) return;
      generation.current++;
      setFeedback('Notificação lida.');
      setRevision(n => n + 1);
      noticesChanged();
    } catch (cause) {
      if (!controller.signal.aborted) {
        const e =
          cause instanceof NotificationsError
            ? cause
            : new NotificationsError(503);
        setError(e);
        if (e.status === 401 || e.status === 403) setData(undefined);
      }
    } finally {
      if (!controller.signal.aborted) setSaving(false);
      if (mutation.current === controller) mutation.current = undefined;
    }
  }

  return (
    <div className="notifications-shell">
      {feedback && (
        <p role="status" className="form-feedback notifications-feedback">
          {feedback}
        </p>
      )}
      {error && (
        <p role="alert" className="form-feedback error notifications-feedback">
          {error.message}
        </p>
      )}

      {!blocked && (
        <>
          <form
            className="notifications-filter-bar"
            onSubmit={e => {
              e.preventDefault();
              setQuery(input.trim());
              setRevision(n => n + 1);
            }}
          >
            <div className="notifications-search-field">
              <label htmlFor="notifications-search-input">Buscar solicitação</label>
              <input
                id="notifications-search-input"
                type="search"
                value={input}
                maxLength={120}
                onChange={e => setInput(e.target.value)}
                placeholder={client ? 'Protocolo ou atendente' : 'Protocolo'}
              />
            </div>

            <button
              type="submit"
              className="notifications-search-btn"
              disabled={saving}
            >
              <Search size={17} aria-hidden="true" />
              <span>Buscar</span>
            </button>

            <div className="notifications-select-group">
              <label className="notifications-select-field">
                <span>Leitura</span>
                <select
                  value={read}
                  disabled={saving}
                  onChange={e => setRead(e.target.value as NotificationRead)}
                >
                  <option value="all">Todas</option>
                  <option value="unread">Não lidas</option>
                  <option value="read">Lidas</option>
                </select>
              </label>

              <label className="notifications-select-field">
                <span>Tipo</span>
                <select
                  value={kind}
                  disabled={saving}
                  onChange={e => setKind(e.target.value as NotificationFilter)}
                >
                  <option value="all">Todos</option>
                  {client ? (
                    <>
                      <option value="request_returned">Solicitação devolvida</option>
                      <option value="request_cancelled">Solicitação cancelada</option>
                      <option value="request_deleted">Solicitação excluída</option>
                      <option value="assignee_changed">Atendente</option>
                      <option value="account_updated">Dados da conta</option>
                      <option value="conference_done">Conferência concluída</option>
                      <option value="charge_released">Cobrança liberada</option>
                      <option value="charge_created">Nova cobrança</option>
                      <option value="charge_adjusted">Ajuste de cobrança</option>
                      <option value="charge_cancelled">Cancelamento de cobrança</option>
                      <option value="payment_received">Pagamento</option>
                      <option value="payment_refunded">Reembolso</option>
                      <option value="payment_reversed">Estorno</option>
                      <option value="correction_resolved">Correção resolvida</option>
                    </>
                  ) : (
                    <>
                      <option value="payment_approval_requested">
                        Autorização de pagamento
                      </option>
                      <option value="discount_approval_requested">
                        Autorização de desconto
                      </option>
                      <option value="payment_approval_decided">
                        Decisão de pagamento
                      </option>
                      <option value="discount_approval_decided">
                        Decisão de desconto
                      </option>
                      <option value="smart_submission">Envio inteligente</option>
                      <option value="correction_requested">Pedido de correção</option>
                      <option value="handoff">Encaminhamentos</option>
                      <option value="pending">Pendências</option>
                      <option value="account_correction">Correções cadastrais</option>
                      <option value="document_review_pending">
                        Revisão editorial pendente
                      </option>
                    </>
                  )}
                  <option value="document_approved">Documento aprovado</option>
                  <option value="document_returned">Documento devolvido</option>
                  <option value="document_rejected">Documento rejeitado</option>
                  <option value="document_withdrawn">Revisão retirada</option>
                </select>
              </label>
            </div>
          </form>

          {data && (
            <>
              <div className="notifications-unread-row">
                <span className="notifications-unread-count">
                  {data.unread} não lidas
                </span>
              </div>

              <section className="notifications-panel">
                <div
                  className="notifications-scroll"
                  onScroll={handleListScroll}
                >
                  {!data.items.length ? (
                    <div className="notifications-empty-card">
                      <p className="team-empty">Nenhuma notificação neste filtro.</p>
                    </div>
                  ) : (
                    <ul
                      className="notifications-list"
                      aria-label={
                        client
                          ? 'Notificações do atendimento'
                          : 'Notificações internas'
                      }
                    >
                      {data.items.map(n => (
                        <li
                          key={n.id}
                          className={`notifications-card${
                            n.read_at ? '' : ' is-unread notice-unread'
                          }`}
                        >
                          <div className="notifications-card-head">
                            <strong>{noticeText(n)}</strong>
                            <small>
                              {new Date(n.created_at).toLocaleString('pt-BR')} ·{' '}
                              {n.read_at ? 'Lida' : 'Não lida'}
                            </small>
                          </div>

                          <div className="notifications-card-actions">
                            {n.kind === 'request_deleted' && client && (
                              <CrossLink
                                className="notifications-action-pill"
                                to={paths.clientRequests}
                                portal="client"
                                origin={{
                                  office_id: office,
                                  label: 'Voltar às notificações',
                                }}
                                state={{ office_id: office, start_new: true }}
                                onClick={() => {
                                  if (!n.read_at) markOnOpen(office, n.id);
                                }}
                              >
                                Iniciar nova solicitação
                              </CrossLink>
                            )}
                            {isApprovalNotice(n.kind) && !client && (
                              <CrossLink
                                className="notifications-action-pill"
                                to={paths.cash}
                                origin={{
                                  office_id: office,
                                  label: 'Voltar às notificações',
                                }}
                                state={{
                                  office_id: office,
                                  tab: 'approvals',
                                  approval_id: n.approval_id ?? undefined,
                                }}
                                onClick={() => {
                                  if (!n.read_at) markOnOpen(office, n.id);
                                }}
                              >
                                Analisar autorização
                              </CrossLink>
                            )}
                            {n.can_open && n.kind !== 'request_deleted' && (
                              <CrossLink
                                className="notifications-action-link"
                                to={noticeDestination(n.kind, client)}
                                portal={client ? 'client' : 'team'}
                                origin={{
                                  office_id: office,
                                  label: 'Voltar às notificações',
                                }}
                                state={{
                                  office_id: office,
                                  request_id: n.request_id,
                                }}
                                onClick={() => {
                                  if (!n.read_at) markOnOpen(office, n.id);
                                }}
                              >
                                Abrir {n.protocol}
                              </CrossLink>
                            )}
                            {!n.read_at && (
                              <button
                                type="button"
                                className="notifications-action-btn"
                                disabled={saving}
                                onClick={() => void mark(n.id)}
                              >
                                Marcar como lida
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="notifications-footer">
                  <span className="notifications-total">
                    {formatNotificationsTotal(data.total)}
                  </span>
                </div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
