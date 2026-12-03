import { uuidPattern } from './access.js';
import type { RequestStatus } from './requests.js';

export const REQUEST_WORKFLOW_STAGES = [
  'inicio',
  'execucao',
  'revisao',
  'pagamento',
  'entrega',
] as const;

export type RequestWorkflowStage = (typeof REQUEST_WORKFLOW_STAGES)[number];

export const REQUEST_WORKFLOW_ACTIONS = [
  'start_execution',
  'submit_review',
  'approve_review',
  'return_to_execution',
  'confirm_payment_gate',
  'confirm_delivery',
] as const;

export type RequestWorkflowAction = (typeof REQUEST_WORKFLOW_ACTIONS)[number];

export const DELIVERY_CHANNELS = [
  'sistema',
  'retirada_presencial',
  'presencial_imediata',
  'presencial',
  'whatsapp',
] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

export type RequestOrigin = 'portal' | 'presencial' | 'whatsapp';
export type MemberRoleCode = 'owner' | 'admin' | 'employee' | 'client';
export type CategoryAccessMode = 'edit' | 'read' | 'denied' | null;

export const REQUEST_WORKFLOW_STAGE_META: Record<
  RequestWorkflowStage,
  {
    order: 1 | 2 | 3 | 4 | 5;
    label: string;
    short_label: string;
    description: string;
    portal_description: string;
  }
> = {
  inicio: {
    order: 1,
    label: 'Início',
    short_label: 'Início',
    description: 'Solicitação aberta e pronta para iniciar a execução conforme categoria, nível e permissões.',
    portal_description: 'Sua solicitação foi registrada e aguarda o início do atendimento pela equipe.',
  },
  execucao: {
    order: 2,
    label: 'Execução',
    short_label: 'Execução',
    description: 'Realização do serviço solicitado com coleta, conferência de documentos, checklist e anexos.',
    portal_description: 'A equipe está executando o serviço solicitado.',
  },
  revisao: {
    order: 3,
    label: 'Revisão',
    short_label: 'Revisão',
    description: 'Conferência e validação do trabalho executado antes de encaminhar para pagamento no Caixa.',
    portal_description: 'O trabalho executado está em revisão final de qualidade e conformidade.',
  },
  pagamento: {
    order: 4,
    label: 'Pagamento (Caixa)',
    short_label: 'Pagamento',
    description: 'Direcionamento e registro do pagamento diretamente no módulo Caixa. A entrega só é liberada após quitação ou dispensa válida.',
    portal_description: 'Etapa financeira. Assim que o pagamento for confirmado no Caixa do escritório, a entrega será liberada.',
  },
  entrega: {
    order: 5,
    label: 'Entrega',
    short_label: 'Entrega',
    description: 'Conclusão e entrega ao cliente: entrega digital no sistema, retirada presencial ou entrega presencial imediata.',
    portal_description: 'Pronto para entrega digital no sistema ou retirada presencial no escritório.',
  },
};

export const DELIVERY_CHANNEL_LABELS: Record<DeliveryChannel, string> = {
  sistema: 'Entrega digital pelo sistema',
  retirada_presencial: 'Retirada presencial',
  presencial_imediata: 'Entrega presencial imediata',
  presencial: 'Entrega presencial no escritório',
  whatsapp: 'Entrega com comprovante via WhatsApp',
};

export const DELIVERY_CHANNEL_DESCRIPTIONS: Record<DeliveryChannel, string> = {
  sistema: 'Disponibiliza o resultado diretamente na área do cliente no sistema.',
  retirada_presencial: 'O cliente comparece ao escritório para retirar o documento ou serviço pronto.',
  presencial_imediata: 'Atendimento realizado presencialmente com entrega concluída no ato.',
  presencial: 'Entrega realizada presencialmente no escritório.',
  whatsapp: 'Envio de comprovante ou documento pelo canal de WhatsApp.',
};

