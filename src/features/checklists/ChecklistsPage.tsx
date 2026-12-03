import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import type { AccessContext } from '../../../shared/access';
import type { ChecklistView } from '../../../shared/checklists';
import type { RequestOption } from '../../../shared/requests';
import { paths } from '../../app/routes';
import { useAuth } from '../auth/AuthProvider';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { CrossLink } from '../operation/CrossLink';
import {
  consumePendingReturnPatch,
  useCrossNavigation,
} from '../operation/navigationHistory';
import { RequestPicker } from '../requests/RequestPicker';
import { requestsApi, type RequestsError } from '../requests/api';
import type { AttachmentsError } from '../attachments/api';
import { checklistsApi, checklistsError, ChecklistsError } from './api';
import { ChecklistRequestPicker } from './ChecklistRequestPicker';
import { ChecklistEntries, ChecklistHistory } from './ChecklistEntries';
import { ChecklistModel } from './ChecklistModel';
import '../team/team.css';
import '../customers/customers.css';
import '../services/services.css';
import '../requests/requests.css';
import './checklists.css';

export default function ChecklistsPage() {
  const auth = useAuth();
  const location = useLocation();
  const [selected, setSelected] = useState<string>('');
  const contexts = auth.contexts.filter(
    c =>
      c.role_code !== 'client' &&
      c.permissions.includes('requests.read') &&
      c.permissions.includes('checklists.read'),
  );
  const context =
    contexts.find(
      c => c.office_id === (selected || location.state?.office_id),
    ) ?? contexts[0];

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
  if (auth.status !== 'authorized' || !context) {
    return (
      <OperationalFeedback
        status={auth.status === 'unavailable' ? 'unavailable' : 'denied'}
      />
    );
  }

  return (
    <Workspace
      key={`${auth.sessionKey}:${context.office_id}:${context.role_code}:${context.permissions
        .slice()
        .sort()
        .join(',')}`}
      context={context}
      contexts={contexts}
      initialRequest={
        location.state?.office_id === context.office_id &&
        typeof location.state?.request_id === 'string'
          ? location.state.request_id
          : ''
      }
      onOffice={setSelected}
    />
  );
}

