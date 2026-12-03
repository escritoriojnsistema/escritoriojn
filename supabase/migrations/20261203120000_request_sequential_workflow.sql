-- Sequential 5-stage request workflow (Início -> Execução -> Revisão -> Pagamento -> Entrega)
-- Applies to all requests (portal, presencial, whatsapp) while strictly enforcing
-- role hierarchy, category execution levels, member category access, and Caixa payment gate.

CREATE TABLE private.request_workflow_steps (
  office_id uuid NOT NULL,
  request_id uuid NOT NULL,
  current_stage text NOT NULL CHECK (current_stage IN ('inicio', 'execucao', 'revisao', 'pagamento', 'entrega')),
  delivered boolean NOT NULL DEFAULT false,
  delivery_channel text CHECK (delivery_channel IS NULL OR delivery_channel IN ('sistema', 'presencial', 'whatsapp')),
  delivery_recipient_name text CHECK (delivery_recipient_name IS NULL OR char_length(btrim(delivery_recipient_name)) BETWEEN 1 AND 140),
  delivery_note text CHECK (delivery_note IS NULL OR char_length(delivery_note) <= 2000),
  started_at timestamptz,
  executed_at timestamptz,
  reviewed_at timestamptz,
  payment_cleared_at timestamptz,
  delivered_at timestamptz,
  delivered_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (office_id, request_id),
  FOREIGN KEY (office_id, request_id) REFERENCES public.requests(office_id, id) ON DELETE RESTRICT
);

CREATE TABLE private.request_workflow_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL,
  request_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('start_execution', 'submit_review', 'approve_review', 'return_to_execution', 'confirm_payment_gate', 'confirm_delivery')),
  from_stage text NOT NULL CHECK (from_stage IN ('inicio', 'execucao', 'revisao', 'pagamento', 'entrega')),
  to_stage text NOT NULL CHECK (to_stage IN ('inicio', 'execucao', 'revisao', 'pagamento', 'entrega')),
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('owner', 'admin', 'employee', 'client')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  delivery_channel text CHECK (delivery_channel IS NULL OR delivery_channel IN ('sistema', 'presencial', 'whatsapp')),
  recipient_name text CHECK (recipient_name IS NULL OR char_length(recipient_name) <= 140),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (office_id, request_id) REFERENCES public.requests(office_id, id) ON DELETE RESTRICT
);

