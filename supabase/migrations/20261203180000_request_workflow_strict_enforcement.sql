-- Additive strict enforcement for the sequential 5-stage request workflow:
-- 1. Ensures newly opened requests awaiting assignment ('aguardando_responsavel') start at Stage 1 ('inicio'),
--    never skipping directly to Stage 2 ('execucao').
-- 2. Prevents bypassing the sequential workflow (Inicio -> Execucao -> Revisao -> Pagamento -> Entrega)
--    via direct status='concluido' or regressing to 'aberto' in private.request_mutate, while preserving
--    atomic internal completion in private.quick_operation.

DO $workflow_strict$
DECLARE
  source text;
  updated text;
BEGIN
  -- 1. Map 'aguardando_responsavel' (without persisted workflow step) to Stage 1 ('inicio') in state & transition.
  source := pg_get_functiondef('private.request_workflow_state(uuid,uuid)'::regprocedure);
  updated := replace(
    source,
    'ELSIF is_preintake OR r.status = ''aberto'' THEN',
    'ELSIF is_preintake OR r.status IN (''aberto'', ''aguardando_responsavel'') THEN'
  );
  IF updated = source OR strpos(updated, '''aguardando_responsavel''') = 0 THEN
    RAISE EXCEPTION 'Workflow state stage-1 contract changed';
  END IF;
  EXECUTE updated;

  source := pg_get_functiondef('private.request_workflow_transition(uuid,uuid,integer,jsonb,uuid)'::regprocedure);
  updated := replace(
    source,
    'cur_stage := CASE WHEN r.status = ''aberto'' THEN ''inicio'' ELSE ''execucao'' END;',
    'cur_stage := CASE WHEN r.status IN (''aberto'', ''aguardando_responsavel'') THEN ''inicio'' ELSE ''execucao'' END;'
  );
  IF updated = source OR strpos(updated, '''aguardando_responsavel''') = 0 THEN
    RAISE EXCEPTION 'Workflow transition stage-1 contract changed';
  END IF;
  EXECUTE updated;

  -- 2. Block out-of-order completion or regression to 'aberto' in private.request_mutate
  --    while keeping internal quick_operation completion intact.
  source := pg_get_functiondef('private.request_mutate(uuid,uuid,integer,jsonb,uuid)'::regprocedure);
  updated := replace(
    source,
    'IF next_status=r.status OR (r.triaged_at IS NULL AND next_status=''concluido'') THEN RAISE EXCEPTION ''REQUEST_CONFLICT'' USING ERRCODE=''PT409'';END IF;r.status:=next_status;',
    'IF next_status=''concluido'' AND NOT (
      r.origin=''presencial''
      AND reason_text=''Atendimento rapido concluido''
      AND NOT EXISTS(SELECT 1 FROM private.request_workflow_steps ws WHERE ws.office_id=p_office_id AND ws.request_id=r.id)
    ) THEN
      RAISE EXCEPTION ''WORKFLOW_INVALID_TRANSITION'' USING ERRCODE=''PT409'';
    END IF;
    IF next_status=''aberto'' AND EXISTS(
      SELECT 1 FROM private.request_workflow_steps ws
      WHERE ws.office_id=p_office_id AND ws.request_id=r.id AND ws.current_stage<>''inicio''
    ) THEN
      RAISE EXCEPTION ''WORKFLOW_INVALID_TRANSITION'' USING ERRCODE=''PT409'';
    END IF;
    IF next_status=r.status OR (r.triaged_at IS NULL AND next_status=''concluido'') THEN RAISE EXCEPTION ''REQUEST_CONFLICT'' USING ERRCODE=''PT409'';END IF;r.status:=next_status;'
  );
  IF updated = source OR strpos(updated, 'WORKFLOW_INVALID_TRANSITION') = 0 THEN
    RAISE EXCEPTION 'Request mutate strict workflow contract changed';
  END IF;
  EXECUTE updated;
END $workflow_strict$;

NOTIFY pgrst, 'reload schema';
