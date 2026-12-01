-- Security & Backup <-> Archives Integration (Strictly Additive)
-- Built on top of 20261201140000_security_backup_cleanup_truthful_categories.sql.
-- Adds archival tracking for security events, cleanup history, and backup records
-- so archived items move cleanly out of the active Segurança e Backup views and
-- are preserved inside Configurações -> Arquivados -> Segurança e Backup.

BEGIN;

ALTER TABLE private.security_events
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE private.security_cleanup_runs
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE private.security_backup_runs
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS security_events_office_active_idx
  ON private.security_events (office_id, occurred_at DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS security_events_office_archived_idx
  ON private.security_events (office_id, archived_at DESC)
  WHERE archived_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS security_cleanup_runs_office_active_idx
  ON private.security_cleanup_runs (office_id, created_at DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS security_cleanup_runs_office_archived_idx
  ON private.security_cleanup_runs (office_id, archived_at DESC)
  WHERE archived_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS security_backup_runs_office_archived_idx
  ON private.security_backup_runs (office_id, archived_at DESC)
  WHERE archived_at IS NOT NULL AND deleted_at IS NULL;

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

  -- Archived security events are preserved in Arquivados and never included in cleanup.
  SELECT (
    (SELECT count(*) FROM private.security_backup_commands t
      WHERE t.office_id = p_office_id AND t.created_at < v_cutoff) +
    (SELECT count(*) FROM private.security_events t
      WHERE t.office_id = p_office_id
        AND t.archived_at IS NULL
        AND t.severity = 'info'
        AND t.category <> 'backup'
        AND t.occurred_at < v_cutoff)
  )::integer,
  (
    (SELECT coalesce(sum(pg_column_size(t.*)), 0) FROM private.security_backup_commands t
      WHERE t.office_id = p_office_id AND t.created_at < v_cutoff) +
    (SELECT coalesce(sum(pg_column_size(t.*)), 0) FROM private.security_events t
      WHERE t.office_id = p_office_id
        AND t.archived_at IS NULL
        AND t.severity = 'info'
        AND t.category <> 'backup'
        AND t.occurred_at < v_cutoff)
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
        'description', 'Chaves de idempotência expiradas e eventos informativos antigos não arquivados.',
        'count', c_logs,
        'reclaimable_bytes', b_logs,
        'requires_backup', true,
        'protected_summary', 'Mantém intactos a auditoria legal, itens arquivados, eventos de backup e alertas críticos.'
      )
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_state(p_office_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rev integer := 0;
  v_policy jsonb;
  v_preview jsonb;
  v_last_verified jsonb;
BEGIN
  PERFORM private.privacy_settings_actor(p_office_id);

  SELECT revision, private.security_backup_normalize_policy(policy)
    INTO v_rev, v_policy
    FROM private.security_backup_policies
   WHERE office_id = p_office_id;

  v_rev := coalesce(v_rev, 0);
  v_policy := coalesce(v_policy, private.security_backup_default_policy());
  v_preview := private.security_backup_cleanup_preview(p_office_id, NULL);

  SELECT jsonb_build_object(
    'id', r.id,
    'trigger', r.trigger,
    'status', r.status,
    'storage_target', r.storage_target,
    'file_name', r.drive_file_name,
    'sha256', r.sha256,
    'plaintext_bytes', r.plaintext_bytes,
    'stored_bytes', r.stored_bytes,
    'encrypted', r.encrypted,
    'records_count', r.records_count,
    'files_count', r.files_count,
    'tables_included', to_jsonb(r.tables_included),
    'has_vault_payload', EXISTS (SELECT 1 FROM private.security_backup_vault v WHERE v.run_id = r.id),
    'exported_count', r.exported_count,
    'last_exported_at', r.last_exported_at,
    'verified_at', r.verified_at,
    'created_at', r.created_at,
    'created_by_name', r.created_by_name,
    'error_message', r.error_message,
    'archived_at', r.archived_at
  )
    INTO v_last_verified
    FROM private.security_backup_runs r
   WHERE r.office_id = p_office_id
     AND r.status = 'verified'
     AND r.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM private.security_backup_vault v WHERE v.run_id = r.id)
   ORDER BY r.verified_at DESC NULLS LAST, r.created_at DESC
   LIMIT 1;

  RETURN jsonb_build_object(
    'revision', v_rev,
    'observed_at', clock_timestamp(),
    'policy', v_policy,
    'usage', jsonb_build_object(
      'customers', (SELECT count(*) FROM public.customers WHERE office_id = p_office_id),
      'requests', (SELECT count(*) FROM public.requests WHERE office_id = p_office_id),
      'files', (SELECT count(*) FROM public.files WHERE office_id = p_office_id AND status <> 'removido'),
      'declared_file_bytes', (SELECT coalesce(sum(size_bytes), 0) FROM public.files WHERE office_id = p_office_id AND status <> 'removido'),
      'vault_backup_bytes', (
        SELECT coalesce(sum(r.stored_bytes), 0)
          FROM private.security_backup_runs r
          JOIN private.security_backup_vault v ON v.run_id = r.id
         WHERE r.office_id = p_office_id AND r.deleted_at IS NULL
      ),
      'vault_backup_count', (
        SELECT count(*)::integer
          FROM private.security_backup_runs r
          JOIN private.security_backup_vault v ON v.run_id = r.id
         WHERE r.office_id = p_office_id AND r.deleted_at IS NULL
      ),
      'reclaimable_bytes', coalesce((v_preview->>'total_reclaimable_bytes')::bigint, 0)
    ),
    'alerts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id,
        'occurred_at', e.occurred_at,
        'severity', e.severity,
        'category', e.category,
        'summary', e.summary,
        'archived_at', e.archived_at
      ) ORDER BY e.occurred_at DESC)
      FROM (
        SELECT * FROM private.security_events
         WHERE office_id = p_office_id
           AND archived_at IS NULL
         ORDER BY occurred_at DESC
         LIMIT 25
      ) e
    ), '[]'::jsonb),
    'archived_events_count', (
      SELECT count(*)::integer
        FROM private.security_events
       WHERE office_id = p_office_id
         AND archived_at IS NOT NULL
    ),
    'backups', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id,
        'trigger', r.trigger,
        'status', r.status,
        'storage_target', r.storage_target,
        'file_name', r.drive_file_name,
        'sha256', r.sha256,
        'plaintext_bytes', r.plaintext_bytes,
        'stored_bytes', r.stored_bytes,
        'encrypted', r.encrypted,
        'records_count', r.records_count,
        'files_count', r.files_count,
        'tables_included', to_jsonb(r.tables_included),
        'has_vault_payload', r.has_vault_payload,
        'exported_count', r.exported_count,
        'last_exported_at', r.last_exported_at,
        'verified_at', r.verified_at,
        'created_at', r.created_at,
        'created_by_name', r.created_by_name,
        'error_message', r.error_message,
        'archived_at', r.archived_at
      ) ORDER BY r.created_at DESC)
      FROM (
        SELECT r.*, EXISTS (SELECT 1 FROM private.security_backup_vault v WHERE v.run_id = r.id) AS has_vault_payload
          FROM private.security_backup_runs r
         WHERE r.office_id = p_office_id
           AND r.deleted_at IS NULL
           AND r.archived_at IS NULL
         ORDER BY r.created_at DESC
         LIMIT 30
      ) r
    ), '[]'::jsonb),
    'backups_total', (
      SELECT count(*)::integer
        FROM private.security_backup_runs
       WHERE office_id = p_office_id
         AND deleted_at IS NULL
         AND archived_at IS NULL
    ),
    'archived_backups_count', (
      SELECT count(*)::integer
        FROM private.security_backup_runs
       WHERE office_id = p_office_id
         AND deleted_at IS NULL
         AND archived_at IS NOT NULL
    ),
    'cleanups', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id,
        'created_at', c.created_at,
        'created_by_name', c.created_by_name,
        'categories', to_jsonb(c.categories),
        'removed_items', c.removed_items,
        'freed_bytes', c.freed_bytes,
        'verified_backup_id', c.verified_backup_id,
        'verified_backup_sha256', c.verified_backup_sha256,
        'status', c.status,
        'archived_at', c.archived_at
      ) ORDER BY c.created_at DESC)
      FROM (
        SELECT * FROM private.security_cleanup_runs
         WHERE office_id = p_office_id
           AND archived_at IS NULL
         ORDER BY created_at DESC
         LIMIT 25
      ) c
    ), '[]'::jsonb),
    'cleanups_total', (
      SELECT count(*)::integer
        FROM private.security_cleanup_runs
       WHERE office_id = p_office_id
         AND archived_at IS NULL
    ),
    'archived_cleanups_count', (
      SELECT count(*)::integer
        FROM private.security_cleanup_runs
       WHERE office_id = p_office_id
         AND archived_at IS NOT NULL
    ),
    'last_verified_backup', v_last_verified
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
         AND t.archived_at IS NULL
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
    'Limpeza do banco concluída: ' || v_removed || ' registro(s) removido(s) (' || v_freed || ' bytes), dados críticos preservados.',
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

