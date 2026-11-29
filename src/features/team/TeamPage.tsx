import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type UIEvent,
} from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import {
  Copy,
  LogIn,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import type {
  TeamDashboard,
  TeamInvitation,
  TeamMember,
} from '../../../shared/team';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import { OperationLayout } from '../operation/OperationLayout';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { deliveryMessage, teamApi, teamError, TeamError } from './api';
import { governanceApi, governanceError } from '../governance/api';
import { InviteForm } from './InviteForm';
import { MemberForm } from './MemberForm';
import { DelegationForm } from './DelegationForm';
import { TeamList } from './TeamList';
import { invitationLink } from './validation';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  SETTINGS_AUTO_LOAD_CAP,
  shouldLoadMoreSettingsPages,
  upsertUniqueByKey,
} from '../settings/settingsListModel';
import '../settings/settings.css';
import './team.css';

type Editor =
  | { kind: 'invite' }
  | { kind: 'member' | 'delegation'; member: TeamMember }
  | null;

type AccumulatedDashboard = {
  dashboard: TeamDashboard;
  loadedPage: number;
  lastBatchSize: number;
};

function mergeDashboards(
  previous: TeamDashboard,
  incoming: TeamDashboard,
  mode: 'append' | 'refresh-page-1',
): TeamDashboard {
  if (previous.kind === 'members' && incoming.kind === 'members') {
    const items =
      mode === 'refresh-page-1'
        ? upsertUniqueByKey(previous.items, incoming.items, m => m.id)
        : mergeUniqueById(previous.items, incoming.items);
    return { ...incoming, items };
  }
  if (previous.kind === 'invitations' && incoming.kind === 'invitations') {
    const items =
      mode === 'refresh-page-1'
        ? upsertUniqueByKey(previous.items, incoming.items, i => i.id)
        : mergeUniqueById(previous.items, incoming.items);
    return { ...incoming, items };
  }
  return incoming;
}