CREATE TABLE private.request_workflow_commands (
  office_id uuid NOT NULL REFERENCES public.offices(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  payload_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (office_id, request_id, actor_id, idempotency_key),
  FOREIGN KEY (office_id, request_id) REFERENCES public.requests(office_id, id) ON DELETE RESTRICT
);

CREATE INDEX request_workflow_events_request_idx ON private.request_workflow_events(office_id, request_id, created_at DESC, id DESC);
CREATE INDEX request_workflow_events_actor_idx ON private.request_workflow_events(actor_id);
CREATE INDEX request_workflow_commands_actor_idx ON private.request_workflow_commands(actor_id);

ALTER TABLE private.request_workflow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.request_workflow_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.request_workflow_commands ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON private.request_workflow_steps FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.request_workflow_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.request_workflow_commands FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER request_workflow_events_immutable
  BEFORE UPDATE OR DELETE ON private.request_workflow_events
  FOR EACH ROW EXECUTE FUNCTION private.request_immutable();

CREATE FUNCTION private.request_workflow_charge_summary(p_office_id uuid, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  c private.charges;
  a record;
  items_total bigint := 0;
  st text := 'none';
  due_c bigint := 0;
  paid_c bigint := 0;
  bal_c bigint := 0;
  cleared boolean := false;
BEGIN
  SELECT coalesce(sum((i.snapshot->>'total_cents')::bigint), 0) INTO items_total
  FROM public.request_items i
  WHERE i.office_id = p_office_id AND i.request_id = p_request_id;

  SELECT * INTO c FROM private.charges WHERE office_id = p_office_id AND request_id = p_request_id;
  IF c.id IS NOT NULL THEN
    SELECT * INTO a FROM private.charges_amounts(p_office_id, c.id);
    due_c := coalesce(a.due_cents, 0);
    paid_c := coalesce(a.allocated_cents, 0);
    bal_c := greatest(coalesce(a.balance_cents, 0), 0);
    IF coalesce(a.cancelled, false) THEN
      st := 'cancelled';
      cleared := (items_total = 0);
    ELSIF due_c = 0 THEN
      st := 'zero';
      cleared := true;
    ELSIF bal_c = 0 THEN
      st := 'paid';
      cleared := true;
    ELSE
      st := 'open';
      cleared := false;
    END IF;
    RETURN jsonb_build_object(
      'charge_id', c.id,
      'charge_version', a.version,
      'status', st,
      'due_cents', due_c,
      'paid_cents', paid_c,
      'balance_cents', bal_c,
      'items_total_cents', items_total,
      'payment_cleared', cleared
    );
  END IF;

  -- No charge created yet: cleared only if there are no billable items (total = 0).
  cleared := (items_total = 0);
  RETURN jsonb_build_object(
    'charge_id', NULL,
    'charge_version', NULL,
    'status', 'none',
    'due_cents', items_total,
    'paid_cents', 0,
    'balance_cents', items_total,
    'items_total_cents', items_total,
    'payment_cleared', cleared
  );
END $$;

CREATE FUNCTION private.request_workflow_can_review(r public.requests, m public.memberships, p_can_update boolean)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  caps text[];
  cat_mode text;
  exec_level integer;
  can_exec boolean;
BEGIN
  IF m.role_code = 'client' THEN RETURN false; END IF;
  IF m.role_code = 'owner' THEN RETURN true; END IF;
  cat_mode := private.request_category_grant(r, m);
  IF cat_mode IN ('denied', 'read') THEN RETURN false; END IF;
  can_exec := private.request_execution_allowed(r, m);
  IF NOT can_exec THEN RETURN false; END IF;
  caps := private.current_permissions(r.office_id);
  IF m.role_code = 'admin' THEN
    RETURN p_can_update OR caps @> ARRAY['requests.update'] OR caps @> ARRAY['requests.read_all'];
  END IF;
  exec_level := private.request_execution_level(r);
  IF exec_level IN (1, 2) THEN
    RETURN false;
  END IF;
  RETURN p_can_update;
END $$;

CREATE FUNCTION private.request_workflow_can_payment_gate(r public.requests, m public.memberships, p_can_update boolean)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  caps text[];
  has_finance boolean;
BEGIN
  IF m.role_code = 'client' THEN RETURN false; END IF;
  IF m.role_code = 'owner' THEN RETURN true; END IF;
  caps := private.current_permissions(r.office_id);
  has_finance := caps && ARRAY['cash.open', 'cash.read', 'charges.read', 'cash.manage'];
  IF m.role_code = 'admin' THEN
    RETURN has_finance OR p_can_update;
  END IF;
  RETURN has_finance AND p_can_update;
END $$;

CREATE FUNCTION private.request_workflow_state(p_office_id uuid, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m public.memberships;
  r public.requests;
  step private.request_workflow_steps;
  caps text[];
  is_preintake boolean := false;
  exec_level integer;
  cat_mode text;
  cat_snap jsonb;
  can_exec boolean := false;
  can_upd boolean := false;
  can_rev boolean := false;
  can_pay boolean := false;
  can_deliv_role boolean := false;
  cur_stage text;
  is_delivered boolean := false;
  is_cancelled boolean := false;
  charge_json jsonb;
  pay_cleared boolean := false;
  bal_cents bigint := 0;
  has_linked boolean := false;
  allowed_channels jsonb;
  default_channel text;
  payment_blocker text := NULL;
  stage_blocker text := NULL;
  delivered_by_name text := NULL;
  events_json jsonb;
  is_active boolean := false;
BEGIN
  m := private.requests_actor(p_office_id, false);
  SELECT * INTO r FROM public.requests WHERE office_id = p_office_id AND id = p_request_id;
  IF r.id IS NULL OR NOT private.request_in_scope(r, m) THEN
    RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  SELECT * INTO step FROM private.request_workflow_steps WHERE office_id = p_office_id AND request_id = p_request_id;
  SELECT EXISTS(
    SELECT 1 FROM private.request_preintakes p
    WHERE p.office_id = r.office_id AND p.request_id = r.id AND p.handed_off_at IS NULL
  ) INTO is_preintake;

  is_cancelled := (r.status = 'cancelado');
  IF step.request_id IS NOT NULL THEN
    cur_stage := step.current_stage;
    is_delivered := step.delivered OR (r.status = 'concluido');
    IF is_delivered THEN cur_stage := 'entrega'; END IF;
  ELSE
    IF r.status = 'concluido' THEN
      cur_stage := 'entrega';
      is_delivered := true;
    ELSIF is_preintake OR r.status = 'aberto' THEN
      cur_stage := 'inicio';
      is_delivered := false;
    ELSE
      cur_stage := 'execucao';
      is_delivered := false;
    END IF;
  END IF;

  charge_json := private.request_workflow_charge_summary(p_office_id, p_request_id);
  pay_cleared := coalesce((charge_json->>'payment_cleared')::boolean, false);
  bal_cents := coalesce((charge_json->>'balance_cents')::bigint, 0);

  exec_level := private.request_execution_level(r);
  cat_snap := private.request_category_snapshot(r);
  has_linked := (r.customer_id IS NOT NULL) OR (r.origin = 'portal');

  IF r.origin = 'portal' THEN
    allowed_channels := '["sistema","presencial"]'::jsonb;
    default_channel := 'sistema';
  ELSIF r.origin = 'whatsapp' THEN
    allowed_channels := CASE WHEN has_linked THEN '["presencial","whatsapp","sistema"]'::jsonb ELSE '["presencial","whatsapp"]'::jsonb END;
    default_channel := 'presencial';
  ELSE
    allowed_channels := CASE WHEN has_linked THEN '["presencial","sistema"]'::jsonb ELSE '["presencial"]'::jsonb END;
    default_channel := 'presencial';
  END IF;

  IF step.delivered_by IS NOT NULL THEN
    SELECT p.display_name INTO delivered_by_name FROM public.profiles p WHERE p.user_id = step.delivered_by;
  END IF;

  IF m.role_code = 'client' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id,
      'action', e.action,
      'from_stage', e.from_stage,
      'to_stage', e.to_stage,
      'actor_id', NULL,
      'actor_name', NULL,
      'actor_role', NULL,
      'note', CASE WHEN e.action = 'confirm_delivery' THEN e.note ELSE '' END,
      'delivery_channel', e.delivery_channel,
      'recipient_name', CASE WHEN e.action = 'confirm_delivery' THEN e.recipient_name ELSE NULL END,
      'created_at', e.created_at
    ) ORDER BY e.created_at DESC, e.id DESC), '[]'::jsonb)
    INTO events_json
    FROM (
      SELECT * FROM private.request_workflow_events
      WHERE office_id = p_office_id AND request_id = p_request_id
      ORDER BY created_at DESC, id DESC LIMIT 15
    ) e;

    RETURN jsonb_build_object(
      'request_id', r.id,
      'office_id', r.office_id,
      'protocol', r.protocol,
      'origin', r.origin,
      'request_status', r.status,
      'version', r.version,
      'current_stage', cur_stage,
      'stage_order', CASE cur_stage WHEN 'inicio' THEN 1 WHEN 'execucao' THEN 2 WHEN 'revisao' THEN 3 WHEN 'pagamento' THEN 4 ELSE 5 END,
      'delivered', is_delivered,
      'cancelled', is_cancelled,
      'preintake', false,
      'execution_level', NULL,
      'category_id', cat_snap->>'category_id',
      'category_name', cat_snap->>'category_name',
      'category_access_mode', NULL,
      'has_linked_customer', true,
      'delivery_channel', step.delivery_channel,
      'delivered_at', step.delivered_at,
      'delivered_by_name', NULL,
      'delivery_recipient_name', step.delivery_recipient_name,
      'delivery_note', step.delivery_note,
      'started_at', step.started_at,
      'executed_at', step.executed_at,
      'reviewed_at', step.reviewed_at,
      'payment_cleared_at', step.payment_cleared_at,
      'charge', charge_json,
      'authority', jsonb_build_object(
        'role_code', 'client',
        'execution_level', NULL,
        'category_access_mode', NULL,
        'can_execute_category', false,
        'can_start_execution', false,
        'can_finish_execution', false,
        'can_approve_review', false,
        'can_return_review', false,
        'can_advance_payment', false,
        'can_deliver', false,
        'allowed_delivery_channels', allowed_channels,
        'default_delivery_channel', default_channel,
        'payment_blocker', CASE WHEN pay_cleared THEN NULL ELSE 'Aguardando confirmação de pagamento no caixa do escritório.' END,
        'stage_blocker', NULL
      ),
      'events', events_json,
      'portal', true
    );
  END IF;

  caps := private.current_permissions(p_office_id);
  cat_mode := private.request_category_grant(r, m);
  can_exec := private.request_execution_allowed(r, m);
  can_upd := (NOT is_delivered) AND (NOT is_cancelled) AND private.request_can_work(r, m)
    AND (caps @> ARRAY['requests.update'] OR cat_mode IS NOT DISTINCT FROM 'edit');
  can_rev := private.request_workflow_can_review(r, m, can_upd);
  can_pay := private.request_workflow_can_payment_gate(r, m, can_upd);
  can_deliv_role := (m.role_code = 'owner') OR (can_exec AND can_upd)
    OR (m.role_code = 'admin' AND can_upd AND coalesce(cat_mode, '') NOT IN ('denied', 'read'));

  is_active := (NOT is_delivered) AND (NOT is_cancelled);

  IF NOT pay_cleared THEN
    payment_blocker := format(
      'Existe saldo em aberto na cobrança (R$ %s). Registre ou confirme o pagamento no Caixa/Cobranças antes de liberar a entrega.',
      replace(to_char(bal_cents / 100.0, 'FM999999990D00'), '.', ',')
    );
  END IF;

  IF is_cancelled THEN
    stage_blocker := 'Solicitação cancelada. O fluxo sequencial está encerrado.';
  ELSIF is_delivered THEN
    stage_blocker := NULL;
  ELSIF is_preintake THEN
    stage_blocker := 'Esta solicitação está em coleta inicial (pré-atendimento). Encaminhe ao responsável autorizado antes de iniciar a execução.';
  ELSIF cat_mode = 'read' THEN
    stage_blocker := 'Seu acesso nesta categoria é somente visualização. Apenas perfis com edição podem avançar etapas.';
  ELSIF cat_mode = 'denied' THEN
    stage_blocker := 'Seu perfil não possui acesso operacional a esta categoria.';
  ELSIF cur_stage IN ('inicio', 'execucao') AND NOT (can_exec AND can_upd) THEN
    stage_blocker := CASE WHEN exec_level IS NOT NULL
      THEN format('Esta categoria exige autorização de Nível %s ou permissão explícita na categoria para executar.', exec_level)
      ELSE 'Seu perfil não possui autorização para executar solicitações nesta categoria.' END;
  ELSIF cur_stage = 'revisao' AND NOT can_rev THEN
    stage_blocker := CASE WHEN exec_level IN (1, 2)
      THEN format('A revisão de solicitações de Nível %s exige Administrador ou Super administrador autorizado.', exec_level)
      ELSE 'Seu perfil não possui permissão para aprovar ou devolver esta revisão.' END;
  ELSIF cur_stage = 'pagamento' THEN
    IF payment_blocker IS NOT NULL THEN
      stage_blocker := payment_blocker;
    ELSIF NOT can_pay THEN
      stage_blocker := 'Apenas perfis com acesso ao Caixa/Cobranças ou gestão podem liberar a etapa de entrega após o pagamento.';
    END IF;
  ELSIF cur_stage = 'entrega' THEN
    IF payment_blocker IS NOT NULL THEN
      stage_blocker := payment_blocker;
    ELSIF NOT can_deliv_role THEN
      stage_blocker := 'Seu perfil não possui permissão para confirmar a entrega final desta solicitação.';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'action', e.action,
    'from_stage', e.from_stage,
    'to_stage', e.to_stage,
    'actor_id', e.actor_id,
    'actor_name', p.display_name,
    'actor_role', e.actor_role,
    'note', e.note,
    'delivery_channel', e.delivery_channel,
    'recipient_name', e.recipient_name,
    'created_at', e.created_at
  ) ORDER BY e.created_at DESC, e.id DESC), '[]'::jsonb)
  INTO events_json
  FROM (
    SELECT * FROM private.request_workflow_events
    WHERE office_id = p_office_id AND request_id = p_request_id
    ORDER BY created_at DESC, id DESC LIMIT 20
  ) e
  LEFT JOIN public.profiles p ON p.user_id = e.actor_id;

  RETURN jsonb_build_object(
    'request_id', r.id,
    'office_id', r.office_id,
    'protocol', r.protocol,
    'origin', r.origin,
    'request_status', r.status,
    'version', r.version,
    'current_stage', cur_stage,
    'stage_order', CASE cur_stage WHEN 'inicio' THEN 1 WHEN 'execucao' THEN 2 WHEN 'revisao' THEN 3 WHEN 'pagamento' THEN 4 ELSE 5 END,
    'delivered', is_delivered,
    'cancelled', is_cancelled,
    'preintake', is_preintake,
    'execution_level', exec_level,
    'category_id', cat_snap->>'category_id',
    'category_name', cat_snap->>'category_name',
    'category_access_mode', cat_mode,
    'has_linked_customer', has_linked,
    'delivery_channel', step.delivery_channel,
    'delivered_at', step.delivered_at,
    'delivered_by_name', delivered_by_name,
    'delivery_recipient_name', step.delivery_recipient_name,
    'delivery_note', step.delivery_note,
    'started_at', step.started_at,
    'executed_at', step.executed_at,
    'reviewed_at', step.reviewed_at,
    'payment_cleared_at', step.payment_cleared_at,
    'charge', charge_json,
    'authority', jsonb_build_object(
      'role_code', m.role_code,
      'execution_level', exec_level,
      'category_access_mode', cat_mode,
      'can_execute_category', can_exec,
      'can_start_execution', is_active AND cur_stage = 'inicio' AND NOT is_preintake AND can_exec AND can_upd,
      'can_finish_execution', is_active AND cur_stage = 'execucao' AND NOT is_preintake AND can_exec AND can_upd,
      'can_approve_review', is_active AND cur_stage = 'revisao' AND can_rev,
      'can_return_review', is_active AND cur_stage = 'revisao' AND can_rev,
      'can_advance_payment', is_active AND cur_stage = 'pagamento' AND pay_cleared AND can_pay,
      'can_deliver', is_active AND cur_stage = 'entrega' AND pay_cleared AND can_deliv_role,
      'allowed_delivery_channels', allowed_channels,
      'default_delivery_channel', default_channel,
      'payment_blocker', payment_blocker,
      'stage_blocker', stage_blocker
    ),
    'events', events_json,
    'portal', false
  );
