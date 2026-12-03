import { useEffect, useRef, useState, type UIEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw, X } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import { paths } from '../../app/routes';
import { CrossLink } from '../operation/CrossLink';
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

const DRAWER_AUTO_LOAD_CAP = 20;

export function NotificationDrawer({
  client,
  contexts,
  initialOffice,
  onClose,
}: {
  client: boolean;
  contexts: AccessContext[];
  initialOffice?: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const location = useLocation();
  const initialLocation = useRef(location.key);
  const markOnOpen = useNotificationRead();

  const [office, setOffice] = useState(
    () =>
      contexts.find(c => c.office_id === initialOffice)?.office_id ??
      contexts[0]?.office_id ??
      '',
  );
  const [data, setData] = useState<AccumulatedNotices>();
  const [error, setError] = useState<NotificationsError>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [saving, setSaving] = useState(false);

  const generation = useRef(0);
  const mutation = useRef<AbortController | null>(null);
  const moreController = useRef<AbortController | null>(null);
  const blocked = error?.status === 401 || error?.status === 403;

  const activeContext =
    contexts.find(c => c.office_id === office) ?? contexts[0];

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      mutation.current?.abort();
      moreController.current?.abort();
      element?.close();
    };
  }, []);

  useEffect(() => {
    if (location.key !== initialLocation.current) onClose();
  }, [location.key, onClose]);

  useEffect(() => {
    const refresh = () => setRevision(n => n + 1);
    window.addEventListener('jn:inbox-update', refresh);
    return () => window.removeEventListener('jn:inbox-update', refresh);
  }, []);

  useEffect(() => {
    if (!office || blocked) return;
    moreController.current?.abort();
    moreController.current = null;
    setLoadingMore(false);

    const controller = new AbortController();
    const current = ++generation.current;
    setPending(true);

    void collectNotificationPages(
      (page, size, sig) =>
        notificationsApi.search(office, '', 'all', 'all', page, size, sig),
      controller.signal,
      {
        batchSize: NOTIFICATIONS_BATCH_SIZE,
        cap: DRAWER_AUTO_LOAD_CAP,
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
  }, [office, revision, blocked]);

  async function loadMore() {
    if (
      !office ||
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
        '',
        'all',
        'all',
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
      if (moreController.current === controller) moreController.current = null;
    }
  }

  function handleBodyScroll(event: UIEvent<HTMLDivElement>) {
    if (!data?.has_more || loadingMore || pending || saving || blocked) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 96) {
      void loadMore();
    }
  }

  async function read(id: string) {
    if (mutation.current || blocked) return;
    const c = new AbortController();
    mutation.current = c;
    setSaving(true);
    try {
      await notificationsApi.read(office, id, c.signal);
      if (!c.signal.aborted) {
        setData(old =>
          old
            ? {
                ...old,
                unread: Math.max(0, old.unread - 1),
                items: old.items.map(n =>
                  n.id === id ? { ...n, read_at: new Date().toISOString() } : n,
                ),
              }
            : old,
        );
        noticesChanged();
        setRevision(n => n + 1);
      }
    } catch (cause) {
      if (!c.signal.aborted) {
        const e =
          cause instanceof NotificationsError
            ? cause
            : new NotificationsError(503);
        setError(e);
        if (e.status === 401 || e.status === 403) setData(undefined);
      }
    } finally {
      if (!c.signal.aborted) setSaving(false);
      if (mutation.current === c) mutation.current = null;
    }
  }

  function close() {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      className="notification-drawer"
      aria-labelledby="notification-drawer-title"
      onKeyDown={e => {
        if (e.key !== 'Tab') return;
        const items = [
          ...e.currentTarget.querySelectorAll<HTMLElement>(
            'button:not([disabled]),a[href],select:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex="0"]',
          ),
        ].filter(item => item.getClientRects().length > 0);
        const first = items[0];
        const last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }}
      onCancel={e => {
        e.preventDefault();
        close();
      }}
      onClose={onClose}
      onClick={e => {
        if (e.target === e.currentTarget) {
          const b = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < b.left ||
            e.clientX > b.right ||
            e.clientY < b.top ||
            e.clientY > b.bottom
          ) {
            close();
          }
        }
      }}
    >
      <div className="notification-drawer-heading">
        <div className="notification-drawer-title-block">
          {activeContext && (
            <span className="notification-drawer-eyebrow">
              {activeContext.office_name}
            </span>
          )}
          <h2 id="notification-drawer-title">Notificações</h2>
          {data && (
            <p className="notification-drawer-subtitle">
              {data.unread} não lidas
            </p>
          )}
        </div>
        <button
          type="button"
          className="notification-drawer-icon-btn"
          aria-label="Fechar notificações"
          onClick={close}
        >
          <X aria-hidden="true" size={20} />
        </button>
      </div>

      {contexts.length > 1 && (
        <label className="notification-drawer-office">
          <span>Escritório</span>
          <select
            value={office}
            disabled={saving}
            onChange={e => {
              setData(undefined);
              setError(undefined);
              setOffice(e.target.value);
            }}
          >
            {contexts.map(c => (
              <option key={c.office_id} value={c.office_id}>
                {c.office_name}
              </option>
            ))}
          </select>
        </label>
      )}

      <div
        className="notification-drawer-body"
        aria-busy={pending}
        onScroll={handleBodyScroll}
      >
        {error && (
          <p role="alert" className="form-feedback error notification-drawer-alert">
            {error.message}
          </p>
        )}

        {!blocked && data && !data.items.length && (
          <div className="notification-drawer-empty">
            <p className="team-empty">
              Você não tem notificações neste escritório.
            </p>
          </div>
        )}

        {!blocked && data && data.items.length > 0 && (
          <ul
            className="notification-drawer-list"
            aria-label={
              client ? 'Notificações recentes do atendimento' : 'Notificações recentes'
            }
          >
            {data.items.map(n => (
              <li
                key={n.id}
                className={`notification-drawer-card${
                  n.read_at ? '' : ' is-unread notice-unread'
                }`}
              >
                <div className="notification-drawer-card-head">
                  <strong>{noticeText(n)}</strong>
                  <small>
                    {new Date(n.created_at).toLocaleString('pt-BR')} ·{' '}
                    {n.read_at ? 'Lida' : 'Não lida'}
                  </small>
                </div>

                <div className="notification-drawer-actions">
                  {n.kind === 'request_deleted' && client && (
                    <CrossLink
                      className="notifications-action-pill"
                      to={paths.clientRequests}
                      portal="client"
                      origin={{ office_id: office }}
                      state={{ office_id: office, start_new: true }}
                      onClick={() => {
                        if (!n.read_at) markOnOpen(office, n.id);
                        close();
                      }}
                    >
                      Iniciar nova solicitação
                    </CrossLink>
                  )}
                  {isApprovalNotice(n.kind) && !client && (
                    <CrossLink
                      className="notifications-action-pill"
                      to={paths.cash}
                      origin={{ office_id: office }}
                      state={{
                        office_id: office,
                        tab: 'approvals',
                        approval_id: n.approval_id ?? undefined,
                      }}
                      onClick={() => {
                        if (!n.read_at) markOnOpen(office, n.id);
                        close();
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
                      origin={{ office_id: office }}
                      state={{ office_id: office, request_id: n.request_id }}
                      onClick={() => {
                        if (!n.read_at) markOnOpen(office, n.id);
                        close();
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
                      onClick={() => void read(n.id)}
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

      <div className="notification-drawer-footer-wrap">
        {!blocked && data && (
          <div className="notification-drawer-total-bar">
            <span className="notifications-total">
              {formatNotificationsTotal(data.total)}
            </span>
          </div>
        )}
        <div className="notification-drawer-footer">
          {!blocked && (
            <CrossLink
              className="notification-drawer-more-btn"
              to={client ? paths.clientNotifications : paths.notifications}
              portal={client ? 'client' : 'team'}
              origin={{ office_id: office }}
              state={{ office_id: office }}
              onClick={close}
            >
              Ver mais
            </CrossLink>
          )}
          <button
            type="button"
            className="notification-drawer-icon-btn"
            aria-label="Atualizar notificações"
            disabled={pending || saving || blocked}
            onClick={() => setRevision(n => n + 1)}
          >
            <RefreshCw size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
    </dialog>
  );
}