export type RequestWorkflowChargeSummary = {
  charge_id: string | null;
  charge_version: number | null;
  status: 'none' | 'open' | 'paid' | 'zero' | 'cancelled';
  due_cents: number;
  paid_cents: number;
  balance_cents: number;
  items_total_cents: number;
  payment_cleared: boolean;
};

export type RequestWorkflowEvent = {
  id: string;
  action: RequestWorkflowAction;
  from_stage: RequestWorkflowStage;
  to_stage: RequestWorkflowStage;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: MemberRoleCode | null;
  note: string;
  delivery_channel: DeliveryChannel | null;
  recipient_name: string | null;
  created_at: string;
};

export type RequestWorkflowAuthority = {
  role_code: MemberRoleCode;
  execution_level: 1 | 2 | 3 | null;
  category_access_mode: CategoryAccessMode;
  can_execute_category: boolean;
  can_start_execution: boolean;
  can_finish_execution: boolean;
  can_approve_review: boolean;
  can_return_review: boolean;
  can_advance_payment: boolean;
  can_deliver: boolean;
  allowed_delivery_channels: DeliveryChannel[];
  default_delivery_channel: DeliveryChannel;
  payment_blocker: string | null;
  stage_blocker: string | null;
};

export type RequestWorkflowActionTargets = {
  charges_path: string;
  cash_path: string;
  attachments_path: string;
  checklists_path: string;
  documents_path: string;
  client_payments_path: string;
  client_documents_path: string;
};

export type RequestWorkflowState = {
  request_id: string;
  office_id: string;
  protocol: string;
  origin: RequestOrigin;
  request_status: RequestStatus;
  version: number;
  current_stage: RequestWorkflowStage;
  stage_order: 1 | 2 | 3 | 4 | 5;
  delivered: boolean;
  cancelled: boolean;
  preintake: boolean;
  execution_level: 1 | 2 | 3 | null;
  category_id: string | null;
  category_name: string | null;
  category_access_mode: CategoryAccessMode;
  has_linked_customer: boolean;
  delivery_channel: DeliveryChannel | null;
  delivered_at: string | null;
  delivered_by_name: string | null;
  delivery_recipient_name: string | null;
  delivery_note: string | null;
  started_at: string | null;
  executed_at: string | null;
  reviewed_at: string | null;
  payment_cleared_at: string | null;
  charge: RequestWorkflowChargeSummary;
  authority: RequestWorkflowAuthority;
  events: RequestWorkflowEvent[];
  action_targets?: RequestWorkflowActionTargets;
  portal: boolean;
};

export type RequestWorkflowTransitionInput = {
  expected_version: number;
  action: RequestWorkflowAction;
  note?: string;
  delivery_channel?: DeliveryChannel;
  recipient_name?: string;
  confirm_recipient?: boolean;
};

export type EvaluateWorkflowAuthorityParams = {
  role_code: MemberRoleCode;
  permissions: readonly string[];
  execution_level: 1 | 2 | 3 | null;
  category_access_mode: CategoryAccessMode;
  can_update: boolean;
  preintake: boolean;
  origin: RequestOrigin;
  has_linked_customer: boolean;
  current_stage: RequestWorkflowStage;
  delivered: boolean;
  cancelled: boolean;
  charge: RequestWorkflowChargeSummary;
};

export function stageIndex(stage: RequestWorkflowStage): number {
  return REQUEST_WORKFLOW_STAGES.indexOf(stage);
}

export function nextSequentialStage(stage: RequestWorkflowStage): RequestWorkflowStage | null {
  const index = stageIndex(stage);
  if (index < 0 || index >= REQUEST_WORKFLOW_STAGES.length - 1) return null;
  return REQUEST_WORKFLOW_STAGES[index + 1];
}

export function targetStageForAction(action: RequestWorkflowAction): RequestWorkflowStage {
  switch (action) {
    case 'start_execution':
      return 'execucao';
    case 'submit_review':
      return 'revisao';
    case 'approve_review':
      return 'pagamento';
    case 'return_to_execution':
      return 'execucao';
    case 'confirm_payment_gate':
      return 'entrega';
    case 'confirm_delivery':
      return 'entrega';
  }
}