CREATE OR REPLACE FUNCTION private.security_backup_archive_events(
  p_office_id uuid,
  p_event_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_count integer := 0;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);

  IF p_event_ids IS NULL OR array_length(p_event_ids, 1) IS NULL THEN
    UPDATE private.security_events
       SET archived_at = clock_timestamp(),
           archived_by = v_actor
     WHERE office_id = p_office_id
       AND archived_at IS NULL;
  ELSE
    UPDATE private.security_events
       SET archived_at = clock_timestamp(),
           archived_by = v_actor
     WHERE office_id = p_office_id
       AND archived_at IS NULL
       AND id = ANY(p_event_ids);
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    PERFORM private.emit_business_event(
      p_office_id,
      'security_backup.events_archived',
      'office',
      p_office_id,
      gen_random_uuid(),
      '{}'::jsonb
    );
  END IF;

  RETURN jsonb_build_object(
    'archived_count', v_count,
    'state', private.security_backup_state(p_office_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_archive_cleanups(
  p_office_id uuid,
  p_cleanup_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_count integer := 0;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);

  IF p_cleanup_ids IS NULL OR array_length(p_cleanup_ids, 1) IS NULL THEN
    UPDATE private.security_cleanup_runs
       SET archived_at = clock_timestamp(),
           archived_by = v_actor
     WHERE office_id = p_office_id
       AND archived_at IS NULL;
  ELSE
    UPDATE private.security_cleanup_runs
       SET archived_at = clock_timestamp(),
           archived_by = v_actor
     WHERE office_id = p_office_id
       AND archived_at IS NULL
       AND id = ANY(p_cleanup_ids);
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    PERFORM private.emit_business_event(
      p_office_id,
      'security_backup.cleanups_archived',
      'office',
      p_office_id,
      gen_random_uuid(),
      '{}'::jsonb
    );
  END IF;

  RETURN jsonb_build_object(
    'archived_count', v_count,
    'state', private.security_backup_state(p_office_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_archive_backups(
  p_office_id uuid,
  p_backup_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_count integer := 0;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);

  IF p_backup_ids IS NULL OR array_length(p_backup_ids, 1) IS NULL THEN
    UPDATE private.security_backup_runs
       SET archived_at = clock_timestamp(),
           archived_by = v_actor
     WHERE office_id = p_office_id
       AND deleted_at IS NULL
       AND archived_at IS NULL;
  ELSE
    UPDATE private.security_backup_runs
       SET archived_at = clock_timestamp(),
           archived_by = v_actor
     WHERE office_id = p_office_id
       AND deleted_at IS NULL
       AND archived_at IS NULL
       AND id = ANY(p_backup_ids);
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    PERFORM private.emit_business_event(
      p_office_id,
      'security_backup.backups_archived',
      'office',
      p_office_id,
      gen_random_uuid(),
      '{}'::jsonb
    );
  END IF;

  RETURN jsonb_build_object(
    'archived_count', v_count,
    'state', private.security_backup_state(p_office_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_archived_list(p_office_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.privacy_settings_actor(p_office_id);

  RETURN jsonb_build_object(
    'observed_at', clock_timestamp(),
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', e.id,
        'occurred_at', e.occurred_at,
        'severity', e.severity,
        'category', e.category,
        'summary', e.summary,
        'archived_at', e.archived_at,
        'archived_by_name', e.archived_by_name
      ) ORDER BY e.archived_at DESC, e.occurred_at DESC)
      FROM (
        SELECT
          ev.*,
          (
            SELECT coalesce(u.raw_user_meta_data->>'full_name', u.email, 'Super administrador')
              FROM auth.users u
             WHERE u.id = ev.archived_by
          ) AS archived_by_name
          FROM private.security_events ev
         WHERE ev.office_id = p_office_id
           AND ev.archived_at IS NOT NULL
         ORDER BY ev.archived_at DESC, ev.occurred_at DESC
         LIMIT 100
      ) e
    ), '[]'::jsonb),
    'events_total', (
      SELECT count(*)::integer
        FROM private.security_events
       WHERE office_id = p_office_id
         AND archived_at IS NOT NULL
    ),
    'cleanups', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id,
        'created_at', c.created_at,
        'created_by_name', c.created_by_name,
        'categories', to_jsonb(c.categories),
        'removed_items', c.removed_items,
        'freed_bytes', c.freed_bytes,
        'verified_backup_id', c.verified_backup_id,
        'verified_backup_sha256', c.verified_backup_sha256,
        'status', c.status,
        'archived_at', c.archived_at,
        'archived_by_name', c.archived_by_name
      ) ORDER BY c.archived_at DESC, c.created_at DESC)
      FROM (
        SELECT
          cr.*,
          (
            SELECT coalesce(u.raw_user_meta_data->>'full_name', u.email, 'Super administrador')
              FROM auth.users u
             WHERE u.id = cr.archived_by
          ) AS archived_by_name
          FROM private.security_cleanup_runs cr
         WHERE cr.office_id = p_office_id
           AND cr.archived_at IS NOT NULL
         ORDER BY cr.archived_at DESC, cr.created_at DESC
         LIMIT 100
      ) c
    ), '[]'::jsonb),
    'cleanups_total', (
      SELECT count(*)::integer
        FROM private.security_cleanup_runs
       WHERE office_id = p_office_id
         AND archived_at IS NOT NULL
    ),
    'backups', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.id,
        'trigger', r.trigger,
        'status', r.status,
        'storage_target', r.storage_target,
        'file_name', r.drive_file_name,
        'sha256', r.sha256,
        'plaintext_bytes', r.plaintext_bytes,
        'stored_bytes', r.stored_bytes,
        'encrypted', r.encrypted,
        'records_count', r.records_count,
        'files_count', r.files_count,
        'tables_included', to_jsonb(r.tables_included),
        'has_vault_payload', r.has_vault_payload,
        'exported_count', r.exported_count,
        'last_exported_at', r.last_exported_at,
        'verified_at', r.verified_at,
        'created_at', r.created_at,
        'created_by_name', r.created_by_name,
        'error_message', r.error_message,
        'archived_at', r.archived_at,
        'archived_by_name', r.archived_by_name
      ) ORDER BY r.archived_at DESC, r.created_at DESC)
      FROM (
        SELECT
          br.*,
          EXISTS (SELECT 1 FROM private.security_backup_vault v WHERE v.run_id = br.id) AS has_vault_payload,
          (
            SELECT coalesce(u.raw_user_meta_data->>'full_name', u.email, 'Super administrador')
              FROM auth.users u
             WHERE u.id = br.archived_by
          ) AS archived_by_name
          FROM private.security_backup_runs br
         WHERE br.office_id = p_office_id
           AND br.deleted_at IS NULL
           AND br.archived_at IS NOT NULL
         ORDER BY br.archived_at DESC, br.created_at DESC
         LIMIT 100
      ) r
    ), '[]'::jsonb),
    'backups_total', (
      SELECT count(*)::integer
        FROM private.security_backup_runs
       WHERE office_id = p_office_id
         AND deleted_at IS NULL
         AND archived_at IS NOT NULL
    )
  );