function Workspace({
  context,
  contexts,
  initialRequest,
  onOffice,
}: {
  context: AccessContext;
  contexts: AccessContext[];
  initialRequest: string;
  onOffice: (id: string) => void;
}) {
  const { syncCurrentState, location } = useCrossNavigation('team');
  const office = context.office_id;
  const [request, setRequest] = useState(initialRequest);
  useEffect(() => {
    const pendingPatch = consumePendingReturnPatch(location.pathname);
    const merged: Record<string, unknown> = {
      ...(location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : {}),
      ...(pendingPatch ?? {}),
    };
    if (
      (!merged.office_id || merged.office_id === office) &&
      typeof merged.request_id === 'string' &&
      merged.request_id.length === 36
    ) {
      setRequest(merged.request_id);
    }
  }, [location.key, location.pathname, office]);
  useEffect(() => {
    syncCurrentState({ office_id: office, request_id: request || undefined });
  }, [office, request, syncCurrentState]);
  const [item, setItem] = useState<string | null>(null);
  const [data, setData] = useState<ChecklistView>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ChecklistsError>();
  const [feedback, setFeedback] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [assignee, setAssignee] = useState<RequestOption>();
  const [reason, setReason] = useState('');

  const alive = useRef(true);
  const pending = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pending.current?.abort();
    };
  }, []);

  const fail = useCallback(
    (cause: ChecklistsError | RequestsError | AttachmentsError) => {
      const e =
        cause instanceof ChecklistsError
          ? cause
          : new ChecklistsError(cause.status, cause.code);
      setError(e);
      if (e.status === 404) {
        generation.current++;
        pending.current?.abort();
        setData(undefined);
        setRequest('');
        setItem(null);
        setAssignee(undefined);
        setReason('');
      }
      if (e.status === 401 || e.status === 403) {
        generation.current++;
        setBlocked(true);
        setData(undefined);
        setRequest('');
        setAssignee(undefined);
        setReason('');
        pending.current?.abort();
      }
    },
    [],
  );

  useEffect(() => {
    if (blocked || !request) return;
    const controller = new AbortController();
    const started = generation.current;
    void checklistsApi
      .view(office, request, item, controller.signal)
      .then(v => {
        if (!controller.signal.aborted && generation.current === started) {
          setData(v);
          setError(undefined);
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted && generation.current === started) {
          fail(checklistsError(cause));
        }
      });
    return () => controller.abort();
  }, [office, request, item, revision, blocked, fail]);

  const run = useCallback(
    <T,>(
      work: (signal: AbortSignal) => Promise<T>,
      accept: (result: T) => void,
    ) => {
      if (busyRef.current || blocked) return;
      const controller = new AbortController();
      const started = ++generation.current;
      pending.current = controller;
      busyRef.current = true;
      setBusy(true);
      setError(undefined);
      setFeedback('');
      void work(controller.signal)
        .then(v => {
          if (
            alive.current &&
            !controller.signal.aborted &&
            generation.current === started
          ) {
            accept(v);
          }
        })
        .catch(cause => {
          if (
            alive.current &&
            !controller.signal.aborted &&
            generation.current === started
          ) {
            fail(
              cause instanceof ChecklistsError
                ? cause
                : typeof cause === 'object' && cause && 'status' in cause
                  ? (cause as RequestsError)
                  : checklistsError(cause),
            );
          }
        })
        .finally(() => {
          if (alive.current && pending.current === controller) {
            pending.current = null;
            busyRef.current = false;
            setBusy(false);
          }
        });
    },
    [blocked, fail],
  );

  function select(id: string, confirmed = false) {
    if (busyRef.current && !confirmed) return;
    generation.current++;
    setRequest(id);
    setItem(null);
    setData(undefined);
    setError(undefined);
    setFeedback('');
    setAssignee(undefined);
    setReason('');
  }

  function accept(v: ChecklistView) {
    setData(v);
    setFeedback('Decisão registrada com autor e motivo.');
  }

  const instance = data?.instance;
  const canUpdate =
    context.permissions.includes('checklists.update') && !data?.following_only;
  const canManage = context.permissions.includes('checklists.manage');

  const officeSelector =
    contexts.length > 1 ? (
      <label className="services-office-select" htmlFor="checklists-office">
        <span>Escritório</span>
        <select
          id="checklists-office"
          value={office}
          disabled={busy}
          onChange={e => onOffice(e.target.value)}
        >
          {contexts.map(c => (
            <option key={c.office_id} value={c.office_id}>
              {c.office_name}
            </option>
          ))}
        </select>
      </label>
    ) : undefined;

  const followup =
    data &&
    instance &&
    instance.can_update && (
      <details className="service-section">
        <summary>Avisar e encaminhar responsável</summary>
        <p className="customer-note">
          O aviso usa texto genérico. Encaminhar conserva o criador e não decide
          aprovação ou status.
        </p>
        <div className="service-panel-actions">
          <button
            type="button"
            className="services-secondary-btn"
            disabled={
              busy || !data.assignee_id || instance.pending + instance.received === 0
            }
            onClick={() =>
              run(
                signal => checklistsApi.notify(office, instance.id, signal),
                () =>
                  setFeedback(
                    'Aviso interno registrado; evento repetido não duplica alerta.',
                  ),
              )
            }
          >
            Avisar responsável
          </button>
        </div>
        {data.can_transfer && (
          <form
            className="checklist-transfer-form"
            onSubmit={e => {
              e.preventDefault();
              if (!assignee || reason.trim().length < 5) {
                setError(new ChecklistsError(422));
                return;
              }
              run(
                signal =>
                  requestsApi.mutate(
                    office,
                    request,
                    data.request_version,
                    {
                      kind: 'transfer',
                      assignee_id: assignee.id,
                      reason: reason.trim(),
                    },
                    signal,
                  ),
                result => {
                  if ('access_lost' in result) {
                    select('', true);
                    setFeedback('Atendimento encaminhado e fora do seu escopo.');
                    return;
                  }
                  setData(v =>
                    v
                      ? {
                          ...v,
                          request_version: result.portal
                            ? v.request_version
                            : result.version,
                          assignee_id: result.portal
                            ? v.assignee_id
                            : result.assignee_id,
                          following_only: true,
                          can_transfer: false,
                          instance: v.instance
                            ? {
                                ...v.instance,
                                can_update: false,
                                can_waive: false,
                              }
                            : null,
                        }
                      : v,
                  );
                  setAssignee(undefined);
                  setReason('');
                  setFeedback(
                    'Atendimento encaminhado e aviso interno registrado.',
                  );
                },
              );
            }}
            noValidate
          >
            <fieldset disabled={busy}>
              <RequestPicker
                office={office}
                kind="assignees"
                label="novo responsável"
                value={assignee}
                busy={busy}
                onSelect={setAssignee}
                onFailure={fail}
              />
              <label className="team-field">
                Motivo do encaminhamento
                <input
                  maxLength={500}
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                />
              </label>
              <div className="service-panel-actions">
                <button
                  type="submit"
                  className="services-primary-btn"
                  disabled={busy}
                >
                  Encaminhar atendimento
                </button>
              </div>
            </fieldset>
          </form>
        )}
      </details>
    );

  return (
    <OperationLayout office={office} busy={busy} viewportLock>
      <div className="checklists-main is-viewport-screen">
        <OperationHeading
          context={context}
          showRole={false}
          title="Checklist"
          description="Modelos e pendências por serviço ou documento."
          action={officeSelector}
        />

        {blocked ? (
          <div className="services-empty-card">
            <div className="team-empty">
              <p role="alert" className="form-feedback error">
                {error?.message}
              </p>
              <Link to={paths.team} className="services-primary-btn">
                Verificar acesso
              </Link>
            </div>
          </div>
        ) : (
          <>
            {request && (
              <div className="checklists-subview-bar">
                <button
                  type="button"
                  data-operation-local-return
                  className="services-subview-back"
                  disabled={busy}
                  onClick={() => select('')}
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                  Trocar solicitação
                </button>
                <div className="checklists-subview-meta">
                  <span className="checklist-protocol-pill">
                    {data?.protocol ?? 'Atendimento selecionado'}
                  </span>
                  <button
                    type="button"
                    className="services-circle-btn"
                    aria-label="Atualizar checklist"
                    title="Atualizar checklist"
                    disabled={busy}
                    onClick={() => setRevision(n => n + 1)}
                  >
                    <RefreshCw size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {feedback && (
              <p
                role="status"
                className="form-feedback services-inline-feedback"
              >
                {feedback}
              </p>
            )}

            {error && (
              <div className="services-inline-error">
                <p role="alert" className="form-feedback error">
                  {error.message}
                </p>
                <button
                  type="button"
                  className="services-secondary-btn"
                  disabled={busy}
                  onClick={() => {
                    setRevision(n => n + 1);
                    setError(undefined);
                  }}
                >
                  Atualizar estado
                </button>
              </div>
            )}

            <div className="checklists-body-scroll">
              {!request ? (
                <>
                  {canManage && (
                    <ChecklistModel
                      office={office}
                      busy={busy}
                      canServices={context.permissions.includes('services.read')}
                      run={run}
                      onFailure={fail}
                      open
                    />
                  )}
                  <ChecklistRequestPicker
                    office={office}
                    busy={busy}
                    onSelect={select}
                    onFailure={fail}
                  />
                </>
              ) : (
                <>
                  {data && (
                    <section className="checklist-workspace">
                      {data.items.length > 0 ? (
                        <label className="team-field checklist-item-field">
                          Item do atendimento
                          <select
                            value={data.selected_item_id ?? ''}
                            disabled={busy}
                            onChange={e => {
                              generation.current++;
                              setItem(e.target.value);
                              setData(undefined);
                              setError(undefined);
                              setFeedback('');
                            }}
                          >
                            {data.items.map(i => (
                              <option key={i.id} value={i.id}>
                                {i.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <p className="customer-note">
                          Atendimento ainda sem itens. Faça a classificação no
                          fluxo de solicitações.{' '}
                          <CrossLink
                            to={paths.requests}
                            origin={{ office_id: office, request_id: request, label: 'Voltar ao checklist' }}
                            state={{ office_id: office, request_id: request }}
                          >
                            Ir para solicitações
                          </CrossLink>
                        </p>
                      )}

                      {data.following_only && (
                        <p className="customer-note">
                          Você está acompanhando. Somente o responsável atual
                          pode decidir o checklist.{' '}
                          <CrossLink
                            to={paths.requests}
                            origin={{ office_id: office, request_id: request, label: 'Voltar ao checklist' }}
                            state={{ office_id: office, request_id: request }}
                          >
                            Ver atendimento e opções
                          </CrossLink>
                        </p>
                      )}
                      {data.closed && (
                        <p className="customer-note">
                          Atendimento encerrado; somente consulta.
                        </p>
                      )}
                      {data.origin === 'presencial' && (
                        <p className="checklist-origin">
                          Atendimento presencial: o sistema aplica somente o
                          checklist interno, pois a abertura é feita pela
                          equipe.
                        </p>
                      )}

                      {instance ? (
                        <>
                          <div className="checklist-subheading">
                            <h2>{instance.name}</h2>
                            <span>{instance.source}</span>
                          </div>
                          <ChecklistEntries
                            key={`${instance.id}:${instance.history[0]?.id ?? ''}`}
                            office={office}
                            request={request}
                            item={data.selected_item_id!}
                            instance={instance}
                            busy={busy}
                            canFiles={context.permissions.includes('files.read')}
                            onFailure={fail}
                            onSave={(entry, status, file, reasonText) =>
                              run(
                                signal =>
                                  checklistsApi.update(
                                    office,
                                    entry.id,
                                    entry.version,
                                    status,
                                    file,
                                    reasonText,
                                    signal,
                                  ),
                                accept,
                              )
                            }
                          />
                        </>
                      ) : (
                        data.selected_item_id && (
                          <div className="checklist-empty">
                            <p className="customer-note">
                              Nenhum checklist aplicado. Aplique o modelo
                              vigente ou o checklist capturado no catálogo; se
                              vazio, publique um modelo abaixo.
                            </p>
                            {canUpdate && !data.closed && (
                              <button
                                type="button"
                                className="services-primary-btn"
                                disabled={busy}
                                onClick={() =>
                                  run(
                                    signal =>
                                      checklistsApi.apply(
                                        office,
                                        request,
                                        data.selected_item_id!,
                                        signal,
                                      ),
                                    v => {
                                      setData(v);
                                      setFeedback(
                                        'Checklist capturado para este item.',
                                      );
                                    },
                                  )
                                }
                              >
                                Aplicar checklist
                              </button>
                            )}
                          </div>
                        )
                      )}
                    </section>
                  )}

                  {(instance || canManage) && (
                    <section className="services-panel-card checklist-extras-card">
                      <details className="service-section checklist-extras">
                        <summary>Histórico e outras opções</summary>
                        {instance && <ChecklistHistory instance={instance} />}
                        {followup}
                      </details>
                    </section>
                  )}

                  {canManage && (
                    <ChecklistModel
                      office={office}
                      busy={busy}
                      canServices={context.permissions.includes('services.read')}
                      run={run}
                      onFailure={fail}
                    />
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </OperationLayout>
  );
}