export function isValidWorkflowTransition(
  currentStage: RequestWorkflowStage,
  delivered: boolean,
  cancelled: boolean,
  action: RequestWorkflowAction,
): boolean {
  if (delivered || cancelled) return false;
  switch (action) {
    case 'start_execution':
      return currentStage === 'inicio';
    case 'submit_review':
      return currentStage === 'execucao';
    case 'approve_review':
    case 'return_to_execution':
      return currentStage === 'revisao';
    case 'confirm_payment_gate':
      return currentStage === 'pagamento';
    case 'confirm_delivery':
      return currentStage === 'entrega';
  }
}

export function allowedDeliveryChannelsForOrigin(
  origin: RequestOrigin,
  hasLinkedCustomer: boolean,
): DeliveryChannel[] {
  if (origin === 'portal') {
    return ['sistema', 'retirada_presencial'];
  }
  if (origin === 'whatsapp') {
    return hasLinkedCustomer
      ? ['retirada_presencial', 'sistema', 'presencial_imediata', 'whatsapp']
      : ['retirada_presencial', 'presencial_imediata', 'whatsapp'];
  }
  return hasLinkedCustomer
    ? ['presencial_imediata', 'retirada_presencial', 'sistema']
    : ['presencial_imediata', 'retirada_presencial'];
}

export function defaultDeliveryChannelForOrigin(origin: RequestOrigin): DeliveryChannel {
  if (origin === 'portal') return 'sistema';
  if (origin === 'whatsapp') return 'retirada_presencial';
  return 'presencial_imediata';
}

export function deriveInitialWorkflowStage(
  status: RequestStatus,
  preintake = false,
): { stage: RequestWorkflowStage; delivered: boolean; cancelled: boolean } {
  if (status === 'cancelado') {
    return { stage: 'inicio', delivered: false, cancelled: true };
  }
  if (status === 'concluido') {
    return { stage: 'entrega', delivered: true, cancelled: false };
  }
  if (preintake || status === 'aberto' || status === 'aguardando_responsavel') {
    return { stage: 'inicio', delivered: false, cancelled: false };
  }
  return { stage: 'execucao', delivered: false, cancelled: false };
}

export function hasCategoryExecutionAuthority(
  roleCode: MemberRoleCode,
  permissions: readonly string[],
  executionLevel: 1 | 2 | 3 | null,
  categoryAccessMode: CategoryAccessMode,
): boolean {
  if (roleCode === 'client') return false;
  if (roleCode === 'owner') return true;
  if (categoryAccessMode === 'denied' || categoryAccessMode === 'read') return false;
  if (categoryAccessMode === 'edit') return true;

  const perms = new Set(permissions);
  if (executionLevel === 1) return perms.has('requests.level1');
  if (executionLevel === 2) return perms.has('requests.level2');
  return perms.has('requests.read');
}

export function hasReviewAuthority(
  roleCode: MemberRoleCode,
  permissions: readonly string[],
  executionLevel: 1 | 2 | 3 | null,
  categoryAccessMode: CategoryAccessMode,
  canUpdate: boolean,
): boolean {
  if (roleCode === 'client') return false;
  if (roleCode === 'owner') return true;
  if (categoryAccessMode === 'denied' || categoryAccessMode === 'read') return false;

  const canExec = hasCategoryExecutionAuthority(roleCode, permissions, executionLevel, categoryAccessMode);
  if (roleCode === 'admin') {
    return canExec && (canUpdate || permissions.includes('requests.update') || permissions.includes('requests.read_all'));
  }
  // Employee can review level 3 / uncategorized items they are authorized to edit & update,
  // while level 1 and level 2 categories require hierarchical review (Admin/Owner) unless explicit edit grant is combined with level permission.
  if (executionLevel === 1 || executionLevel === 2) {
    return false;
  }
  return canExec && canUpdate;
}