END;
$$;

-- Public SECURITY INVOKER wrappers
CREATE OR REPLACE FUNCTION public.security_backup_archive_events(
  p_office_id uuid,
  p_event_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.security_backup_archive_events(p_office_id, p_event_ids);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_archive_cleanups(
  p_office_id uuid,
  p_cleanup_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.security_backup_archive_cleanups(p_office_id, p_cleanup_ids);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_archive_backups(
  p_office_id uuid,
  p_backup_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.security_backup_archive_backups(p_office_id, p_backup_ids);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_archived_list(p_office_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.security_backup_archived_list(p_office_id);
$$;

-- Tighten function execution privileges
REVOKE ALL ON FUNCTION
  private.security_backup_archive_events(uuid, uuid[]),
  private.security_backup_archive_cleanups(uuid, uuid[]),
  private.security_backup_archive_backups(uuid, uuid[]),
  private.security_backup_archived_list(uuid)
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION
  public.security_backup_archive_events(uuid, uuid[]),
  public.security_backup_archive_cleanups(uuid, uuid[]),
  public.security_backup_archive_backups(uuid, uuid[]),
  public.security_backup_archived_list(uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.security_backup_archive_events(uuid, uuid[]),
  public.security_backup_archive_cleanups(uuid, uuid[]),
  public.security_backup_archive_backups(uuid, uuid[]),
  public.security_backup_archived_list(uuid)
TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
