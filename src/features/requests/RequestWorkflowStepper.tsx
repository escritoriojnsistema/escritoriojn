import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Check,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  FileText,
  Lock,
  PackageCheck,
  Paperclip,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { RequestDetail } from '../../../shared/requests';
import {
  DELIVERY_CHANNEL_DESCRIPTIONS,
  DELIVERY_CHANNEL_LABELS,
  REQUEST_WORKFLOW_STAGES,
  REQUEST_WORKFLOW_STAGE_META,
  type DeliveryChannel,
  type RequestWorkflowStage,
  type RequestWorkflowState,
  type RequestWorkflowTransitionInput,
} from '../../../shared/requestWorkflow';
import { paths } from '../../app/routes';
import { CrossLink } from '../operation/CrossLink';
import { cashMoney } from '../cash/CashSessions';
import { noticesChanged } from '../notifications/api';
import { requestsApi, requestsError, type RequestsError } from './api';

const ORIGIN_NAMES = {
  portal: 'Portal do cliente',
  presencial: 'Atendimento presencial',
  whatsapp: 'WhatsApp',
} as const;

const ROLE_NAMES = {
  owner: 'Super administrador',
  admin: 'Administrador',
  employee: 'Funcionário',
  client: 'Cliente',
} as const;

const ACCESS_MODE_NAMES = {
  edit: 'Execução liberada',
  read: 'Somente leitura',
  denied: 'Categoria bloqueada',
} as const;

