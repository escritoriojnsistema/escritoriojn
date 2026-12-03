import {
  DELIVERY_CHANNELS,
  REQUEST_WORKFLOW_ACTIONS,
  REQUEST_WORKFLOW_STAGES,
  defaultWorkflowActionTargets,
  type CategoryAccessMode,
  type DeliveryChannel,
  type MemberRoleCode,
  type RequestOrigin,
  type RequestWorkflowAction,
  type RequestWorkflowAuthority,
  type RequestWorkflowChargeSummary,
  type RequestWorkflowEvent,
  type RequestWorkflowStage,
  type RequestWorkflowState,
} from '../../../shared/requestWorkflow.js';
import type { RequestStatus } from '../../../shared/requests.js';
import { record, uuid } from '../team/validation.js';
import { positive, requestStatus, requestText } from './validation.js';

const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

const timeOrNull = (v: unknown): v is string | null =>
  v === null || (typeof v === 'string' && v.length <= 48 && Number.isFinite(Date.parse(v)));

const nullableUuid = (v: unknown): v is string | null => v === null || uuid(v);

const nullableShortText = (v: unknown, max: number): v is string | null =>
  v === null || requestText(v, max, 0, true);

const isStage = (v: unknown): v is RequestWorkflowStage =>
  typeof v === 'string' && (REQUEST_WORKFLOW_STAGES as readonly string[]).includes(v);

const isAction = (v: unknown): v is RequestWorkflowAction =>
  typeof v === 'string' && (REQUEST_WORKFLOW_ACTIONS as readonly string[]).includes(v);

const isChannel = (v: unknown): v is DeliveryChannel =>
  typeof v === 'string' && (DELIVERY_CHANNELS as readonly string[]).includes(v);

const isRole = (v: unknown): v is MemberRoleCode =>
  v === 'owner' || v === 'admin' || v === 'employee' || v === 'client';

const isCategoryMode = (v: unknown): v is CategoryAccessMode =>
  v === null || v === 'edit' || v === 'read' || v === 'denied';

const isOrigin = (v: unknown): v is RequestOrigin =>
  v === 'portal' || v === 'presencial' || v === 'whatsapp';

function projectCharge(v: unknown): RequestWorkflowChargeSummary {
  if (!record(v)) throw Error('Invalid workflow charge');
  const status = v.status;
  if (
    status !== 'none' &&
    status !== 'open' &&
    status !== 'paid' &&
    status !== 'zero' &&
    status !== 'cancelled'
  ) {
    throw Error('Invalid workflow charge status');
  }
  if (
    !nullableUuid(v.charge_id) ||
    !(v.charge_version === null || positive(v.charge_version, 2147483646)) ||
    !int(v.due_cents, 0) ||
    !int(v.paid_cents, 0) ||
    !int(v.balance_cents, 0) ||
    !int(v.items_total_cents, 0) ||
    typeof v.payment_cleared !== 'boolean'
  ) {
    throw Error('Invalid workflow charge amounts');
  }
  return {
    charge_id: v.charge_id,
    charge_version: v.charge_version,
    status,
    due_cents: v.due_cents,
    paid_cents: v.paid_cents,
    balance_cents: v.balance_cents,
    items_total_cents: v.items_total_cents,
    payment_cleared: v.payment_cleared,
  };
}

function projectAuthority(v: unknown): RequestWorkflowAuthority {
  if (!record(v) || !isRole(v.role_code)) throw Error('Invalid workflow authority');
  const execLevel = v.execution_level;
  if (execLevel !== null && execLevel !== 1 && execLevel !== 2 && execLevel !== 3) {
    throw Error('Invalid workflow execution_level');
  }
  if (!isCategoryMode(v.category_access_mode)) throw Error('Invalid category_access_mode');
  for (const key of [
    'can_execute_category',
    'can_start_execution',
    'can_finish_execution',
    'can_approve_review',
    'can_return_review',
    'can_advance_payment',
    'can_deliver',
  ] as const) {
    if (typeof v[key] !== 'boolean') throw Error(`Invalid authority flag ${key}`);
  }
  if (!Array.isArray(v.allowed_delivery_channels) || !v.allowed_delivery_channels.every(isChannel)) {
    throw Error('Invalid allowed_delivery_channels');
  }
  if (!isChannel(v.default_delivery_channel)) throw Error('Invalid default_delivery_channel');
  if (!nullableShortText(v.payment_blocker, 500) || !nullableShortText(v.stage_blocker, 500)) {
    throw Error('Invalid blockers');
  }
  return {
    role_code: v.role_code,
    execution_level: execLevel,
    category_access_mode: v.category_access_mode,
    can_execute_category: v.can_execute_category as boolean,
    can_start_execution: v.can_start_execution as boolean,
    can_finish_execution: v.can_finish_execution as boolean,
    can_approve_review: v.can_approve_review as boolean,
    can_return_review: v.can_return_review as boolean,
    can_advance_payment: v.can_advance_payment as boolean,
    can_deliver: v.can_deliver as boolean,
    allowed_delivery_channels: [...v.allowed_delivery_channels],
    default_delivery_channel: v.default_delivery_channel,
    payment_blocker: v.payment_blocker,
    stage_blocker: v.stage_blocker,
  };
}