export default function TeamPage() {
  const auth = useAuth();
  const location = useLocation();
  const dirtyAccess = useRef(false);

  useEffect(() => {
    const update = (e: Event) => {
      dirtyAccess.current = (e as CustomEvent<boolean>).detail;
    };
    window.addEventListener('jn-access-dirty', update);
    return () => window.removeEventListener('jn-access-dirty', update);
  }, []);

  const [editorRevision, setEditorRevision] = useState(0);
  const discardAccess = () => {
    if (!dirtyAccess.current) return true;
    if (!window.confirm('Descartar alterações de acesso ainda não salvas?')) {
      return false;
    }
    setEditor(null);
    setEditorRevision(v => v + 1);
    dirtyAccess.current = false;
    return true;
  };

  const contexts = auth.contexts.filter(
    context =>
      context.role_code !== 'client' &&
      context.permissions.includes('users.manage'),
  );
  const [selectedOffice, setSelectedOffice] = useState<string>(
    typeof location.state?.office_id === 'string'
      ? location.state.office_id
      : '',
  );
  const lastOffice = useRef('');
  const context =
    contexts.find(item => item.office_id === selectedOffice) ?? contexts[0];
  const office = context?.office_id ?? '';
  const archiveScope = `${auth.status}:${office}:${context?.user_id ?? ''}:${
    context?.permissions.includes('archives.manage') ?? false
  }`;
  const archiveScopeRef = useRef(archiveScope);
  archiveScopeRef.current = archiveScope;
  const archivePending = useRef<AbortController | null>(null);

  useEffect(() => {
    archiveScopeRef.current = archiveScope;
    return () => {
      archiveScopeRef.current = '';
      archivePending.current?.abort();
    };
  }, [archiveScope]);

  const [kind, setKind] = useState<'members' | 'invitations'>('members');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [revision, setRevision] = useState(0);

  const key = `${office}:${kind}:${query}:${status}:${revision}`;
  const activeKeyRef = useRef(key);
  activeKeyRef.current = key;
  const loadingMore = useRef(false);

  const [resource, setResource] = useState<{
    key: string;
    accumulated?: AccumulatedDashboard;
    error?: TeamError;
  }>({ key: '' });
  const [editor, setEditor] = useState<Editor>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [mutationError, setMutationError] = useState<TeamError>();
  const [createdId, setCreatedId] = useState('');

  const loadMore = useCallback(
    (nextPage: number, expectedKey: string) => {
      if (
        !office ||
        auth.status !== 'authorized' ||
        loadingMore.current ||
        activeKeyRef.current !== expectedKey
      ) {
        return;
      }
      loadingMore.current = true;
      void teamApi
        .dashboard(office, kind, nextPage, query, status)
        .then(nextDashboard => {
          if (activeKeyRef.current !== expectedKey) return;
          setResource(previous => {
            if (previous.key !== expectedKey || !previous.accumulated) {
              return previous;
            }
            return {
              key: expectedKey,
              accumulated: {
                dashboard: mergeDashboards(
                  previous.accumulated.dashboard,
                  nextDashboard,
                  'append',
                ),
                loadedPage: nextPage,
                lastBatchSize: nextDashboard.items.length,
              },
            };
          });
        })
        .catch(() => {
          // Preserve already loaded rows if a background batch fails.
        })
        .finally(() => {
          if (activeKeyRef.current === expectedKey) {
            loadingMore.current = false;
          }
        });
    },
    [office, auth.status, kind, query, status],
  );

  useEffect(() => {
    if (!office || auth.status !== 'authorized') return;
    loadingMore.current = false;
    const expectedKey = key;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval = 1000;
    const deadline = Date.now() + 90_000;

    async function read(isPoll: boolean) {
      try {
        const dashboard = await teamApi.dashboard(
          office,
          kind,
          1,
          query,
          status,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setResource(previous => {
          if (
            isPoll &&
            previous.key === expectedKey &&
            previous.accumulated
          ) {
            return {
              key: expectedKey,
              accumulated: {
                ...previous.accumulated,
                dashboard: mergeDashboards(
                  previous.accumulated.dashboard,
                  dashboard,
                  'refresh-page-1',
                ),
              },
            };
          }
          return {
            key: expectedKey,
            accumulated: {
              dashboard,
              loadedPage: 1,
              lastBatchSize: dashboard.items.length,
            },
          };
        });
        if (
          dashboard.kind === 'invitations' &&
          dashboard.items.some(
            invite =>
              invite.status === 'pending' &&
              ['pending', 'sending'].includes(invite.delivery_status),
          ) &&
          Date.now() < deadline
        ) {
          timer = setTimeout(() => void read(true), interval);
          interval = Math.min(interval * 2, 10_000);
        } else if (dashboard.kind === 'invitations') {
          const deadlines = dashboard.items
            .filter(
              invite =>
                invite.status === 'pending' || invite.status === 'blocked',
            )
            .map(invite => Date.parse(invite.expires_at))
            .filter(time => Number.isFinite(time) && time > Date.now());
          if (deadlines.length) {
            timer = setTimeout(
              () => void read(true),
              Math.min(
                2_147_000_000,
                Math.max(100, Math.min(...deadlines) - Date.now() + 100),
              ),
            );
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setResource(previous => ({
            key: expectedKey,
            error: teamError(cause),
            ...(previous.key === expectedKey
              ? { accumulated: previous.accumulated }
              : {}),
          }));
        }
      }
    }

    void read(false);
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (activeKeyRef.current === expectedKey) {
        loadingMore.current = false;
      }
    };
  }, [office, kind, query, status, revision, auth.status, key]);

  useEffect(() => {
    if (!office) return;
    if (lastOffice.current && lastOffice.current !== office) {
      setEditor(null);
      setFeedback('');
      setMutationError(undefined);
      setCreatedId('');
    }
    lastOffice.current = office;
  }, [office]);

  const accumulated = resource.key === key ? resource.accumulated : undefined;
  const dashboard = accumulated?.dashboard;
  const error = resource.key === key ? resource.error : undefined;

  useEffect(() => {
    if (!accumulated || !dashboard) return;
    if (
      shouldLoadMoreSettingsPages({
        loadedCount: dashboard.items.length,
        total: dashboard.total,
        lastBatchSize: accumulated.lastBatchSize,
        pageSize: dashboard.page_size,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      })
    ) {
      loadMore(accumulated.loadedPage + 1, key);
    }
  }, [accumulated, dashboard, key, loadMore]);

  function handleRosterScroll(event: UIEvent<HTMLDivElement>) {
    if (!accumulated || !dashboard) return;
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
        loadedCount: dashboard.items.length,
        total: dashboard.total,
        lastBatchSize: accumulated.lastBatchSize,
        pageSize: dashboard.page_size,
      })
    ) {
      loadMore(accumulated.loadedPage + 1, key);
    }
  }

  function reload() {
    setRevision(value => value + 1);
    setMutationError(undefined);
  }
  function showError(cause: unknown) {
    setFeedback('');
    setMutationError(teamError(cause));
  }
  function saved() {
    setEditor(null);
    setFeedback(
      'Acesso atualizado. As permissões serão verificadas novamente na próxima operação.',
    );
    reload();
    auth.refresh();
  }
  function changeTab(next: 'members' | 'invitations') {
    if (!discardAccess()) return;
    setKind(next);
    setQuery('');
    setQueryInput('');
    setStatus('all');
    setEditor(null);
    setFeedback('');
    setMutationError(undefined);
    setCreatedId('');
  }
  async function copyLink(id: string) {
    try {
      await navigator.clipboard.writeText(
        invitationLink(window.location.origin, id),
      );
      setFeedback(
        'Link copiado. Este endereço exige o acesso pelo e-mail de convite.',
      );
    } catch {
      setFeedback(
        'Não foi possível copiar o link. Use o e-mail de convite ou tente novamente.',
      );
    }
  }
  async function send(invite: TeamInvitation) {
    if (!discardAccess()) return;
    if (busy) return;
    setBusy(true);
    setMutationError(undefined);
    setFeedback('');
    try {
      const result = await teamApi.send(invite.id, office);
      setFeedback(deliveryMessage(result.delivery));
      reload();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(invite: TeamInvitation) {
    if (!discardAccess()) return;
    if (
      busy ||
      !window.confirm(
        'Revogar este convite? O link não poderá mais ser aceito.',
      )
    ) {
      return;
    }
    setBusy(true);
    setMutationError(undefined);
    setFeedback('');
    try {
      await teamApi.revokeInvitation(invite.id, office);
      setFeedback('Convite revogado.');
      reload();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  async function archive(member: TeamMember) {
    if (!discardAccess()) return;
    if (
      busy ||
      !window.confirm(
        `Arquivar o acesso de ${member.name || member.email}? O vínculo será desativado e o histórico será preservado.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setMutationError(undefined);
    setFeedback('');
    const started = archiveScope;
    const controller = new AbortController();
    archivePending.current = controller;
    try {
      await governanceApi.archive(office, member.id, controller.signal);
      if (controller.signal.aborted || archiveScopeRef.current !== started) {
        return;
      }
      setFeedback(
        'Acesso arquivado. Consulte Arquivados para restaurar a referência, mantendo o acesso inativo.',
      );
      reload();
      auth.refresh();
    } catch (cause) {
      if (!controller.signal.aborted && archiveScopeRef.current === started) {
        showError(new TeamError(governanceError(cause).status));
      }
    } finally {
      setBusy(false);
    }
  }
  async function archiveInvitation(invite: TeamInvitation) {
    if (busy || !discardAccess()) return;
    setBusy(true);
    setMutationError(undefined);
    setFeedback('');
    try {
      await teamApi.archiveInvitation(invite.id, office);
      setFeedback('Convite aceito movido para Arquivados.');
      reload();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  async function depart(member: TeamMember) {
    if (
      busy ||
      !discardAccess() ||
      !window.confirm(
        `Excluir a conta de ${member.name || member.email} deste escritório? O acesso será encerrado. Os atendimentos encerrados serão arquivados e os pendentes voltarão à fila.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setMutationError(undefined);
    setFeedback('');
    try {
      const result = await teamApi.depart(member.id, office);
      setFeedback(
        `Acesso encerrado. ${result.archived_requests ?? 0} atendimento(s) arquivado(s) e ${result.returned_requests ?? 0} devolvido(s) à fila. Acompanhe o aviso em Arquivados.`,
      );
      reload();
      auth.refresh();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  function search(event: FormEvent) {
    event.preventDefault();
    if (!discardAccess()) return;
    setQuery(queryInput.trim());
  }

  if (auth.status === 'loading') return <OperationalFeedback status="loading" />;
  if (auth.status === 'signedOut' || auth.status === 'expired') {
    return (
      <Navigate
        replace
        to={paths.team}
        state={auth.status === 'expired' ? { sessionExpired: true } : null}
      />
    );
  }
  if (!context || auth.status !== 'authorized') {
    return (
      <OperationalFeedback
        status={auth.status === 'unavailable' ? 'unavailable' : 'denied'}
      />
    );
  }

  const fatal = [error, mutationError].find(
    item => item?.status === 401 || item?.status === 403,
  );

  return (
    <OperationLayout busy={busy} viewportLock>
      <div
        className={`team-main is-viewport-screen${
          editor ? ' team-editing' : ''
        }`}
      >
        <div className="settings-header-row">
          <header className="team-header">
            <div>
              <p className="eyebrow">{context.office_name}</p>
              <h1>Equipe e convites</h1>
              <p>Gerencie pessoas, acessos e convites do escritório.</p>
            </div>
          </header>
          {contexts.length > 1 && (
            <label className="settings-office-select" htmlFor="team-office">
              <span>Escritório</span>
              <select
                id="team-office"
                disabled={busy}
                value={office}
                onChange={event => {
                  if (!discardAccess()) return;
                  setSelectedOffice(event.target.value);
                }}
              >
                {contexts.map(item => (
                  <option key={item.office_id} value={item.office_id}>
                    {item.office_name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {fatal ? (
          <div className="team-empty">
            <p role="alert" className="form-feedback error">
              {fatal.message}
            </p>
            {fatal.status === 401 ? (
              <Link className="primary-button" to={paths.team}>
                <LogIn size={18} aria-hidden="true" />
                Entrar novamente
              </Link>
            ) : (
              <button
                className="primary-button"
                onClick={() => {
                  reload();
                  auth.refresh();
                }}
              >
                <RefreshCw size={18} aria-hidden="true" />
                Verificar acesso novamente
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="team-toolbar">
              <div
                className="team-tabs"
                role="tablist"
                aria-label="Gestão da equipe"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === 'members'}
                  aria-controls="team-results"
                  id="tab-members"
                  onClick={() => changeTab('members')}
                >
                  <Users size={18} aria-hidden="true" />
                  Equipe{dashboard && ` (${dashboard.counts.members})`}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === 'invitations'}
                  aria-controls="team-results"
                  id="tab-invitations"
                  onClick={() => changeTab('invitations')}
                >
                  <Mail size={18} aria-hidden="true" />
                  Convites{dashboard && ` (${dashboard.counts.invitations})`}
                </button>
              </div>
              <button
                type="button"
                className="primary-button"
                aria-label="Novo convite"
                title="Novo convite"
                disabled={!dashboard || busy}
                onClick={() => {
                  if (discardAccess()) setEditor({ kind: 'invite' });
                  setFeedback('');
                  setMutationError(undefined);
                  setCreatedId('');
                }}
              >
                <Plus size={18} aria-hidden="true" />
                <span className="team-button-label">Novo convite</span>
              </button>
            </div>

            {mutationError && (
              <p className="form-feedback error" role="alert">
                {mutationError.message}
              </p>
            )}

            <div className="team-workspace">
              <section
                className="team-roster"
                id="team-results"
                role="tabpanel"
                aria-labelledby={`tab-${kind}`}
              >
                <form className="team-filters" onSubmit={search}>
                  <label className="team-field" htmlFor="team-search">
                    Buscar por nome ou e-mail
                    <input
                      id="team-search"
                      type="search"
                      maxLength={120}
                      autoComplete="off"
                      value={queryInput}
                      onChange={event => setQueryInput(event.target.value)}
                    />
                  </label>
                  <label className="team-field" htmlFor="team-status">
                    Estado
                    <select
                      id="team-status"
                      value={status}
                      onChange={event => {
                        if (!discardAccess()) return;
                        setStatus(event.target.value);
                      }}
                    >
                      <option value="all">Todos</option>
                      {kind === 'members' ? (
                        <>
                          <option value="active">Ativos</option>
                          <option value="inactive">Inativos</option>
                        </>
                      ) : (
                        <>
                          <option value="pending">Pendentes</option>
                          <option value="accepted">Aceitos</option>
                          <option value="revoked">Revogados</option>
                          <option value="blocked">Bloqueados</option>
                        </>
                      )}
                    </select>
                  </label>
                  <button className="secondary-button" type="submit">
                    <Search size={18} aria-hidden="true" />
                    Buscar
                  </button>
                </form>

                {feedback && (
                  <div role="status" className="form-feedback">
                    {feedback}
                    {createdId &&
                      dashboard?.kind === 'invitations' &&
                      dashboard.items.some(
                        invite =>
                          invite.id === createdId &&
                          invite.status === 'pending',
                      ) && (
                        <button
                          type="button"
                          className="team-text-button"
                          onClick={() => void copyLink(createdId)}
                        >
                          <Copy size={16} aria-hidden="true" />
                          Copiar link do convite
                        </button>
                      )}
                  </div>
                )}

                {error && dashboard && (
                  <p className="form-feedback error" role="alert">
                    {error.message}
                  </p>
                )}

                {error && !dashboard ? (
                  <div className="team-empty">
                    <p role="alert" className="form-feedback error">
                      {error.message}
                    </p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => {
                        if (discardAccess()) reload();
                      }}
                    >
                      <RefreshCw size={18} aria-hidden="true" />
                      Tentar novamente
                    </button>
                  </div>
                ) : !dashboard ? null : (
                  <div className="team-roster-card">
                    <div
                      className="team-roster-scroll"
                      onScroll={handleRosterScroll}
                    >
                      <TeamList
                        dashboard={dashboard}
                        busy={busy}
                        ownUser={context.user_id}
                        onDepart={
                          context.role_code === 'owner'
                            ? member => void depart(member)
                            : undefined
                        }
                        onArchiveInvitation={invite =>
                          void archiveInvitation(invite)
                        }
                        onArchive={
                          context.permissions.includes('archives.manage')
                            ? member => void archive(member)
                            : undefined
                        }
                        onEdit={member => {
                          if (!discardAccess()) return;
                          setEditor({ kind: 'member', member });
                          setMutationError(undefined);
                        }}
                        onDelegate={member => {
                          if (!discardAccess()) return;
                          setEditor({ kind: 'delegation', member });
                          setMutationError(undefined);
                        }}
                        onSend={invite => void send(invite)}
                        onRevoke={invite => void revoke(invite)}
                        onCopy={id => void copyLink(id)}
                      />
                    </div>
                    <div className="settings-list-footer">
                      <span>
                        {formatSettingsTotal(
                          dashboard.total,
                          'registro',
                          'registros',
                        )}
                      </span>
                    </div>
                  </div>
                )}
              </section>

              {editor && dashboard && (
                <div className="team-editor-slot">
                  {editor.kind === 'invite' ? (
                    <InviteForm
                      key={`${office}:${editorRevision}`}
                      office={office}
                      scope={dashboard.scope}
                      onClose={() => setEditor(null)}
                      onError={showError}
                      onCreated={(id, delivery) => {
                        setEditor(null);
                        setKind('invitations');
                        setQuery('');
                        setQueryInput('');
                        setStatus('all');
                        setCreatedId(id);
                        setFeedback(deliveryMessage(delivery));
                        reload();
                      }}
                    />
                  ) : editor.kind === 'member' ? (
                    <MemberForm
                      key={`${editor.member.id}:${editorRevision}`}
                      member={editor.member}
                      office={office}
                      scope={dashboard.scope}
                      categories={dashboard.category_catalog}
                      onClose={() => setEditor(null)}
                      onSaved={saved}
                      onError={showError}
                    />
                  ) : (
                    <DelegationForm
                      key={`${editor.member.id}:${editorRevision}`}
                      member={editor.member}
                      office={office}
                      scope={dashboard.scope}
                      onClose={() => setEditor(null)}
                      onSaved={saved}
                      onError={showError}
                    />
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </OperationLayout>
  );
}