const ACTION_EVENT_LABELS: Record<string, string> = {
  start_execution: 'Execução iniciada',
  submit_review: 'Enviado para revisão',
  approve_review: 'Revisão aprovada → Pagamento',
  return_to_execution: 'Devolvido para execução',
  confirm_payment_gate: 'Pagamento conferido no Caixa',
  confirm_delivery: 'Entrega registrada',
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '';
  return new Date(value).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function stageIndex(stage: RequestWorkflowStage): number {
  return REQUEST_WORKFLOW_STAGES.indexOf(stage);
}

function stageStatus(
  step: RequestWorkflowStage,
  current: RequestWorkflowStage,
  delivered: boolean,
): 'completed' | 'current' | 'upcoming' {
  if (delivered) return 'completed';
  const sIdx = stageIndex(step);
  const cIdx = stageIndex(current);
  if (sIdx < cIdx) return 'completed';
  if (sIdx === cIdx) return 'current';
  return 'upcoming';
}

function stageIcon(step: RequestWorkflowStage) {
  switch (step) {
    case 'inicio':
      return Play;
    case 'execucao':
      return Wrench;
    case 'revisao':
      return ShieldCheck;
    case 'pagamento':
      return Banknote;
    case 'entrega':
      return PackageCheck;
  }
}

export function RequestWorkflowStepper({
  office,
  data,
  permissions,
  busy: parentBusy,
  refreshSignal = 0,
  originFilters,
  onOpenManualPayment,
  onWorkflowUpdated,
  onFailure,
  onPendingChange,
}: {
  office: string;
  data: RequestDetail;
  permissions: string[];
  busy: boolean;
  refreshSignal?: number;
  originFilters?: { scope?: string; status?: string; query?: string };
  onOpenManualPayment?: () => void;
  onWorkflowUpdated?: () => void;
  onFailure: (failure: RequestsError) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [workflow, setWorkflow] = useState<RequestWorkflowState | null>(
    data.workflow ?? null,
  );
  const [loading, setLoading] = useState(!data.workflow);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [note, setNote] = useState('');
  const [returning, setReturning] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [deliveryChannel, setDeliveryChannel] =
    useState<DeliveryChannel>('presencial_imediata');
  const [recipientName, setRecipientName] = useState('');
  const [confirmRecipient, setConfirmRecipient] = useState(false);

  const [reloadTick, setReloadTick] = useState(0);
  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null);
  const aliveRef = useRef(true);
  const requestVersion = data.portal ? 0 : data.version;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(prev => prev || !workflow);
    setLoadError('');
    requestsApi
      .workflowState(office, data.id, controller.signal)
      .then(state => {
        if (!aliveRef.current || controller.signal.aborted) return;
        setWorkflow(state);
        setLoading(false);
        setDeliveryChannel(prev =>
          state.authority.allowed_delivery_channels.includes(prev)
            ? prev
            : state.authority.default_delivery_channel,
        );
      })
      .catch(cause => {
        if (!aliveRef.current || controller.signal.aborted) return;
        const err = requestsError(cause);
        setLoading(false);
        if (err.status === 401 || err.status === 403) {
          onFailure(err);
          return;
        }
        setLoadError(err.message);
      });
    return () => controller.abort();
  }, [office, data.id, requestVersion, refreshSignal, reloadTick]);

  useEffect(() => {
    setNote('');
    setReturning(false);
    setReturnReason('');
    setConfirmRecipient(false);
    setActionError('');
    idempotencyRef.current = null;
  }, [data.id, workflow?.current_stage, workflow?.delivered]);

  useEffect(() => {
    if (!data.portal && data.customer_name && !recipientName) {
      setRecipientName(data.customer_name);
    }
  }, [data.portal, !data.portal ? data.customer_name : null]);

  const runTransition = useCallback(
    async (
      input: Omit<RequestWorkflowTransitionInput, 'expected_version'>,
      successMessage: string,
    ) => {
      if (!workflow || submitting || parentBusy || data.portal) return;
      setActionError('');
      setFeedback('');

      const transition: RequestWorkflowTransitionInput = {
        ...input,
        expected_version: workflow.version,
      };
      const signature = JSON.stringify({ id: data.id, transition });
      if (idempotencyRef.current?.signature !== signature) {
        idempotencyRef.current = {
          signature,
          key: crypto.randomUUID(),
        };
      }
      const idempotencyKey = idempotencyRef.current.key;

      setSubmitting(true);
      onPendingChange?.(true);
      try {
        const next = await requestsApi.workflowTransition(
          office,
          data.id,
          transition,
          idempotencyKey,
        );
        if (!aliveRef.current) return;
        idempotencyRef.current = null;
        setWorkflow(next);
        setFeedback(successMessage);
        setNote('');
        setReturning(false);
        setReturnReason('');
        setConfirmRecipient(false);
        noticesChanged();
        onWorkflowUpdated?.();
      } catch (cause) {
        if (!aliveRef.current) return;
        const err = requestsError(cause);
        if (err.status === 401 || err.status === 403) {
          idempotencyRef.current = null;
          onFailure(err);
          return;
        }
        if (err.status === 409) {
          idempotencyRef.current = null;
          setActionError(err.message);
          setReloadTick(n => n + 1);
          return;
        }
        setActionError(err.message);
      } finally {
        if (aliveRef.current) {
          setSubmitting(false);
          onPendingChange?.(false);
        }
      }
    },
    [
      workflow,
      submitting,
      parentBusy,
      data.portal,
      data.id,
      office,
      onFailure,
      onPendingChange,
      onWorkflowUpdated,
    ],
  );

  if (!data.portal && data.status === 'cancelado') {
    return null;
  }

  if (loading && !workflow) {
    return (
      <section
        className="workflow-stepper"
        aria-label="Fluxo sequencial da solicitação"
      >
        <div className="workflow-stepper-head">
          <h2>Fluxo sequencial do atendimento</h2>
          <span className="workflow-stepper-meta">
            Consultando etapas do atendimento.
          </span>
        </div>
      </section>
    );
  }

  if (loadError && !workflow) {
    return (
      <section
        className="workflow-stepper"
        aria-label="Fluxo sequencial da solicitação"
      >
        <div className="workflow-stepper-head">
          <h2>Fluxo sequencial do atendimento</h2>
          <button
            type="button"
            className="workflow-refresh-btn"
            onClick={() => setReloadTick(n => n + 1)}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>Atualizar etapas</span>
          </button>
        </div>
        <p role="alert" className="form-feedback error">
          {loadError}
        </p>
      </section>
    );
  }

  if (!workflow || workflow.cancelled) return null;

  const isDisabled = submitting || parentBusy;
  const currentMeta = REQUEST_WORKFLOW_STAGE_META[workflow.current_stage];
  const lastReturnEvent =
    workflow.current_stage === 'execucao'
      ? workflow.events.find(ev => ev.action === 'return_to_execution')
      : undefined;

  const canOpenCashModule =
    !data.portal &&
    (permissions.includes('cash.read') ||
      (permissions.includes('requests.read') &&
        permissions.includes('charges.read')));
  const canOpenChargesInCash =
    !data.portal &&
    permissions.includes('requests.read') &&
    permissions.includes('charges.read');
  const canFilesLink =
    !data.portal &&
    permissions.includes('files.read') &&
    permissions.includes('requests.read');
  const canChecklistLink =
    !data.portal && permissions.includes('checklists.read');
  const canDocumentsLink =
    !data.portal && permissions.includes('documents.read');
  const originContext = {
    office_id: office,
    request_id: data.id,
    protocol: data.protocol,
    ...(originFilters?.scope ? { scope: originFilters.scope } : {}),
    ...(originFilters?.status ? { status: originFilters.status } : {}),
    ...(originFilters?.query ? { query: originFilters.query } : {}),
    label: `Voltar para ${data.protocol}`,
  };
  const cashReturnTo = {
    pathname: paths.requests,
    label: `Voltar para ${data.protocol}`,
    office_id: office,
    request_id: data.id,
    protocol: data.protocol,
    ...(originFilters?.scope ? { scope: originFilters.scope } : {}),
    ...(originFilters?.status ? { status: originFilters.status } : {}),
    ...(originFilters?.query ? { query: originFilters.query } : {}),
    open_manual_payment: true,
  };

  return (
    <section
      className={`workflow-stepper${workflow.delivered ? ' is-delivered' : ''}`}
      aria-label="Fluxo sequencial da solicitação"
      data-workflow-stage={workflow.current_stage}
      data-workflow-delivered={workflow.delivered ? 'true' : 'false'}
    >
      <header className="workflow-stepper-head">
        <div className="workflow-stepper-title-group">
          <h2>
            {workflow.delivered
              ? 'Atendimento entregue e concluído'
              : `Etapa ${currentMeta.order} de 5 · ${currentMeta.label}`}
          </h2>
          <div className="workflow-stepper-badges">
            <span className="workflow-badge">
              {ORIGIN_NAMES[workflow.origin]}
            </span>
            {workflow.category_name && (
              <span className="workflow-badge">
                {workflow.category_name}
                {workflow.execution_level
                  ? ` · Nível ${workflow.execution_level}`
                  : ''}
              </span>
            )}
            {!data.portal && (
              <span className="workflow-badge is-role">
                {ROLE_NAMES[workflow.authority.role_code]}
                {workflow.authority.category_access_mode
                  ? ` · ${ACCESS_MODE_NAMES[workflow.authority.category_access_mode]}`
                  : ''}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="workflow-refresh-btn"
          disabled={isDisabled}
          onClick={() => setReloadTick(n => n + 1)}
          aria-label="Atualizar etapas do fluxo"
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>Atualizar</span>
        </button>
      </header>

      <ol className="workflow-steps-track" aria-label="Etapas em sequência">
        {REQUEST_WORKFLOW_STAGES.map(step => {
          const meta = REQUEST_WORKFLOW_STAGE_META[step];
          const status = stageStatus(
            step,
            workflow.current_stage,
            workflow.delivered,
          );
          const Icon = stageIcon(step);
          return (
            <li
              key={step}
              className={`workflow-step-item is-${status}`}
              aria-current={status === 'current' ? 'step' : undefined}
              data-stage-key={step}
              data-stage-status={status}
            >
              <span className="workflow-step-marker" aria-hidden="true">
                {status === 'completed' ? (
                  <Check size={14} strokeWidth={2.5} />
                ) : (
                  <Icon size={14} />
                )}
              </span>
              <div className="workflow-step-text">
                <strong className="workflow-step-label">
                  <span className="workflow-step-num">{meta.order}.</span>{' '}
                  {meta.short_label}
                </strong>
                <span className="workflow-step-state-label">
                  {status === 'completed'
                    ? 'Concluída'
                    : status === 'current'
                      ? 'Etapa atual'
                      : 'Aguardando'}
                </span>
              </div>
            </li>
          );
        })}
      </ol>

      {feedback && (
        <p role="status" className="form-feedback workflow-feedback">
          {feedback}
        </p>
      )}
      {actionError && (
        <p role="alert" className="form-feedback error workflow-feedback">
          {actionError}
        </p>
      )}

      {data.portal ? (
        <div className="workflow-stage-body is-portal">
          {workflow.delivered ? (
            <div className="workflow-delivered-card">
              <div className="workflow-delivered-title">
                <CheckCircle2 size={18} aria-hidden="true" />
                <strong>
                  {workflow.delivery_channel === 'sistema'
                    ? 'Solicitação entregue digitalmente no sistema'
                    : workflow.delivery_channel === 'retirada_presencial'
                      ? 'Solicitação entregue via retirada presencial no escritório'
                      : workflow.delivery_channel === 'presencial_imediata'
                        ? 'Solicitação entregue presencialmente no atendimento'
                        : workflow.delivery_channel === 'whatsapp'
                          ? 'Solicitação entregue via WhatsApp'
                          : 'Solicitação entregue presencialmente'}
                </strong>
              </div>
              <p className="customer-note">
                {workflow.delivered_at
                  ? `Entrega registrada em ${formatDateTime(workflow.delivered_at)}.`
                  : 'Entrega concluída pela equipe.'}
                {workflow.delivery_recipient_name
                  ? ` Recebido por: ${workflow.delivery_recipient_name}.`
                  : ''}
              </p>
              <div className="workflow-action-row">
                <CrossLink
                  className="primary-button"
                  to={paths.clientDocuments}
                  portal="client"
                  origin={originContext}
                  state={{ office_id: office, request_id: data.id }}
                >
                  <FileText size={15} aria-hidden="true" />
                  <span>Abrir documentos entregues</span>
                </CrossLink>
              </div>
            </div>
          ) : (
            <>
              <p className="workflow-stage-description">
                {workflow.current_stage === 'pagamento' &&
                workflow.charge.payment_cleared
                  ? 'O pagamento foi confirmado. A equipe liberará a entrega em seguida.'
                  : currentMeta.portal_description}
              </p>
              {workflow.current_stage === 'pagamento' && (
                <div className="workflow-action-row">
                  <CrossLink
                    className="primary-button"
                    to={paths.clientPayments}
                    portal="client"
                    origin={originContext}
                    state={{ office_id: office, request_id: data.id }}
                  >
                    <CreditCard size={15} aria-hidden="true" />
                    <span>Ver cobrança e pagamento</span>
                  </CrossLink>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="workflow-stage-body">
          {workflow.delivered ? (
            <div className="workflow-delivered-card">
              <div className="workflow-delivered-title">
                <CheckCircle2 size={18} aria-hidden="true" />
                <strong>
                  Entregue ·{' '}
                  {workflow.delivery_channel
                    ? DELIVERY_CHANNEL_LABELS[workflow.delivery_channel]
                    : 'Entrega confirmada'}
                </strong>
              </div>
              <dl className="workflow-facts-inline">
                {workflow.delivered_at && (
                  <div>
                    <dt>Data da entrega</dt>
                    <dd>{formatDateTime(workflow.delivered_at)}</dd>
                  </div>
                )}
                {workflow.delivered_by_name && (
                  <div>
                    <dt>Registrado por</dt>
                    <dd>{workflow.delivered_by_name}</dd>
                  </div>
                )}
                {workflow.delivery_recipient_name && (
                  <div>
                    <dt>Destinatário</dt>
                    <dd>{workflow.delivery_recipient_name}</dd>
                  </div>
                )}
              </dl>
              {workflow.delivery_note && (
                <p className="customer-note">{workflow.delivery_note}</p>
              )}
            </div>
          ) : (
            <>
              <p className="workflow-stage-description">
                {currentMeta.description}
              </p>

              {workflow.authority.stage_blocker && (
                <p className="workflow-blocker-box" role="note">
                  <Lock size={15} aria-hidden="true" />
                  <span>{workflow.authority.stage_blocker}</span>
                </p>
              )}

              {/* STAGE 1: INÍCIO */}
              {workflow.current_stage === 'inicio' && (
                <div className="workflow-stage-controls">
                  {workflow.authority.can_start_execution && (
                    <>
                      <label className="team-field workflow-note-field">
                        Observação de início (opcional)
                        <input
                          maxLength={400}
                          value={note}
                          disabled={isDisabled}
                          placeholder="Ex.: Documentos conferidos, iniciando execução"
                          onChange={e => setNote(e.target.value)}
                        />
                      </label>
                      <div className="workflow-action-row">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={isDisabled}
                          onClick={() =>
                            void runTransition(
                              {
                                action: 'start_execution',
                                ...(note.trim() ? { note: note.trim() } : {}),
                              },
                              'Execução iniciada. A solicitação avançou para a etapa 2 (Execução).',
                            )
                          }
                        >
                          <Play size={15} aria-hidden="true" />
                          <span>Iniciar execução</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* STAGE 2: EXECUÇÃO */}
              {workflow.current_stage === 'execucao' && (
                <div className="workflow-stage-controls">
                  {lastReturnEvent?.note && (
                    <div className="workflow-return-alert" role="note">
                      <AlertCircle size={15} aria-hidden="true" />
                      <div>
                        <strong>Devolvido pela revisão:</strong>{' '}
                        <span>{lastReturnEvent.note}</span>
                      </div>
                    </div>
                  )}

                  {(canFilesLink || canChecklistLink || canDocumentsLink) && (
                    <div className="workflow-shortcuts-bar">
                      {canFilesLink && (
                        <CrossLink
                          className="workflow-shortcut-link"
                          to={paths.attachments}
                          origin={originContext}
                          state={{
                            office_id: office,
                            request_id: data.id,
                            request_protocol: data.protocol,
                          }}
                        >
                          <Paperclip size={14} aria-hidden="true" />
                          <span>Anexos</span>
                        </CrossLink>
                      )}
                      {canChecklistLink && (
                        <CrossLink
                          className="workflow-shortcut-link"
                          to={paths.checklists}
                          origin={originContext}
                          state={{ office_id: office, request_id: data.id }}
                        >
                          <ClipboardCheck size={14} aria-hidden="true" />
                          <span>Checklist</span>
                        </CrossLink>
                      )}
                      {canDocumentsLink && (
                        <CrossLink
                          className="workflow-shortcut-link"
                          to={paths.documents}
                          origin={originContext}
                          state={{ office_id: office, request_id: data.id }}
                        >
                          <FileText size={14} aria-hidden="true" />
                          <span>Documentos</span>
                        </CrossLink>
                      )}
                    </div>
                  )}

                  {workflow.authority.can_finish_execution && (
                    <>
                      <label className="team-field workflow-note-field">
                        Resumo da execução (opcional)
                        <input
                          maxLength={400}
                          value={note}
                          disabled={isDisabled}
                          placeholder="Ex.: Serviço executado e arquivos anexados para revisão"
                          onChange={e => setNote(e.target.value)}
                        />
                      </label>
                      <div className="workflow-action-row">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={isDisabled}
                          onClick={() =>
                            void runTransition(
                              {
                                action: 'submit_review',
                                ...(note.trim() ? { note: note.trim() } : {}),
                              },
                              'Execução concluída. A solicitação avançou para a etapa 3 (Revisão).',
                            )
                          }
                        >
                          <Send size={15} aria-hidden="true" />
                          <span>Concluir execução e enviar para revisão</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* STAGE 3: REVISÃO */}
              {workflow.current_stage === 'revisao' && (
                <div className="workflow-stage-controls">
                  {workflow.authority.can_approve_review && !returning && (
                    <>
                      <label className="team-field workflow-note-field">
                        Parecer da revisão (opcional)
                        <input
                          maxLength={400}
                          value={note}
                          disabled={isDisabled}
                          placeholder="Ex.: Trabalho revisado e conforme o pedido"
                          onChange={e => setNote(e.target.value)}
                        />
                      </label>
                      <div className="workflow-action-row">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={isDisabled}
                          onClick={() =>
                            void runTransition(
                              {
                                action: 'approve_review',
                                ...(note.trim() ? { note: note.trim() } : {}),
                              },
                              'Revisão aprovada. A solicitação avançou para a etapa 4 (Pagamento no Caixa).',
                            )
                          }
                        >
                          <ShieldCheck size={15} aria-hidden="true" />
                          <span>Aprovar revisão e ir para pagamento</span>
                        </button>
                        {workflow.authority.can_return_review && (
                          <button
                            type="button"
                            className="team-text-button"
                            disabled={isDisabled}
                            onClick={() => {
                              setActionError('');
                              setReturning(true);
                            }}
                          >
                            <RotateCcw size={15} aria-hidden="true" />
                            <span>Devolver para execução</span>
                          </button>
                        )}
                      </div>
                    </>
                  )}

                  {workflow.authority.can_return_review && returning && (
                    <div className="workflow-return-form">
                      <label className="team-field workflow-note-field">
                        Motivo da devolução para execução (obrigatório)
                        <textarea
                          rows={2}
                          maxLength={500}
                          value={returnReason}
                          disabled={isDisabled}
                          placeholder="Explique claramente o que precisa ser corrigido ou complementado..."
                          onChange={e => setReturnReason(e.target.value)}
                        />
                      </label>
                      <div className="workflow-action-row">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={isDisabled}
                          onClick={() => {
                            if (returnReason.trim().length < 5) {
                              setActionError(
                                'Informe um motivo de pelo menos 5 caracteres para devolver à execução.',
                              );
                              return;
                            }
                            void runTransition(
                              {
                                action: 'return_to_execution',
                                note: returnReason.trim(),
                              },
                              'Solicitação devolvida para a etapa 2 (Execução) com o motivo registrado.',
                            );
                          }}
                        >
                          <RotateCcw size={15} aria-hidden="true" />
                          <span>Confirmar devolução</span>
                        </button>
                        <button
                          type="button"
                          className="team-text-button"
                          disabled={isDisabled}
                          onClick={() => {
                            setReturning(false);
                            setReturnReason('');
                            setActionError('');
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* STAGE 4: PAGAMENTO (CAIXA) */}
              {workflow.current_stage === 'pagamento' && (
                <div className="workflow-stage-controls">
                  <div className="workflow-payment-summary">
                    <div>
                      <span>Obrigação</span>
                      <strong>{cashMoney(workflow.charge.due_cents)}</strong>
                    </div>
                    <div>
                      <span>Pago</span>
                      <strong>{cashMoney(workflow.charge.paid_cents)}</strong>
                    </div>
                    <div
                      className={
                        workflow.charge.balance_cents > 0
                          ? 'is-open-balance'
                          : 'is-paid-balance'
                      }
                    >
                      <span>Saldo em aberto</span>
                      <strong>
                        {cashMoney(workflow.charge.balance_cents)}
                      </strong>
                    </div>
                  </div>

                  <div className="workflow-action-row">
                    {onOpenManualPayment && !workflow.charge.payment_cleared && (
                      <button
                        type="button"
                        className="team-text-button"
                        disabled={isDisabled}
                        onClick={onOpenManualPayment}
                      >
                        <Banknote size={15} aria-hidden="true" />
                        <span>Informar pagamento manualmente</span>
                      </button>
                    )}
                    {canOpenChargesInCash && (
                      <CrossLink
                        className={
                          workflow.charge.status === 'none' &&
                          workflow.charge.due_cents > 0
                            ? 'primary-button'
                            : 'team-text-button'
                        }
                        to={paths.cash}
                        origin={originContext}
                        state={{
                          office_id: office,
                          tab: 'charges',
                          request_id: data.id,
                          protocol: data.protocol,
                          return_to: cashReturnTo,
                        }}
                      >
                        <CreditCard size={15} aria-hidden="true" />
                        <span>
                          {workflow.charge.status === 'none'
                            ? 'Gerar cobrança no Caixa'
                            : 'Ver cobrança no Caixa'}
                        </span>
                      </CrossLink>
                    )}
                    {canOpenCashModule && permissions.includes('cash.read') && (
                      <CrossLink
                        className="team-text-button"
                        to={paths.cash}
                        origin={originContext}
                        state={{
                          office_id: office,
                          tab: 'own',
                          request_id: data.id,
                          protocol: data.protocol,
                          open_manual_payment: !workflow.charge.payment_cleared,
                          return_to: cashReturnTo,
                        }}
                      >
                        <Banknote size={15} aria-hidden="true" />
                        <span>Abrir Caixa</span>
                      </CrossLink>
                    )}
                  </div>

                  {workflow.authority.can_advance_payment && (
                    <>
                      <label className="team-field">
                        Observação da confirmação (opcional)
                        <input
                          maxLength={400}
                          value={note}
                          disabled={isDisabled}
                          placeholder="Ex.: Quitação conferida no Caixa do dia"
                          onChange={e => setNote(e.target.value)}
                        />
                      </label>
                      <div className="workflow-action-row">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={isDisabled || !workflow.charge.payment_cleared}
                          onClick={() =>
                            void runTransition(
                              {
                                action: 'confirm_payment_gate',
                                ...(note.trim() ? { note: note.trim() } : {}),
                              },
                              'Pagamento confirmado no Caixa. A solicitação avançou para a etapa 5 (Entrega).',
                            )
                          }
                        >
                          <CheckCircle2 size={15} aria-hidden="true" />
                          <span>Confirmar pagamento e liberar entrega</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* STAGE 5: ENTREGA */}
              {workflow.current_stage === 'entrega' && (
                <div className="workflow-stage-controls">
                  {workflow.authority.can_deliver && (
                    <>
                      <fieldset className="workflow-channel-group">
                        <legend>Modalidade de entrega</legend>
                        <div className="workflow-channel-options">
                          {workflow.authority.allowed_delivery_channels.map(
                            ch => (
                              <label
                                key={ch}
                                className={`workflow-channel-option${
                                  deliveryChannel === ch ? ' is-selected' : ''
                                }`}
                              >
                                <input
                                  type="radio"
                                  name={`delivery-channel-${data.id}`}
                                  value={ch}
                                  checked={deliveryChannel === ch}
                                  disabled={isDisabled}
                                  onChange={() => setDeliveryChannel(ch)}
                                />
                                <span className="workflow-channel-copy">
                                  <strong>{DELIVERY_CHANNEL_LABELS[ch]}</strong>
                                  <small className="workflow-channel-desc">
                                    {DELIVERY_CHANNEL_DESCRIPTIONS[ch]}
                                  </small>
                                </span>
                              </label>
                            ),
                          )}
                        </div>
                      </fieldset>

                      <div className="workflow-delivery-grid">
                        <label className="team-field">
                          Destinatário / quem recebeu (opcional)
                          <input
                            maxLength={140}
                            value={recipientName}
                            disabled={isDisabled}
                            placeholder="Nome de quem recebeu ou retirou"
                            onChange={e => setRecipientName(e.target.value)}
                          />
                        </label>
                        <label className="team-field">
                          Observação da entrega (opcional)
                          <input
                            maxLength={400}
                            value={note}
                            disabled={isDisabled}
                            placeholder="Ex.: Documento disponibilizado no portal / retirado no balcão"
                            onChange={e => setNote(e.target.value)}
                          />
                        </label>
                      </div>

                      <label className="service-check workflow-confirm-check">
                        <input
                          type="checkbox"
                          checked={confirmRecipient}
                          disabled={isDisabled}
                          onChange={e => setConfirmRecipient(e.target.checked)}
                        />
                        <span>
                          Confirmo que o resultado revisado foi conferido e está
                          pronto para entrega por{' '}
                          <strong>
                            {DELIVERY_CHANNEL_LABELS[deliveryChannel]}
                          </strong>
                          .
                        </span>
                      </label>

                      <div className="workflow-action-row">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={isDisabled || !confirmRecipient}
                          onClick={() =>
                            void runTransition(
                              {
                                action: 'confirm_delivery',
                                delivery_channel: deliveryChannel,
                                confirm_recipient: true,
                                ...(recipientName.trim()
                                  ? { recipient_name: recipientName.trim() }
                                  : {}),
                                ...(note.trim() ? { note: note.trim() } : {}),
                              },
                              `Entrega registrada (${DELIVERY_CHANNEL_LABELS[deliveryChannel]}). Solicitação concluída!`,
                            )
                          }
                        >
                          <PackageCheck size={15} aria-hidden="true" />
                          <span>Confirmar entrega e concluir solicitação</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {!data.portal && workflow.events.length > 0 && (
        <details className="workflow-events-details">
          <summary>Registro das etapas ({workflow.events.length})</summary>
          <ul className="workflow-events-list">
            {workflow.events.map(ev => (
              <li key={ev.id} className="workflow-event-item">
                <div className="workflow-event-head">
                  <strong>
                    {ACTION_EVENT_LABELS[ev.action] ?? ev.action}
                    {ev.delivery_channel
                      ? ` · ${DELIVERY_CHANNEL_LABELS[ev.delivery_channel]}`
                      : ''}
                  </strong>
                  <small>
                    {ev.actor_name ?? 'Equipe'} · {formatDateTime(ev.created_at)}
                  </small>
                </div>
                {ev.note && <p className="workflow-event-note">{ev.note}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
