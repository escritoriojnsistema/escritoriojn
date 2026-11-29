import { useCallback, useEffect, useRef, useState, type UIEvent } from 'react';
import type { TeamArchiveKind, TeamArchivePage } from '../../../shared/team';
import { teamRoleNames } from '../../../shared/team';
import { teamApi, teamError } from './api';
import { dateLabel } from './TeamFields';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  SETTINGS_AUTO_LOAD_CAP,
  SETTINGS_BATCH_SIZE,
  shouldLoadMoreSettingsPages,
} from '../settings/settingsListModel';

type AccumulatedLifecycle = {
  items: TeamArchivePage['items'];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
};

export function TeamLifecycleArchive({
  office,
  kind,
}: {
  office: string;
  kind: TeamArchiveKind;
}) {
  const [data, setData] = useState<AccumulatedLifecycle>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  const loadingMore = useRef(false);
  const loadKey = `${office}:${kind}:${revision}`;
  const activeKeyRef = useRef(loadKey);
  activeKeyRef.current = loadKey;

  const loadMore = useCallback(
    (nextPage: number, expectedKey: string) => {
      if (loadingMore.current || activeKeyRef.current !== expectedKey) return;
      loadingMore.current = true;
      void teamApi
        .archives(office, kind, nextPage)
        .then(value => {
          if (activeKeyRef.current !== expectedKey) return;
          setData(prev => {
            if (!prev) return prev;
            return {
              items: mergeUniqueById(prev.items, value.items),
              total: value.total,
              loadedPage: nextPage,
              lastBatchSize: value.items.length,
            };
          });
        })
        .catch(() => {
          // Keep already loaded rows on background batch failure.
        })
        .finally(() => {
          if (activeKeyRef.current === expectedKey) {
            loadingMore.current = false;
          }
        });
    },
    [office, kind],
  );

  useEffect(() => {
    loadingMore.current = false;
    const expectedKey = loadKey;
    const controller = new AbortController();
    setError('');
    void teamApi
      .archives(office, kind, 1, controller.signal)
      .then(value => {
        if (!controller.signal.aborted) {
          setData({
            items: value.items,
            total: value.total,
            loadedPage: 1,
            lastBatchSize: value.items.length,
          });
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setData(undefined);
          setError(teamError(cause).message);
        }
      });
    return () => {
      controller.abort();
      if (activeKeyRef.current === expectedKey) {
        loadingMore.current = false;
      }
    };
  }, [office, kind, loadKey]);

  useEffect(() => {
    if (!data) return;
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
  }, [data, loadKey, loadMore]);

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

  const heading =
    kind === 'expired'
      ? 'Links expirados'
      : kind === 'accepted'
        ? 'Convites arquivados'
        : 'Contas da equipe excluídas';

  return (
    <section className="retention-panel" aria-label={heading}>
      <div className="team-toolbar">
        <h2>{heading}</h2>
        <button
          type="button"
          className="team-text-button"
          onClick={() => setRevision(n => n + 1)}
        >
          Atualizar
        </button>
      </div>
      {kind === 'expired' && (
        <p className="team-hint">
          O e-mail pode receber um novo convite em Equipe e convites.
        </p>
      )}
      {error && (
        <p className="form-feedback error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          {data.items.length ? (
            <ul
              className="team-list deleted-accounts-scroll-list"
              onScroll={handleListScroll}
            >
              {data.items.map(item => (
                <li key={item.id} className="team-row">
                  <div className="team-person">
                    <strong>{item.name ?? teamRoleNames[item.role_code]}</strong>
                    {item.email && <span>{item.email}</span>}
                    <small>{dateLabel(item.at)}</small>
                  </div>
                  {kind === 'departed' ? (
                    <div className="team-row-state">
                      <small>
                        {item.archived_requests ?? 0} atendimento(s) arquivado(s)
                        {' · '}
                        {item.returned_requests ?? 0} devolvido(s) à fila
                      </small>
                      <small>
                        {item.notice === 'sent'
                          ? 'Aviso enviado'
                          : item.notice === 'pending'
                            ? 'Aviso pendente de envio'
                            : 'Envio indisponível'}
                      </small>
                    </div>
                  ) : (
                    <span>{teamRoleNames[item.role_code]}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="team-empty">Nenhum registro encontrado.</p>
          )}
          <div className="settings-list-footer">
            <span>
              {formatSettingsTotal(data.total, 'registro', 'registros')}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