END $$;

CREATE FUNCTION private.request_workflow_transition(
  p_office_id uuid,
  p_request_id uuid,
  p_expected_version integer,
  p_input jsonb,
  p_idempotency_key uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m public.memberships;
  r public.requests;
  step private.request_workflow_steps;
  cmd private.request_workflow_commands;
  digest text;
  v_action text;
  v_note text;
  v_channel text;
  v_recipient text;
  v_confirm boolean;
  cur_stage text;
  next_stage text;
  is_preintake boolean := false;
  caps text[];
  cat_mode text;
  can_exec boolean := false;
  can_upd boolean := false;
  can_rev boolean := false;
  can_pay boolean := false;
  can_deliv_role boolean := false;
  charge_json jsonb;
  pay_cleared boolean := false;
  has_linked boolean := false;
  audit_action text;
  history_reason text;
  new_req_status text;
BEGIN
  IF p_idempotency_key IS NULL OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  v_action := coalesce(p_input->>'action', '');
  IF v_action NOT IN ('start_execution', 'submit_review', 'approve_review', 'return_to_execution', 'confirm_payment_gate', 'confirm_delivery') THEN
    RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  v_note := btrim(coalesce(p_input->>'note', ''));
  IF char_length(v_note) > 2000 OR v_note ~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
    RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
  END IF;
  IF v_action = 'return_to_execution' AND char_length(v_note) < 5 THEN
    RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  v_channel := NULLIF(btrim(coalesce(p_input->>'delivery_channel', '')), '');
  v_recipient := NULLIF(btrim(coalesce(p_input->>'recipient_name', '')), '');
  v_confirm := coalesce((p_input->>'confirm_recipient')::boolean, false);

  m := private.requests_actor(p_office_id, true);
  IF m.role_code = 'client' THEN
    RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403';
  END IF;

  SELECT * INTO r FROM public.requests WHERE office_id = p_office_id AND id = p_request_id FOR UPDATE;
  m := private.requests_actor(p_office_id, true);
  IF r.id IS NULL OR NOT private.request_in_scope(r, m) THEN
    RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  digest := encode(extensions.digest(jsonb_build_object(
    'expected_version', p_expected_version,
    'action', v_action,
    'note', v_note,
    'delivery_channel', v_channel,
    'recipient_name', v_recipient,
    'confirm_recipient', v_confirm
  )::text, 'sha256'), 'hex');

  SELECT * INTO cmd FROM private.request_workflow_commands
  WHERE office_id = p_office_id AND request_id = p_request_id AND actor_id = m.user_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF cmd.payload_digest <> digest THEN
      RAISE EXCEPTION 'REQUEST_IDEMPOTENCY_CONFLICT' USING ERRCODE = 'PT409';
    END IF;
    RETURN private.request_workflow_state(p_office_id, p_request_id);
  END IF;

  IF p_expected_version IS DISTINCT FROM r.version THEN
    RAISE EXCEPTION 'REQUEST_CONFLICT' USING ERRCODE = 'PT409';
  END IF;

  IF r.status IN ('concluido', 'cancelado') THEN
    RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409';
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM private.request_preintakes p
    WHERE p.office_id = r.office_id AND p.request_id = r.id AND p.handed_off_at IS NULL
  ) INTO is_preintake;
  IF is_preintake THEN
    RAISE EXCEPTION 'WORKFLOW_PREINTAKE_LOCKED' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO step FROM private.request_workflow_steps WHERE office_id = p_office_id AND request_id = p_request_id FOR UPDATE;
  IF step.request_id IS NOT NULL THEN
    IF step.delivered THEN
      RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409';
    END IF;
    cur_stage := step.current_stage;
  ELSE
    cur_stage := CASE WHEN r.status = 'aberto' THEN 'inicio' ELSE 'execucao' END;
  END IF;

  caps := private.current_permissions(p_office_id);
  cat_mode := private.request_category_grant(r, m);
  can_exec := private.request_execution_allowed(r, m);
  can_upd := private.request_can_work(r, m) AND (caps @> ARRAY['requests.update'] OR cat_mode IS NOT DISTINCT FROM 'edit');
  can_rev := private.request_workflow_can_review(r, m, can_upd);
  can_pay := private.request_workflow_can_payment_gate(r, m, can_upd);
  can_deliv_role := (m.role_code = 'owner') OR (can_exec AND can_upd)
    OR (m.role_code = 'admin' AND can_upd AND coalesce(cat_mode, '') NOT IN ('denied', 'read'));

  charge_json := private.request_workflow_charge_summary(p_office_id, p_request_id);
  pay_cleared := coalesce((charge_json->>'payment_cleared')::boolean, false);
  has_linked := (r.customer_id IS NOT NULL) OR (r.origin = 'portal');
  new_req_status := r.status;

  IF v_action = 'start_execution' THEN
    IF cur_stage <> 'inicio' THEN RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409'; END IF;
    IF NOT (can_exec AND can_upd) THEN RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403'; END IF;
    next_stage := 'execucao';
    new_req_status := 'em_atendimento';
    audit_action := 'requests.workflow_started';
    history_reason := CASE WHEN v_note <> '' THEN v_note ELSE 'Execução da solicitação iniciada.' END;
  ELSIF v_action = 'submit_review' THEN
    IF cur_stage <> 'execucao' THEN RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409'; END IF;
    IF NOT (can_exec AND can_upd) THEN RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403'; END IF;
    next_stage := 'revisao';
    new_req_status := 'em_atendimento';
    audit_action := 'requests.workflow_executed';
    history_reason := CASE WHEN v_note <> '' THEN v_note ELSE 'Execução concluída e enviada para revisão.' END;
  ELSIF v_action = 'approve_review' THEN
    IF cur_stage <> 'revisao' THEN RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409'; END IF;
    IF NOT can_rev THEN RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403'; END IF;
    next_stage := 'pagamento';
    new_req_status := 'em_atendimento';
    audit_action := 'requests.workflow_reviewed';
    history_reason := CASE WHEN v_note <> '' THEN v_note ELSE 'Revisão aprovada e encaminhada para pagamento no caixa.' END;
  ELSIF v_action = 'return_to_execution' THEN
    IF cur_stage <> 'revisao' THEN RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409'; END IF;
    IF NOT can_rev THEN RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403'; END IF;
    next_stage := 'execucao';
    new_req_status := 'em_atendimento';
    audit_action := 'requests.workflow_returned';
    history_reason := v_note;
  ELSIF v_action = 'confirm_payment_gate' THEN
    IF cur_stage <> 'pagamento' THEN RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409'; END IF;
    IF NOT can_pay THEN RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403'; END IF;
    IF NOT pay_cleared THEN RAISE EXCEPTION 'WORKFLOW_PAYMENT_PENDING' USING ERRCODE = 'PT409'; END IF;
    next_stage := 'entrega';
    new_req_status := 'em_atendimento';
    audit_action := 'requests.workflow_payment_cleared';
    history_reason := CASE WHEN v_note <> '' THEN v_note ELSE 'Pagamento conferido no caixa e entrega liberada.' END;
  ELSIF v_action = 'confirm_delivery' THEN
    IF cur_stage <> 'entrega' THEN RAISE EXCEPTION 'WORKFLOW_INVALID_TRANSITION' USING ERRCODE = 'PT409'; END IF;
    IF NOT can_deliv_role THEN RAISE EXCEPTION 'WORKFLOW_FORBIDDEN' USING ERRCODE = 'PT403'; END IF;
    IF NOT pay_cleared THEN RAISE EXCEPTION 'WORKFLOW_PAYMENT_PENDING' USING ERRCODE = 'PT409'; END IF;
    IF NOT v_confirm OR v_channel IS NULL THEN RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422'; END IF;
    IF r.origin = 'portal' AND v_channel NOT IN ('sistema', 'presencial') THEN
      RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
    ELSIF r.origin = 'presencial' AND (v_channel NOT IN ('presencial', 'sistema') OR (v_channel = 'sistema' AND NOT has_linked)) THEN
      RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
    ELSIF r.origin = 'whatsapp' AND (v_channel NOT IN ('presencial', 'whatsapp', 'sistema') OR (v_channel = 'sistema' AND NOT has_linked)) THEN
      RAISE EXCEPTION 'WORKFLOW_VALIDATION' USING ERRCODE = 'PT422';
    END IF;
    next_stage := 'entrega';
    new_req_status := 'concluido';
    audit_action := 'requests.workflow_delivered';
    history_reason := CASE WHEN v_note <> '' THEN v_note ELSE format('Entrega final confirmada (%s).', v_channel) END;
  END IF;

  INSERT INTO private.request_workflow_steps(
    office_id, request_id, current_stage, delivered,
    delivery_channel, delivery_recipient_name, delivery_note,
    started_at, executed_at, reviewed_at, payment_cleared_at, delivered_at, delivered_by, updated_at
  ) VALUES (
    p_office_id, p_request_id, next_stage, (v_action = 'confirm_delivery'),
    CASE WHEN v_action = 'confirm_delivery' THEN v_channel ELSE NULL END,
    CASE WHEN v_action = 'confirm_delivery' THEN v_recipient ELSE NULL END,
    CASE WHEN v_action = 'confirm_delivery' THEN NULLIF(v_note, '') ELSE NULL END,
    CASE WHEN v_action = 'start_execution' THEN clock_timestamp() ELSE NULL END,
    CASE WHEN v_action = 'submit_review' THEN clock_timestamp() ELSE NULL END,
    CASE WHEN v_action = 'approve_review' THEN clock_timestamp() ELSE NULL END,
    CASE WHEN v_action = 'confirm_payment_gate' THEN clock_timestamp() ELSE NULL END,
    CASE WHEN v_action = 'confirm_delivery' THEN clock_timestamp() ELSE NULL END,
    CASE WHEN v_action = 'confirm_delivery' THEN m.user_id ELSE NULL END,
    clock_timestamp()
  )
  ON CONFLICT (office_id, request_id) DO UPDATE SET
    current_stage = EXCLUDED.current_stage,
    delivered = private.request_workflow_steps.delivered OR EXCLUDED.delivered,
    delivery_channel = COALESCE(EXCLUDED.delivery_channel, private.request_workflow_steps.delivery_channel),
    delivery_recipient_name = COALESCE(EXCLUDED.delivery_recipient_name, private.request_workflow_steps.delivery_recipient_name),
    delivery_note = COALESCE(EXCLUDED.delivery_note, private.request_workflow_steps.delivery_note),
    started_at = COALESCE(private.request_workflow_steps.started_at, EXCLUDED.started_at),
    executed_at = COALESCE(EXCLUDED.executed_at, private.request_workflow_steps.executed_at),
    reviewed_at = COALESCE(EXCLUDED.reviewed_at, private.request_workflow_steps.reviewed_at),
    payment_cleared_at = COALESCE(EXCLUDED.payment_cleared_at, private.request_workflow_steps.payment_cleared_at),
    delivered_at = COALESCE(EXCLUDED.delivered_at, private.request_workflow_steps.delivered_at),
    delivered_by = COALESCE(EXCLUDED.delivered_by, private.request_workflow_steps.delivered_by),
    updated_at = clock_timestamp();

  INSERT INTO private.request_workflow_events(
    office_id, request_id, action, from_stage, to_stage,
    actor_id, actor_role, note, delivery_channel, recipient_name
  ) VALUES (
    p_office_id, p_request_id, v_action, cur_stage, next_stage,
    m.user_id, m.role_code, v_note,
    CASE WHEN v_action = 'confirm_delivery' THEN v_channel ELSE NULL END,
    CASE WHEN v_action = 'confirm_delivery' THEN v_recipient ELSE NULL END
  );

  UPDATE public.requests
  SET status = new_req_status,
      assignee_id = COALESCE(assignee_id, CASE WHEN v_action = 'start_execution' THEN m.id ELSE NULL END),
      version = version + 1,
      updated_at = clock_timestamp()
  WHERE office_id = p_office_id AND id = p_request_id;

  INSERT INTO private.request_history(
    office_id, request_id, kind, actor_id, reason, from_status, to_status
  ) VALUES (
    p_office_id, p_request_id,
    CASE WHEN new_req_status IS DISTINCT FROM r.status THEN 'status' ELSE 'note' END,
    m.user_id, history_reason,
    CASE WHEN new_req_status IS DISTINCT FROM r.status THEN r.status ELSE NULL END,
    CASE WHEN new_req_status IS DISTINCT FROM r.status THEN new_req_status ELSE NULL END
  );

  INSERT INTO private.request_workflow_commands(office_id, request_id, actor_id, idempotency_key, payload_digest)
  VALUES (p_office_id, p_request_id, m.user_id, p_idempotency_key, digest);

  PERFORM private.emit_business_event(
    p_office_id,
    audit_action,
    'request',
    p_request_id,
    p_idempotency_key,
    jsonb_build_object(
      'from_stage', cur_stage,
      'to_stage', next_stage,
      'delivery_channel', v_channel
    )
  );

  RETURN private.request_workflow_state(p_office_id, p_request_id);
