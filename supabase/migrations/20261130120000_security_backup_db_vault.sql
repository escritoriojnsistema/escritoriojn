-- Native Database Backup Vault, Super Admin Password-Protected Folder Export & Safe Server Cleanup
-- Strictly additive migration on top of 20261129120000_security_backup_drive.sql.
-- Preserves all operational data, active customers, requests, financial records, users, and RLS boundaries.

ALTER TABLE private.security_backup_runs
  ADD COLUMN IF NOT EXISTS storage_target text NOT NULL DEFAULT 'database',
  ADD COLUMN IF NOT EXISTS exported_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_exported_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'security_backup_runs_storage_target_check'
       AND conrelid = 'private.security_backup_runs'::regclass
  ) THEN
    ALTER TABLE private.security_backup_runs
      ADD CONSTRAINT security_backup_runs_storage_target_check
      CHECK (storage_target IN ('database', 'legacy_drive'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'security_backup_runs_exported_count_check'
       AND conrelid = 'private.security_backup_runs'::regclass
  ) THEN
    ALTER TABLE private.security_backup_runs
      ADD CONSTRAINT security_backup_runs_exported_count_check
      CHECK (exported_count >= 0);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS private.security_backup_vault (
  run_id uuid PRIMARY KEY REFERENCES private.security_backup_runs(id) ON DELETE CASCADE,
  office_id uuid NOT NULL REFERENCES public.offices(id) ON DELETE RESTRICT,
  format text NOT NULL CHECK (format IN ('jn-db-backup-enc-v1', 'jn-db-backup-gzip-v1')),
  archive_base64 text NOT NULL CHECK (char_length(archive_base64) > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS security_backup_vault_office_idx
  ON private.security_backup_vault (office_id, created_at DESC);

ALTER TABLE private.security_backup_vault ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON private.security_backup_vault
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.security_backup_default_policy()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'session_idle_minutes', 60,
    'max_failed_logins', 5,
    'lockout_minutes', 15,
    'require_reauth_sensitive', true,
    'enforce_ip_rate_limit', true,
    'block_suspicious_uploads', true,
    'audit_retention_days', 365,
    'auto_backup_enabled', true,
    'backup_frequency', 'daily',
    'backup_retention_copies', 14,
    'encrypt_backups', true,
    'export_folder_name', 'Escritorio JN - Backups',
    'require_admin_password_export', true,
    'cleanup_min_age_days', 90,
    'require_verified_backup_before_cleanup', true
  );
$$;

CREATE OR REPLACE FUNCTION private.security_backup_normalize_policy(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_def jsonb := private.security_backup_default_policy();
  v_folder text;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' THEN
    RETURN v_def;
  END IF;

  v_folder := coalesce(
    NULLIF(btrim(p->>'export_folder_name'), ''),
    NULLIF(btrim(p->>'drive_folder_name'), ''),
    v_def->>'export_folder_name'
  );
  IF char_length(v_folder) < 3 OR char_length(v_folder) > 80 OR v_folder ~ '[[:cntrl:]]' THEN
    v_folder := v_def->>'export_folder_name';
  END IF;

  RETURN jsonb_build_object(
    'session_idle_minutes', coalesce((p->>'session_idle_minutes')::integer, (v_def->>'session_idle_minutes')::integer),
    'max_failed_logins', coalesce((p->>'max_failed_logins')::integer, (v_def->>'max_failed_logins')::integer),
    'lockout_minutes', coalesce((p->>'lockout_minutes')::integer, (v_def->>'lockout_minutes')::integer),
    'require_reauth_sensitive', coalesce((p->>'require_reauth_sensitive')::boolean, true),
    'enforce_ip_rate_limit', coalesce((p->>'enforce_ip_rate_limit')::boolean, true),
    'block_suspicious_uploads', coalesce((p->>'block_suspicious_uploads')::boolean, true),
    'audit_retention_days', coalesce((p->>'audit_retention_days')::integer, (v_def->>'audit_retention_days')::integer),
    'auto_backup_enabled', coalesce((p->>'auto_backup_enabled')::boolean, true),
    'backup_frequency', coalesce(NULLIF(p->>'backup_frequency', ''), 'daily'),
    'backup_retention_copies', coalesce((p->>'backup_retention_copies')::integer, (v_def->>'backup_retention_copies')::integer),
    'encrypt_backups', coalesce((p->>'encrypt_backups')::boolean, true),
    'export_folder_name', v_folder,
    'require_admin_password_export', coalesce((p->>'require_admin_password_export')::boolean, true),
    'cleanup_min_age_days', coalesce((p->>'cleanup_min_age_days')::integer, (v_def->>'cleanup_min_age_days')::integer),
    'require_verified_backup_before_cleanup', coalesce((p->>'require_verified_backup_before_cleanup')::boolean, true)
  );
EXCEPTION WHEN OTHERS THEN
  RETURN v_def;
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_valid_policy(p jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p)) <> 15 THEN RETURN false; END IF;
  IF p - ARRAY[
    'session_idle_minutes','max_failed_logins','lockout_minutes',
    'require_reauth_sensitive','enforce_ip_rate_limit','block_suspicious_uploads',
    'audit_retention_days','auto_backup_enabled','backup_frequency',
    'backup_retention_copies','encrypt_backups','export_folder_name',
    'require_admin_password_export','cleanup_min_age_days','require_verified_backup_before_cleanup'
  ] <> '{}'::jsonb THEN
    RETURN false;
  END IF;

  IF jsonb_typeof(p->'session_idle_minutes') <> 'number' OR (p->>'session_idle_minutes')::integer NOT BETWEEN 15 AND 480 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'max_failed_logins') <> 'number' OR (p->>'max_failed_logins')::integer NOT BETWEEN 3 AND 15 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'lockout_minutes') <> 'number' OR (p->>'lockout_minutes')::integer NOT BETWEEN 5 AND 120 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'require_reauth_sensitive') <> 'boolean' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'enforce_ip_rate_limit') <> 'boolean' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'block_suspicious_uploads') <> 'boolean' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'audit_retention_days') <> 'number' OR (p->>'audit_retention_days')::integer NOT BETWEEN 90 AND 1825 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'auto_backup_enabled') <> 'boolean' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'backup_frequency') <> 'string' OR p->>'backup_frequency' NOT IN ('daily','weekly','manual') THEN RETURN false; END IF;
  IF jsonb_typeof(p->'backup_retention_copies') <> 'number' OR (p->>'backup_retention_copies')::integer NOT BETWEEN 3 AND 60 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'encrypt_backups') <> 'boolean' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'export_folder_name') <> 'string' OR char_length(btrim(p->>'export_folder_name')) NOT BETWEEN 3 AND 80 OR p->>'export_folder_name' ~ '[[:cntrl:]]' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'require_admin_password_export') <> 'boolean' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'cleanup_min_age_days') <> 'number' OR (p->>'cleanup_min_age_days')::integer NOT BETWEEN 30 AND 365 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'require_verified_backup_before_cleanup') <> 'boolean' THEN RETURN false; END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;

