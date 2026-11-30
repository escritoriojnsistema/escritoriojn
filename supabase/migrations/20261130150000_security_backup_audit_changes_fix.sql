-- Fix: eventos de auditoria do cofre de backup eram rejeitados como PT422.
--
-- private.emit_business_event exige p_changes IS NOT DISTINCT FROM private.safe_audit_changes(p_changes).
-- safe_audit_changes descarta chaves fora da allowlist (run_id, sha256, encrypted,
-- removed_items, freed_bytes), devolvendo '{}'. Assim, toda chamada terminava em
-- RAISE 'GOVERNANCE_VALIDATION' ERRCODE='PT422' DEPOIS de inserir a cópia no cofre,
-- abortando a transação inteira: nenhum backup era gravado e a API respondia 422
-- ("Confira os parâmetros informados."). O detalhe do backup permanece em
-- private.security_backup_runs / private.security_backup_vault e em private.security_events;
-- o evento de auditoria registra a ação, o alvo e o horário, sem chaves não permitidas.
--
-- Estritamente corretivo: não altera dados, políticas, retenção, ACLs nem o allowlist global.

CREATE OR REPLACE FUNCTION private.security_backup_store_db_backup(
  p_office_id uuid,
  p_trigger text,
  p_file_name text,
  p_format text,
  p_archive_base64 text,
  p_sha256 text,
  p_plaintext_bytes bigint,
  p_stored_bytes bigint,
  p_encrypted boolean,
  p_records_count integer,
  p_files_count integer,
  p_tables_included text[]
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
  v_policy jsonb;
  v_retention integer;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);

  IF p_trigger NOT IN ('manual', 'pre_cleanup', 'scheduled')
     OR p_format NOT IN ('jn-db-backup-enc-v1', 'jn-db-backup-gzip-v1')
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_file_name IS NULL OR char_length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
     OR p_archive_base64 IS NULL OR char_length(p_archive_base64) = 0 THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  SELECT coalesce(raw_user_meta_data->>'full_name', email, 'Super administrador')
    INTO v_actor_name
    FROM auth.users
   WHERE id = v_actor;

  INSERT INTO private.security_backup_runs (
    office_id, trigger, status, storage_target, drive_file_id, drive_file_name, drive_folder_id,
    sha256, plaintext_bytes, stored_bytes, encrypted, records_count, files_count,
    tables_included, verified_at, created_by, created_by_name, error_message
  ) VALUES (
    p_office_id, p_trigger, 'verified', 'database', NULL, btrim(p_file_name), NULL,
    p_sha256, p_plaintext_bytes, p_stored_bytes, p_encrypted, p_records_count, p_files_count,
    coalesce(p_tables_included, ARRAY[]::text[]), clock_timestamp(), v_actor, v_actor_name, NULL
  )
  RETURNING id INTO v_run_id;

  INSERT INTO private.security_backup_vault (
    run_id, office_id, format, archive_base64, sha256
  ) VALUES (
    v_run_id, p_office_id, p_format, p_archive_base64, p_sha256
  );

  -- Enforce configured retention limit inside the database vault (never remove newest copies)
  SELECT private.security_backup_normalize_policy(policy)
    INTO v_policy
    FROM private.security_backup_policies
   WHERE office_id = p_office_id;
  v_retention := greatest(3, least(60, coalesce((v_policy->>'backup_retention_copies')::integer, 14)));

  WITH excess AS (
    SELECT r.id
      FROM private.security_backup_runs r
      JOIN private.security_backup_vault v ON v.run_id = r.id
     WHERE r.office_id = p_office_id
       AND r.deleted_at IS NULL
     ORDER BY r.created_at DESC
     OFFSET v_retention
  )
  DELETE FROM private.security_backup_vault v
   USING excess e
   WHERE v.run_id = e.id;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    'info',
    'backup',
    'Backup completo salvo e verificado no cofre do banco de dados (' || left(btrim(p_file_name), 80) || ').',
    v_actor
  );

  PERFORM private.emit_business_event(
    p_office_id,
    'security_backup.db_backup_stored',
    'office',
    p_office_id,
    gen_random_uuid(),
    '{}'::jsonb
  );

  RETURN jsonb_build_object('run_id', v_run_id, 'state', private.security_backup_state(p_office_id));
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_record_export(
  p_office_id uuid,
  p_run_id uuid,
  p_folder_label text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_name text;
  v_folder text;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  v_folder := coalesce(NULLIF(btrim(p_folder_label), ''), 'pasta local');

  UPDATE private.security_backup_runs
     SET exported_count = exported_count + 1,
         last_exported_at = clock_timestamp()
   WHERE office_id = p_office_id
     AND id = p_run_id
     AND deleted_at IS NULL
   RETURNING drive_file_name INTO v_name;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    'info',
    'backup',
    'Backup exportado com senha do super administrador para ' || left(v_folder, 60) || ' (' || left(coalesce(v_name, ''), 60) || ').',
    v_actor
  );

  PERFORM private.emit_business_event(
    p_office_id,
    'security_backup.exported_with_password',
    'office',
    p_office_id,
    gen_random_uuid(),
    '{}'::jsonb
  );

  RETURN private.security_backup_state(p_office_id);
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

  SELECT private.security_backup_normalize_policy(policy)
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

  SELECT r.id, r.sha256
    INTO v_backup_id, v_backup_sha
    FROM private.security_backup_runs r
    JOIN private.security_backup_vault v ON v.run_id = r.id
   WHERE r.office_id = p_office_id
     AND r.status = 'verified'
     AND r.deleted_at IS NULL
     AND (p_verified_backup_id IS NULL OR r.id = p_verified_backup_id)
     AND r.verified_at >= clock_timestamp() - interval '72 hours'
   ORDER BY r.verified_at DESC NULLS LAST, r.created_at DESC
   LIMIT 1;

  IF v_require_backup AND v_backup_id IS NULL THEN
    RAISE EXCEPTION 'BACKUP_REQUIRED_BEFORE_CLEANUP' USING ERRCODE = 'PT409';
  END IF;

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

  IF 'old_read_notifications' = ANY(p_categories) THEN
    DELETE FROM private.internal_notifications
     WHERE office_id = p_office_id
       AND read_at IS NOT NULL
       AND read_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed + v_count;
    v_freed := v_freed + (v_count::bigint * 512);
  END IF;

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
    'Limpeza segura concluída no banco: ' || v_removed || ' item(ns) elegível(is) removido(s) com dados críticos preservados.',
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