function projectEvent(v: unknown): RequestWorkflowEvent {
  if (
    !record(v) ||
    !uuid(v.id) ||
    !isAction(v.action) ||
    !isStage(v.from_stage) ||
    !isStage(v.to_stage) ||
    !nullableUuid(v.actor_id) ||
    !nullableShortText(v.actor_name, 140) ||
    !(v.actor_role === null || isRole(v.actor_role)) ||
    !requestText(v.note, 2000, 0, true) ||
    !(v.delivery_channel === null || isChannel(v.delivery_channel)) ||
    !nullableShortText(v.recipient_name, 140) ||
    typeof v.created_at !== 'string' ||
    !Number.isFinite(Date.parse(v.created_at))
  ) {
    throw Error('Invalid workflow event');
  }
  return {
    id: v.id,
    action: v.action,
    from_stage: v.from_stage,
    to_stage: v.to_stage,
    actor_id: v.actor_id,
    actor_name: v.actor_name,
    actor_role: v.actor_role,
    note: v.note,
    delivery_channel: v.delivery_channel,
    recipient_name: v.recipient_name,
    created_at: v.created_at,
  };
}

export function requestWorkflowState(v: unknown): RequestWorkflowState {
  if (
    !record(v) ||
    !uuid(v.request_id) ||
    !uuid(v.office_id) ||
    !requestText(v.protocol, 80) ||
    !isOrigin(v.origin) ||
    !requestStatus(v.request_status) ||
    !positive(v.version, 2147483646) ||
    !isStage(v.current_stage) ||
    !int(v.stage_order, 1, 5) ||
    typeof v.delivered !== 'boolean' ||
    typeof v.cancelled !== 'boolean' ||
    typeof v.preintake !== 'boolean' ||
    !(v.execution_level === null || v.execution_level === 1 || v.execution_level === 2 || v.execution_level === 3) ||
    !nullableUuid(v.category_id) ||
    !nullableShortText(v.category_name, 80) ||
    !isCategoryMode(v.category_access_mode) ||
    typeof v.has_linked_customer !== 'boolean' ||
    !(v.delivery_channel === null || isChannel(v.delivery_channel)) ||
    !timeOrNull(v.delivered_at) ||
    !nullableShortText(v.delivered_by_name, 140) ||
    !nullableShortText(v.delivery_recipient_name, 140) ||
    !nullableShortText(v.delivery_note, 2000) ||
    !timeOrNull(v.started_at) ||
    !timeOrNull(v.executed_at) ||
    !timeOrNull(v.reviewed_at) ||
    !timeOrNull(v.payment_cleared_at) ||
    !Array.isArray(v.events) ||
    v.events.length > 25 ||
    typeof v.portal !== 'boolean'
  ) {
    throw Error('Invalid request workflow state');
  }

  return {
    request_id: v.request_id,
    office_id: v.office_id,
    protocol: v.protocol,
    origin: v.origin,
    request_status: v.request_status as RequestStatus,
    version: v.version,
    current_stage: v.current_stage,
    stage_order: v.stage_order as 1 | 2 | 3 | 4 | 5,
    delivered: v.delivered,
    cancelled: v.cancelled,
    preintake: v.preintake,
    execution_level: v.execution_level,
    category_id: v.category_id,
    category_name: v.category_name,
    category_access_mode: v.category_access_mode,
    has_linked_customer: v.has_linked_customer,
    delivery_channel: v.delivery_channel,
    delivered_at: v.delivered_at,
    delivered_by_name: v.delivered_by_name,
    delivery_recipient_name: v.delivery_recipient_name,
    delivery_note: v.delivery_note,
    started_at: v.started_at,
    executed_at: v.executed_at,
    reviewed_at: v.reviewed_at,
    payment_cleared_at: v.payment_cleared_at,
    charge: projectCharge(v.charge),
    authority: projectAuthority(v.authority),
    events: v.events.map(projectEvent),
    action_targets: defaultWorkflowActionTargets(v.office_id),
    portal: v.portal,
  };
}