-- Upgrade any existing saved policy rows seamlessly to the new normalized schema
UPDATE private.security_backup_policies
   SET policy = private.security_backup_normalize_policy(policy),
       updated_at = clock_timestamp()
 WHERE NOT private.security_backup_valid_policy(policy);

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
  c_notifs integer := 0;
  c_files integer := 0;
  b_files bigint := 0;
  c_logs integer := 0;
  c_archives integer := 0;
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

  SELECT count(*)::integer INTO c_invites
    FROM private.team_invitations
   WHERE office_id = p_office_id
     AND (
       (status = 'pending' AND expires_at < v_cutoff)
       OR (status IN ('revoked', 'blocked') AND created_at < v_cutoff)
     );

  SELECT count(*)::integer INTO c_notifs
    FROM private.internal_notifications
   WHERE office_id = p_office_id
     AND read_at IS NOT NULL
     AND read_at < v_cutoff;

  SELECT count(*)::integer, coalesce(sum(size_bytes), 0)::bigint
    INTO c_files, b_files
    FROM public.files
   WHERE office_id = p_office_id
     AND status IN ('rejeitado', 'aguardando_upload')
     AND protected = false
     AND legal_hold = false
     AND (retain_until IS NULL OR retain_until < clock_timestamp())
     AND updated_at < v_cutoff;

  SELECT (
    (SELECT count(*) FROM private.security_backup_commands WHERE office_id = p_office_id AND created_at < v_cutoff) +
    (SELECT count(*) FROM private.security_events WHERE office_id = p_office_id AND severity = 'info' AND occurred_at < v_cutoff)
  )::integer INTO c_logs;

  SELECT count(*)::integer INTO c_archives
    FROM private.request_archive_commands
   WHERE office_id = p_office_id
     AND created_at < v_cutoff;

  v_total_items := c_invites + c_notifs + c_files + c_logs + c_archives;
  v_total_bytes := (c_invites::bigint * 1024) + (c_notifs::bigint * 512) + b_files + (c_logs::bigint * 1024) + (c_archives::bigint * 1024);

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
      'Usuários ativos, permissões e trilha de auditoria'
    ),
    'categories', jsonb_build_array(
      jsonb_build_object(
        'id', 'expired_invitations',
        'label', 'Convites expirados ou revogados',
        'description', 'Convites antigos já expirados ou cancelados fora do prazo.',
        'count', c_invites,
        'reclaimable_bytes', c_invites::bigint * 1024,
        'requires_backup', false,
        'protected_summary', 'Nunca remove membros ativos ou convites aceitos.'
      ),
      jsonb_build_object(
        'id', 'old_read_notifications',
        'label', 'Notificações já lidas antigas',
        'description', 'Avisos internos já lidos anteriores ao período de retenção.',
        'count', c_notifs,
        'reclaimable_bytes', c_notifs::bigint * 512,
        'requires_backup', false,
        'protected_summary', 'Preserva todas as notificações não lidas e recentes.'
      ),
      jsonb_build_object(
        'id', 'quarantined_rejected_files',
        'label', 'Anexos rejeitados ou uploads incompletos',
        'description', 'Registros rejeitados ou abandonados sem proteção legal.',
        'count', c_files,
        'reclaimable_bytes', b_files,
        'requires_backup', true,
        'protected_summary', 'Nunca altera anexos disponíveis, em quarentena ou sob retenção legal.'
      ),
      jsonb_build_object(
        'id', 'archived_temp_logs',
        'label', 'Logs temporários e comandos antigos',
        'description', 'Chaves de idempotência expiradas e eventos informativos antigos.',
        'count', c_logs,
        'reclaimable_bytes', c_logs::bigint * 1024,
        'requires_backup', true,
        'protected_summary', 'Mantém intactos a auditoria legal e alertas críticos.'
      ),
      jsonb_build_object(
        'id', 'archived_closed_records',
        'label', 'Registros auxiliares de arquivamento',
        'description', 'Comandos históricos de arquivamento já preservados no cofre do banco.',
        'count', c_archives,
        'reclaimable_bytes', c_archives::bigint * 1024,
        'requires_backup', true,
        'protected_summary', 'Solicitações, clientes e dados financeiros jamais são excluídos.'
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
    'error_message', r.error_message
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
        'summary', e.summary
      ) ORDER BY e.occurred_at DESC)
      FROM (
        SELECT * FROM private.security_events
         WHERE office_id = p_office_id
         ORDER BY occurred_at DESC
         LIMIT 25
      ) e
    ), '[]'::jsonb),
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
        'error_message', r.error_message
      ) ORDER BY r.created_at DESC)
      FROM (
        SELECT r.*, EXISTS (SELECT 1 FROM private.security_backup_vault v WHERE v.run_id = r.id) AS has_vault_payload
          FROM private.security_backup_runs r
         WHERE r.office_id = p_office_id AND r.deleted_at IS NULL
         ORDER BY r.created_at DESC
         LIMIT 30
      ) r
    ), '[]'::jsonb),
    'backups_total', (SELECT count(*)::integer FROM private.security_backup_runs WHERE office_id = p_office_id AND deleted_at IS NULL),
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
        'status', c.status
      ) ORDER BY c.created_at DESC)
      FROM (
        SELECT * FROM private.security_cleanup_runs
         WHERE office_id = p_office_id
         ORDER BY created_at DESC
         LIMIT 25
      ) c
    ), '[]'::jsonb),
    'cleanups_total', (SELECT count(*)::integer FROM private.security_cleanup_runs WHERE office_id = p_office_id),
    'last_verified_backup', v_last_verified
  );
