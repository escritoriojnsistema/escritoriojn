ALTER TABLE private.payment_terminals
  ADD COLUMN archived_at timestamptz,
  ADD CONSTRAINT payment_terminals_archived_inactive CHECK (archived_at IS NULL OR status='inactive');

DO $archive_terminal$
DECLARE
  source text;
  updated text;
BEGIN
  source := pg_get_functiondef('private.payment_providers_build_state(uuid)'::regprocedure);
  updated := replace(source,'WHERE t.office_id = p_office_id;',
    'WHERE t.office_id = p_office_id AND t.archived_at IS NULL;');
  IF source=updated THEN RAISE EXCEPTION 'Terminal settings query has drifted'; END IF;
  EXECUTE updated;

  source := pg_get_functiondef('private.payment_terminal_test(uuid,uuid)'::regprocedure);
  updated := replace(source,'WHERE office_id=p_office_id AND id=p_terminal_id)',
    'WHERE office_id=p_office_id AND id=p_terminal_id AND archived_at IS NULL)');
  IF source=updated THEN RAISE EXCEPTION 'Terminal test contract has drifted'; END IF;
  EXECUTE updated;

  source := pg_get_functiondef('private.payment_terminal_save(uuid,uuid,uuid,text,text,text,text,text,uuid,text)'::regprocedure);
  updated := replace(source,'WHERE office_id = p_office_id AND id = p_terminal_id',
    'WHERE office_id = p_office_id AND id = p_terminal_id AND archived_at IS NULL');
  IF source=updated THEN RAISE EXCEPTION 'Terminal edit contract has drifted'; END IF;
  EXECUTE updated;
  source := pg_get_functiondef('private.payment_terminal_deactivate(uuid,uuid,text)'::regprocedure);
  updated := replace(source,'WHERE office_id = p_office_id AND id = p_terminal_id',
    'WHERE office_id = p_office_id AND id = p_terminal_id AND archived_at IS NULL');
  IF source=updated THEN RAISE EXCEPTION 'Terminal deactivation contract has drifted'; END IF;
  EXECUTE updated;
END $archive_terminal$;

CREATE FUNCTION private.payment_terminal_remove(p_office_id uuid,p_terminal_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  terminal private.payment_terminals;
BEGIN
  PERFORM private.payment_providers_actor(p_office_id);
  SELECT * INTO terminal FROM private.payment_terminals
  WHERE office_id=p_office_id AND id=p_terminal_id FOR UPDATE;
  PERFORM private.payment_providers_actor(p_office_id);
  IF terminal.id IS NULL THEN
    RAISE EXCEPTION 'TERMINAL_NOT_FOUND' USING ERRCODE='PT404';
  END IF;
  IF terminal.archived_at IS NULL THEN
    IF EXISTS (
      SELECT FROM private.payment_checkout_intents i
      WHERE i.office_id=p_office_id AND i.terminal_id=p_terminal_id
        AND i.state IN ('processing','pending_reconciliation','awaiting_payment')
        AND (i.provider_reference IS NOT NULL OR i.provider_version IS NOT NULL)
        AND (i.state<>'awaiting_payment' OR i.expires_at>clock_timestamp())
    ) THEN
      RAISE EXCEPTION 'TERMINAL_HAS_PENDING_PAYMENT' USING ERRCODE='PT409';
    END IF;
    UPDATE private.payment_terminals
    SET status='inactive', archived_at=clock_timestamp(), updated_at=clock_timestamp()
    WHERE office_id=p_office_id AND id=p_terminal_id;
    PERFORM private.emit_business_event(
      p_office_id,'payment_terminals.removed','payment_terminal',p_terminal_id,gen_random_uuid(),'{}'::jsonb
    );
  END IF;
  RETURN private.payment_providers_build_state(p_office_id);
END $$;

CREATE FUNCTION public.payment_terminal_remove(p_office_id uuid,p_terminal_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT private.payment_terminal_remove(p_office_id,p_terminal_id);
$$;

REVOKE ALL ON FUNCTION private.payment_terminal_remove(uuid,uuid),public.payment_terminal_remove(uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.payment_terminal_remove(uuid,uuid),public.payment_terminal_remove(uuid,uuid)
TO authenticated;