export function hasPaymentGateAuthority(
  roleCode: MemberRoleCode,
  permissions: readonly string[],
  canUpdate: boolean,
): boolean {
  if (roleCode === 'client') return false;
  if (roleCode === 'owner') return true;
  const perms = new Set(permissions);
  const hasFinance = perms.has('cash.open') || perms.has('cash.read') || perms.has('charges.read') || perms.has('cash.manage');
  if (roleCode === 'admin') {
    return hasFinance || canUpdate;
  }
  return hasFinance && canUpdate;
}

export function evaluateWorkflowAuthority(
  params: EvaluateWorkflowAuthorityParams,
): RequestWorkflowAuthority {
  const allowedChannels = allowedDeliveryChannelsForOrigin(params.origin, params.has_linked_customer);
  const defaultChannel = defaultDeliveryChannelForOrigin(params.origin);

  if (params.role_code === 'client') {
    return {
      role_code: 'client',
      execution_level: params.execution_level,
      category_access_mode: null,
      can_execute_category: false,
      can_start_execution: false,
      can_finish_execution: false,
      can_approve_review: false,
      can_return_review: false,
      can_advance_payment: false,
      can_deliver: false,
      allowed_delivery_channels: allowedChannels,
      default_delivery_channel: defaultChannel,
      payment_blocker: params.charge.payment_cleared
        ? null
        : 'Aguardando confirmação de pagamento no caixa do escritório.',
      stage_blocker: null,
    };
  }

  const canExecuteCategory = hasCategoryExecutionAuthority(
    params.role_code,
    params.permissions,
    params.execution_level,
    params.category_access_mode,
  );
  const canReview = hasReviewAuthority(
    params.role_code,
    params.permissions,
    params.execution_level,
    params.category_access_mode,
    params.can_update,
  );
  const canPayGate = hasPaymentGateAuthority(
    params.role_code,
    params.permissions,
    params.can_update,
  );
  const canDeliverRole =
    params.role_code === 'owner' ||
    (canExecuteCategory && params.can_update) ||
    (params.role_code === 'admin' && params.can_update && params.category_access_mode !== 'denied' && params.category_access_mode !== 'read');

  const active = !params.delivered && !params.cancelled;
  const canStartExecution =
    active &&
    params.current_stage === 'inicio' &&
    !params.preintake &&
    canExecuteCategory &&
    params.can_update;
  const canFinishExecution =
    active &&
    params.current_stage === 'execucao' &&
    !params.preintake &&
    canExecuteCategory &&
    params.can_update;
  const canApproveReview = active && params.current_stage === 'revisao' && canReview;
  const canReturnReview = active && params.current_stage === 'revisao' && canReview;

  const paymentCleared = params.charge.payment_cleared;
  const paymentBlocker = !paymentCleared
    ? `Existe saldo em aberto na cobrança (${(params.charge.balance_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). Registre ou confirme o pagamento no Caixa/Cobranças antes de liberar a entrega.`
    : null;

  const canAdvancePayment =
    active &&
    params.current_stage === 'pagamento' &&
    paymentCleared &&
    canPayGate;

  const canDeliver =
    active &&
    params.current_stage === 'entrega' &&
    paymentCleared &&
    canDeliverRole;

  let stageBlocker: string | null = null;
  if (params.cancelled) {
    stageBlocker = 'Solicitação cancelada. O fluxo sequencial está encerrado.';
  } else if (params.delivered) {
    stageBlocker = null;
  } else if (params.preintake) {
    stageBlocker =
      'Esta solicitação está em coleta inicial (pré-atendimento). Encaminhe ao responsável autorizado pelo nível da categoria antes de iniciar a execução.';
  } else if (params.category_access_mode === 'read') {
    stageBlocker = 'Seu acesso nesta categoria é somente visualização. Apenas perfis com edição podem avançar etapas.';
  } else if (params.category_access_mode === 'denied') {
    stageBlocker = 'Seu perfil não possui acesso operacional a esta categoria.';
  } else if ((params.current_stage === 'inicio' || params.current_stage === 'execucao') && !canExecuteCategory) {
    stageBlocker = params.execution_level
      ? `Esta categoria exige autorização de Nível ${params.execution_level} ou permissão explícita na categoria para executar.`
      : 'Seu perfil não possui autorização para executar solicitações nesta categoria.';
  } else if (params.current_stage === 'revisao' && !canReview) {
    stageBlocker =
      params.execution_level === 1 || params.execution_level === 2
        ? `A revisão de solicitações de Nível ${params.execution_level} exige Administrador ou Super administrador autorizado.`
        : 'Seu perfil não possui permissão para aprovar ou devolver esta revisão.';
  } else if (params.current_stage === 'pagamento') {
    if (paymentBlocker) {
      stageBlocker = paymentBlocker;
    } else if (!canPayGate) {
      stageBlocker = 'Apenas perfis com acesso ao Caixa/Cobranças ou gestão podem liberar a etapa de entrega após o pagamento.';
    }
  } else if (params.current_stage === 'entrega') {
    if (paymentBlocker) {
      stageBlocker = paymentBlocker;
    } else if (!canDeliverRole) {
      stageBlocker = 'Seu perfil não possui permissão para confirmar a entrega final desta solicitação.';
    }
  }

  return {
    role_code: params.role_code,
    execution_level: params.execution_level,
    category_access_mode: params.category_access_mode,
    can_execute_category: canExecuteCategory,
    can_start_execution: canStartExecution,
    can_finish_execution: canFinishExecution,
    can_approve_review: canApproveReview,
    can_return_review: canReturnReview,
    can_advance_payment: canAdvancePayment,
    can_deliver: canDeliver,
    allowed_delivery_channels: allowedChannels,
    default_delivery_channel: defaultChannel,
    payment_blocker: paymentBlocker,
    stage_blocker: stageBlocker,
  };
}

