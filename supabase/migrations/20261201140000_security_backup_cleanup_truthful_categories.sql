-- Attachments are intentionally excluded from this generic cleanup.
-- The former category only changed public.files.status='removido'; it did not delete the
-- Storage object. Counting size_bytes as freed storage was therefore inaccurate.
-- Keep cleanup limited to actual database rows until the dedicated Storage deletion
-- worker can reserve, authorize, delete and reconcile each object.
BEGIN;

CREATE OR REPLACE FUNCTION private.security_backup_cleanup_preview(p_office_id uuid, p_min_age_days integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy jsonb;
  v_age integer;
  v_cutoff timestamptz;
  c_invites integer := 0;
  b_invites bigint := 0;
  c_notifs integer := 0;
  b_notifs bigint := 0;
  c_logs integer := 0;
  b_logs bigint := 0;
  v_total_items integer;
  v_total_bytes bigint;
BEGIN
  PERFORM private.privacy_settings_actor(p_office_id);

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

  SELECT count(*)::integer, coalesce(sum(pg_column_size(t.*)), 0)::bigint
    INTO c_invites, b_invites
    FROM private.team_invitations t
   WHERE t.office_id = p_office_id
     AND (
       (t.status = 'pending' AND t.expires_at < v_cutoff)
       OR (t.status IN ('revoked', 'blocked') AND t.created_at < v_cutoff)
     );

  SELECT count(*)::integer, coalesce(sum(pg_column_size(t.*)), 0)::bigint
    INTO c_notifs, b_notifs
    FROM private.internal_notifications t
   WHERE t.office_id = p_office_id
     AND t.read_at IS NOT NULL
     AND t.read_at < v_cutoff;


  SELECT (
    (SELECT count(*) FROM private.security_backup_commands t
      WHERE t.office_id = p_office_id AND t.created_at < v_cutoff) +
    (SELECT count(*) FROM private.security_events t
      WHERE t.office_id = p_office_id AND t.severity = 'info' AND t.occurred_at < v_cutoff)
  )::integer,
  (
    (SELECT coalesce(sum(pg_column_size(t.*)), 0) FROM private.security_backup_commands t
      WHERE t.office_id = p_office_id AND t.created_at < v_cutoff) +
    (SELECT coalesce(sum(pg_column_size(t.*)), 0) FROM private.security_events t
      WHERE t.office_id = p_office_id AND t.severity = 'info' AND t.occurred_at < v_cutoff)
  )::bigint
    INTO c_logs, b_logs;

  v_total_items := c_invites + c_notifs + c_logs;
  v_total_bytes := b_invites + b_notifs + b_logs;

  RETURN jsonb_build_object(
    'observed_at', clock_timestamp(),
    'min_age_days', v_age,
    'total_items', v_total_items,
    'total_reclaimable_bytes', v_total_bytes,
    'protected_domains', jsonb_build_array(
      'Clientes ativos e histórico cadastral',
      'Solicitações abertas, em andamento e encerradas',
      'Cobranças, caixa, pagamentos e recibos financeiros',
      'Documentos válidos, assinaturas e arquivos protegidos',
      'Usuários ativos, permissões, arquivamentos e trilha de auditoria'
    ),
    'categories', jsonb_build_array(
      jsonb_build_object(
        'id', 'expired_invitations',
        'label', 'Convites expirados ou revogados',
        'description', 'Convites antigos já expirados ou cancelados fora do prazo.',
        'count', c_invites,
        'reclaimable_bytes', b_invites,
        'requires_backup', false,
        'protected_summary', 'Nunca remove membros ativos ou convites aceitos.'
      ),
      jsonb_build_object(
        'id', 'old_read_notifications',
        'label', 'Notificações já lidas antigas',
        'description', 'Avisos internos já lidos anteriores ao período de retenção.',
        'count', c_notifs,
        'reclaimable_bytes', b_notifs,
        'requires_backup', false,
        'protected_summary', 'Preserva todas as notificações não lidas e recentes.'
      ),

      jsonb_build_object(
        'id', 'archived_temp_logs',
        'label', 'Logs temporários e comandos antigos',
        'description', 'Chaves de idempotência expiradas e eventos informativos antigos.',
        'count', c_logs,
        'reclaimable_bytes', b_logs,
        'requires_backup', true,
        'protected_summary', 'Mantém intactos a auditoria legal, os eventos de backup e os alertas críticos.'
      )
    )
  );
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
  IF p_categories IS NULL
     OR array_length(p_categories, 1) IS NULL
     OR NOT (p_categories <@ ARRAY[
       'expired_invitations',
       'old_read_notifications',
       'archived_temp_logs'
     ]::text[]) THEN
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
    OR ('archived_temp_logs' = ANY(p_categories));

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
    WITH del AS (
      DELETE FROM private.team_invitations t
       WHERE t.office_id = p_office_id
         AND (
           (t.status = 'pending' AND t.expires_at < v_cutoff)
           OR (t.status IN ('revoked', 'blocked') AND t.created_at < v_cutoff)
         )
      RETURNING pg_column_size(t.*) AS b
    )
    SELECT count(*)::integer, coalesce(sum(b), 0)::bigint INTO v_count, v_bytes FROM del;
    v_removed := v_removed + v_count;
    v_freed := v_freed + v_bytes;
  END IF;

  IF 'old_read_notifications' = ANY(p_categories) THEN
    WITH del AS (
      DELETE FROM private.internal_notifications t
       WHERE t.office_id = p_office_id
         AND t.read_at IS NOT NULL
         AND t.read_at < v_cutoff
      RETURNING pg_column_size(t.*) AS b
    )
    SELECT count(*)::integer, coalesce(sum(b), 0)::bigint INTO v_count, v_bytes FROM del;
    v_removed := v_removed + v_count;
    v_freed := v_freed + v_bytes;
  END IF;


  IF 'archived_temp_logs' = ANY(p_categories) THEN
    WITH del AS (
      DELETE FROM private.security_backup_commands t
       WHERE t.office_id = p_office_id AND t.created_at < v_cutoff
      RETURNING pg_column_size(t.*) AS b
    )
    SELECT count(*)::integer, coalesce(sum(b), 0)::bigint INTO v_count, v_bytes FROM del;
    v_removed := v_removed + v_count;
    v_freed := v_freed + v_bytes;

    WITH del AS (
      DELETE FROM private.security_events t
       WHERE t.office_id = p_office_id
         AND t.severity = 'info'
         AND t.category <> 'backup'
         AND t.occurred_at < v_cutoff
      RETURNING pg_column_size(t.*) AS b
    )
    SELECT count(*)::integer, coalesce(sum(b), 0)::bigint INTO v_count, v_bytes FROM del;
    v_removed := v_removed + v_count;
    v_freed := v_freed + v_bytes;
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
    'Limpeza segura concluída no banco: ' || v_removed || ' registro(s) removido(s) (' || v_freed || ' bytes), dados críticos preservados.',
    v_actor
  );

  PERFORM private.emit_business_event(
    p_office_id,
    'security_backup.cleanup_executed',
    'office',
    p_office_id,
    gen_random_uuid(),
    jsonb_build_object('run_id', v_run_id, 'removed_items', v_removed, 'freed_bytes', v_freed)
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


NOTIFY pgrst, 'reload schema';
COMMIT;