END;
$$;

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
    jsonb_build_object('run_id', v_run_id, 'sha256', p_sha256, 'encrypted', p_encrypted)
  );

  RETURN jsonb_build_object('run_id', v_run_id, 'state', private.security_backup_state(p_office_id));
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_get_vault_archive(p_office_id uuid, p_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
BEGIN
  PERFORM private.privacy_settings_actor(p_office_id);

  SELECT r.id, r.drive_file_name AS file_name, r.sha256, r.encrypted, r.created_at,
         v.format, v.archive_base64
    INTO v_row
    FROM private.security_backup_runs r
    JOIN private.security_backup_vault v ON v.run_id = r.id
   WHERE r.office_id = p_office_id
     AND r.id = p_run_id
     AND r.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  RETURN jsonb_build_object(
    'run_id', v_row.id,
    'file_name', v_row.file_name,
    'sha256', v_row.sha256,
    'encrypted', v_row.encrypted,
    'format', v_row.format,
    'archive_base64', v_row.archive_base64,
    'created_at', v_row.created_at
  );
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
    jsonb_build_object('run_id', p_run_id)
  );

  RETURN private.security_backup_state(p_office_id);
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_log_event(
  p_office_id uuid,
  p_severity text,
  p_category text,
  p_summary text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  IF p_severity NOT IN ('info', 'warning', 'critical')
     OR p_category NOT IN ('auth', 'rate_limit', 'payload', 'backup', 'cleanup', 'policy')
     OR p_summary IS NULL OR char_length(btrim(p_summary)) NOT BETWEEN 1 AND 260 THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (p_office_id, p_severity, p_category, btrim(p_summary), v_actor);
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_mark_verified(p_office_id uuid, p_run_id uuid, p_ok boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  UPDATE private.security_backup_runs
     SET status = CASE WHEN p_ok THEN 'verified' ELSE 'failed' END,
         verified_at = CASE WHEN p_ok THEN clock_timestamp() ELSE verified_at END,
         error_message = CASE WHEN p_ok THEN NULL ELSE 'Falha na conferência SHA-256 do backup no banco de dados.' END
   WHERE office_id = p_office_id
     AND id = p_run_id
     AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    CASE WHEN p_ok THEN 'info' ELSE 'critical' END,
    'backup',
    CASE WHEN p_ok
      THEN 'Integridade SHA-256 e criptografia do backup no banco reconfirmadas com sucesso.'
      ELSE 'Divergência de integridade detectada ao verificar cópia no cofre do banco.'
    END,
    v_actor
  );

  RETURN private.security_backup_state(p_office_id);
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_delete_record(p_office_id uuid, p_run_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_name text;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  UPDATE private.security_backup_runs
     SET deleted_at = clock_timestamp()
   WHERE office_id = p_office_id
     AND id = p_run_id
     AND deleted_at IS NULL
   RETURNING drive_file_name INTO v_name;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  DELETE FROM private.security_backup_vault
   WHERE office_id = p_office_id
     AND run_id = p_run_id;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    'warning',
    'backup',
    'Cópia de backup removida do cofre do banco de dados após confirmação explícita (' || left(coalesce(v_name, ''), 80) || ').',
    v_actor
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

-- New public SECURITY INVOKER RPC wrappers
CREATE OR REPLACE FUNCTION public.security_backup_store_db_backup(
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
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_store_db_backup(
    p_office_id, p_trigger, p_file_name, p_format, p_archive_base64, p_sha256,
    p_plaintext_bytes, p_stored_bytes, p_encrypted, p_records_count, p_files_count, p_tables_included
  );
$$;

CREATE OR REPLACE FUNCTION public.security_backup_get_vault_archive(p_office_id uuid, p_run_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_get_vault_archive(p_office_id, p_run_id);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_record_export(
  p_office_id uuid, p_run_id uuid, p_folder_label text DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_record_export(p_office_id, p_run_id, p_folder_label);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_log_event(
  p_office_id uuid, p_severity text, p_category text, p_summary text
)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_log_event(p_office_id, p_severity, p_category, p_summary);
$$;

REVOKE ALL ON FUNCTION
  private.security_backup_normalize_policy(jsonb),
  private.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  private.security_backup_get_vault_archive(uuid, uuid),
  private.security_backup_record_export(uuid, uuid, text),
  private.security_backup_log_event(uuid, text, text, text),
  public.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  public.security_backup_get_vault_archive(uuid, uuid),
  public.security_backup_record_export(uuid, uuid, text),
  public.security_backup_log_event(uuid, text, text, text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  private.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  private.security_backup_get_vault_archive(uuid, uuid),
  private.security_backup_record_export(uuid, uuid, text),
  private.security_backup_log_event(uuid, text, text, text),
  public.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  public.security_backup_get_vault_archive(uuid, uuid),
  public.security_backup_record_export(uuid, uuid, text),
  public.security_backup_log_event(uuid, text, text, text)
TO authenticated;

NOTIFY pgrst, 'reload schema';