const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function safeText(value: unknown, max: number, min = 0): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= min &&
    value.length <= max &&
    !CONTROL_PATTERN.test(value)
  );
}

export function validWorkflowTransitionInput(raw: unknown): raw is RequestWorkflowTransitionInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  const allowedKeys = new Set([
    'expected_version',
    'action',
    'note',
    'delivery_channel',
    'recipient_name',
    'confirm_recipient',
  ]);
  for (const key of Object.keys(r)) {
    if (!allowedKeys.has(key)) return false;
  }

  if (
    typeof r.expected_version !== 'number' ||
    !Number.isSafeInteger(r.expected_version) ||
    r.expected_version < 1
  ) {
    return false;
  }

  if (
    typeof r.action !== 'string' ||
    !(REQUEST_WORKFLOW_ACTIONS as readonly string[]).includes(r.action)
  ) {
    return false;
  }

  if (r.note !== undefined && !safeText(r.note, 2000, 0)) return false;
  if (r.action === 'return_to_execution' && !safeText(r.note, 2000, 5)) return false;

  if (r.delivery_channel !== undefined) {
    if (
      typeof r.delivery_channel !== 'string' ||
      !(DELIVERY_CHANNELS as readonly string[]).includes(r.delivery_channel)
    ) {
      return false;
    }
  }
  if (r.action === 'confirm_delivery' && !r.delivery_channel) return false;

  if (r.recipient_name !== undefined && !safeText(r.recipient_name, 140, 0)) return false;
  if (r.confirm_recipient !== undefined && typeof r.confirm_recipient !== 'boolean') return false;
  if (r.action === 'confirm_delivery' && r.confirm_recipient !== true) return false;

  return true;
}

export function defaultWorkflowActionTargets(officeId?: string): RequestWorkflowActionTargets {
  void officeId;
  return {
    charges_path: '/cobrancas',
    cash_path: '/caixa',
    attachments_path: '/anexos',
    checklists_path: '/pendencias',
    documents_path: '/documentos',
    client_payments_path: '/meus-pagamentos',
    client_documents_path: '/meus-documentos',
  };
}

export function validWorkflowStateId(id: unknown): id is string {
  return typeof id === 'string' && uuidPattern.test(id);
}