END $$;

CREATE FUNCTION public.request_workflow_state(p_office_id uuid, p_request_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.request_workflow_state(p_office_id, p_request_id);
$$;

CREATE FUNCTION public.request_workflow_transition(
  p_office_id uuid,
  p_request_id uuid,
  p_expected_version integer,
  p_input jsonb,
  p_idempotency_key uuid
)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.request_workflow_transition(p_office_id, p_request_id, p_expected_version, p_input, p_idempotency_key);
$$;

REVOKE ALL ON FUNCTION
  private.request_workflow_charge_summary(uuid, uuid),
  private.request_workflow_can_review(public.requests, public.memberships, boolean),
  private.request_workflow_can_payment_gate(public.requests, public.memberships, boolean),
  private.request_workflow_state(uuid, uuid),
  private.request_workflow_transition(uuid, uuid, integer, jsonb, uuid),
  public.request_workflow_state(uuid, uuid),
  public.request_workflow_transition(uuid, uuid, integer, jsonb, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  private.request_workflow_state(uuid, uuid),
  private.request_workflow_transition(uuid, uuid, integer, jsonb, uuid),
  public.request_workflow_state(uuid, uuid),
  public.request_workflow_transition(uuid, uuid, integer, jsonb, uuid)
TO authenticated;

NOTIFY pgrst, 'reload schema';
