-- Corrective migration for 20261129120000_security_backup_drive.
-- private.emit_business_event rejects any `changes` payload that private.safe_audit_changes would alter,
-- and safe_audit_changes keeps only a small allowlist of keys. The payloads with run_id/status and
-- run_id/removed_items/freed_bytes therefore raised GOVERNANCE_VALIDATION (PT422) and aborted
-- security_backup_record_run and security_backup_cleanup_execute.
-- Run details are already stored in private.security_backup_runs, private.security_cleanup_runs and
-- private.security_events, so the audit event is emitted with an empty changes object.
-- Only function bodies change; signatures, ownership and grants stay the same. No data is touched.

CREATE OR REPLACE FUNCTION private.security_backup_record_run(
  p_office_id uuid,
  p_trigger text,
  p_status text,
  p_drive_file_id text,
  p_drive_file_name text,
  p_drive_folder_id text,
  p_sha256 text,
  p_plaintext_bytes bigint,
  p_stored_bytes bigint,
  p_encrypted boolean,
  p_records_count integer,
  p_files_count integer,
  p_tables_included text[],
  p_verified_at timestamptz,
  p_error_message text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_actor_name text;
  v_run_id uuid;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  SELECT coalesce(raw_user_meta_data->>'full_name', email, 'Super administrador')
    INTO v_actor_name
    FROM auth.users
   WHERE id = v_actor;

  INSERT INTO private.security_backup_runs (
    office_id, trigger, status, drive_file_id, drive_file_name, drive_folder_id,
    sha256, plaintext_bytes, stored_bytes, encrypted, records_count, files_count,
    tables_included, verified_at, created_by, created_by_name, error_message
  ) VALUES (
    p_office_id, p_trigger, p_status, p_drive_file_id, p_drive_file_name, p_drive_folder_id,
    p_sha256, p_plaintext_bytes, p_stored_bytes, p_encrypted, p_records_count, p_files_count,
    coalesce(p_tables_included, ARRAY[]::text[]), p_verified_at, v_actor, v_actor_name, p_error_message
  )
  RETURNING id INTO v_run_id;

  IF p_drive_folder_id IS NOT NULL AND p_drive_folder_id ~ '^[A-Za-z0-9_-]{8,160}$' THEN
    UPDATE private.security_backup_policies
       SET policy = jsonb_set(policy, '{drive_folder_id}', to_jsonb(p_drive_folder_id), true),
           updated_at = clock_timestamp()
     WHERE office_id = p_office_id
       AND coalesce(policy->>'drive_folder_id', '') = '';
  END IF;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    CASE WHEN p_status = 'verified' THEN 'info' WHEN p_status = 'uploaded' THEN 'warning' ELSE 'critical' END,
    'backup',
    CASE WHEN p_status = 'verified'
      THEN 'Backup completo enviado e verificado com SHA-256 no Google Drive (' || left(p_drive_file_name, 80) || ').'
      ELSE 'Backup concluído com ressalva ou falha (' || left(coalesce(p_error_message, p_status), 100) || ').'
    END,
    v_actor
  );

  PERFORM private.emit_business_event(p_office_id, 'security_backup.run_recorded', 'office', p_office_id, gen_random_uuid(), '{}'::jsonb);
  RETURN jsonb_build_object('run_id', v_run_id, 'state', private.security_backup_state(p_office_id));
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_cleanup_execute(
  p_office_id uuid,
  p_categories text[],
  p_min_age_days integer,
  p_verified_backup_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_actor_name text;
  v_policy jsonb;
  v_require_backup boolean;
  v_backup_id uuid;
  v_backup_sha text;
  v_age integer;
  v_cutoff timestamptz;
  v_removed integer := 0;
  v_freed bigint := 0;
  v_count integer := 0;
  v_bytes bigint := 0;
  v_run_id uuid;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  IF p_categories IS NULL OR array_length(p_categories, 1) IS NULL THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  SELECT coalesce(policy, private.security_backup_default_policy())
    INTO v_policy
    FROM private.security_backup_policies
   WHERE office_id = p_office_id;
  v_policy := coalesce(v_policy, private.security_backup_default_policy());

  v_age := coalesce(p_min_age_days, (v_policy->>'cleanup_min_age_days')::integer, 90);
  IF v_age < 30 OR v_age > 365 THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END IF;
  v_cutoff := clock_timestamp() - make_interval(days => v_age);

  v_require_backup := coalesce((v_policy->>'require_verified_backup_before_cleanup')::boolean, true)
    OR (p_categories && ARRAY['quarantined_rejected_files','archived_temp_logs','archived_closed_records']);

  SELECT id, sha256
    INTO v_backup_id, v_backup_sha
    FROM private.security_backup_runs
   WHERE office_id = p_office_id
     AND status = 'verified'
     AND deleted_at IS NULL
     AND (p_verified_backup_id IS NULL OR id = p_verified_backup_id)
     AND verified_at >= clock_timestamp() - interval '72 hours'
   ORDER BY verified_at DESC NULLS LAST, created_at DESC
   LIMIT 1;

  IF v_require_backup AND v_backup_id IS NULL THEN
    RAISE EXCEPTION 'BACKUP_REQUIRED_BEFORE_CLEANUP' USING ERRCODE = 'PT409';
  END IF;

  -- 1. Expired or revoked invitations only (never accepted or active members)
  IF 'expired_invitations' = ANY(p_categories) THEN
    DELETE FROM private.team_invitations
     WHERE office_id = p_office_id
       AND (
         (status = 'pending' AND expires_at < v_cutoff)
         OR (status IN ('revoked', 'blocked') AND created_at < v_cutoff)
       );
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed + v_count;
    v_freed := v_freed + (v_count::bigint * 1024);
  END IF;

  -- 2. Old already-read internal notifications only (never unread notifications)
  IF 'old_read_notifications' = ANY(p_categories) THEN
    DELETE FROM private.internal_notifications
     WHERE office_id = p_office_id
       AND read_at IS NOT NULL
       AND read_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed + v_count;
    v_freed := v_freed + (v_count::bigint * 512);
  END IF;

  -- 3. Rejected or abandoned upload intents only (never available/quarantined/protected/legal_hold files)
  IF 'quarantined_rejected_files' = ANY(p_categories) THEN
    WITH purged AS (
      UPDATE public.files
         SET status = 'removido',
             updated_at = clock_timestamp()
       WHERE office_id = p_office_id
         AND status IN ('rejeitado', 'aguardando_upload')
         AND protected = false
         AND legal_hold = false
         AND (retain_until IS NULL OR retain_until < clock_timestamp())
         AND updated_at < v_cutoff
      RETURNING size_bytes
    )
    SELECT count(*)::integer, coalesce(sum(size_bytes), 0)::bigint
      INTO v_count, v_bytes
      FROM purged;
    v_removed := v_removed + v_count;
    v_freed := v_freed + v_bytes;
  END IF;

  -- 4. Old idempotency command caches and old info-level operational events (never audit_events or critical alerts)
  IF 'archived_temp_logs' = ANY(p_categories) THEN
    DELETE FROM private.security_backup_commands
     WHERE office_id = p_office_id AND created_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed + v_count;
    v_freed := v_freed + (v_count::bigint * 1024);

    DELETE FROM private.security_events
     WHERE office_id = p_office_id AND severity = 'info' AND occurred_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed + v_count;
    v_freed := v_freed + (v_count::bigint * 1024);
  END IF;

  -- 5. Auxiliary archive command receipts only (never requests, customers, or financial records)
  IF 'archived_closed_records' = ANY(p_categories) THEN
    DELETE FROM private.request_archive_commands
     WHERE office_id = p_office_id AND created_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed + v_count;
    v_freed := v_freed + (v_count::bigint * 1024);
  END IF;

  SELECT coalesce(raw_user_meta_data->>'full_name', email, 'Super administrador')
    INTO v_actor_name
    FROM auth.users
   WHERE id = v_actor;

  INSERT INTO private.security_cleanup_runs (
    office_id, created_by, created_by_name, categories, removed_items, freed_bytes,
    verified_backup_id, verified_backup_sha256, status
  ) VALUES (
    p_office_id, v_actor, v_actor_name, p_categories, v_removed, v_freed,
    v_backup_id, v_backup_sha, 'completed'
  )
  RETURNING id INTO v_run_id;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    'info',
    'cleanup',
    'Limpeza segura concluída: ' || v_removed || ' item(ns) elegível(is) removido(s) com dados críticos preservados.',
    v_actor
  );

  PERFORM private.emit_business_event(
    p_office_id,
    'security_backup.cleanup_executed',
    'office',
    p_office_id,
    gen_random_uuid(),
    '{}'::jsonb
  );

  RETURN jsonb_build_object(
    'run_id', v_run_id,
    'removed_items', v_removed,
    'freed_bytes', v_freed,
    'verified_backup_id', v_backup_id,
    'verified_backup_sha256', v_backup_sha,
    'state', private.security_backup_state(p_office_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION
  private.security_backup_record_run(uuid, text, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[], timestamptz, text),
  private.security_backup_cleanup_execute(uuid, text[], integer, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  private.security_backup_record_run(uuid, text, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[], timestamptz, text),
  private.security_backup_cleanup_execute(uuid, text[], integer, uuid)
TO authenticated;

NOTIFY pgrst, 'reload schema';
