-- Unified System Security, Google Drive Backup & Safe Server Cleanup
-- Strictly additive migration: preserves all prior migrations, active operational data, financial records, and RLS boundaries.

CREATE TABLE IF NOT EXISTS private.security_backup_policies (
  office_id uuid PRIMARY KEY REFERENCES public.offices(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  policy jsonb NOT NULL,
  updated_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS security_backup_policies_author_idx
  ON private.security_backup_policies (updated_by);

CREATE TABLE IF NOT EXISTS private.security_backup_commands (
  office_id uuid NOT NULL REFERENCES public.offices(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL,
  key uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (office_id, actor_id, session_id, key)
);

CREATE INDEX IF NOT EXISTS security_backup_commands_created_idx
  ON private.security_backup_commands (office_id, created_at DESC);

CREATE TABLE IF NOT EXISTS private.security_backup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES public.offices(id) ON DELETE RESTRICT,
  trigger text NOT NULL CHECK (trigger IN ('manual', 'pre_cleanup', 'scheduled')),
  status text NOT NULL CHECK (status IN ('verified', 'uploaded', 'failed')),
  drive_file_id text CHECK (drive_file_id IS NULL OR drive_file_id ~ '^[A-Za-z0-9_-]{8,160}$'),
  drive_file_name text NOT NULL CHECK (char_length(drive_file_name) BETWEEN 1 AND 180),
  drive_folder_id text CHECK (drive_folder_id IS NULL OR drive_folder_id ~ '^[A-Za-z0-9_-]{8,160}$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  plaintext_bytes bigint NOT NULL CHECK (plaintext_bytes >= 0),
  stored_bytes bigint NOT NULL CHECK (stored_bytes >= 0),
  encrypted boolean NOT NULL DEFAULT false,
  records_count integer NOT NULL DEFAULT 0 CHECK (records_count >= 0),
  files_count integer NOT NULL DEFAULT 0 CHECK (files_count >= 0),
  tables_included text[] NOT NULL DEFAULT ARRAY[]::text[],
  verified_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_by_name text,
  error_message text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS security_backup_runs_office_idx
  ON private.security_backup_runs (office_id, created_at DESC);

CREATE TABLE IF NOT EXISTS private.security_cleanup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES public.offices(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_by_name text,
  categories text[] NOT NULL,
  removed_items integer NOT NULL DEFAULT 0 CHECK (removed_items >= 0),
  freed_bytes bigint NOT NULL DEFAULT 0 CHECK (freed_bytes >= 0),
  verified_backup_id uuid REFERENCES private.security_backup_runs(id) ON DELETE RESTRICT,
  verified_backup_sha256 text CHECK (verified_backup_sha256 IS NULL OR verified_backup_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('completed', 'partial', 'blocked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS security_cleanup_runs_office_idx
  ON private.security_cleanup_runs (office_id, created_at DESC);

CREATE TABLE IF NOT EXISTS private.security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES public.offices(id) ON DELETE RESTRICT,
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  category text NOT NULL CHECK (category IN ('auth', 'rate_limit', 'payload', 'backup', 'cleanup', 'policy')),
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 260),
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS security_events_office_idx
  ON private.security_events (office_id, occurred_at DESC);

ALTER TABLE private.security_backup_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.security_backup_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.security_backup_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.security_cleanup_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.security_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  private.security_backup_policies,
  private.security_backup_commands,
  private.security_backup_runs,
  private.security_cleanup_runs,
  private.security_events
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
    'drive_folder_id', '',
    'drive_folder_name', 'Escritorio JN - Backups',
    'cleanup_min_age_days', 90,
    'require_verified_backup_before_cleanup', true
  );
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
    'backup_retention_copies','encrypt_backups','drive_folder_id',
    'drive_folder_name','cleanup_min_age_days','require_verified_backup_before_cleanup'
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
  IF jsonb_typeof(p->'drive_folder_id') <> 'string' OR (p->>'drive_folder_id' <> '' AND p->>'drive_folder_id' !~ '^[A-Za-z0-9_-]{8,160}$') THEN RETURN false; END IF;
  IF jsonb_typeof(p->'drive_folder_name') <> 'string' OR char_length(btrim(p->>'drive_folder_name')) NOT BETWEEN 3 AND 80 OR p->>'drive_folder_name' ~ '[[:cntrl:]]' THEN RETURN false; END IF;
  IF jsonb_typeof(p->'cleanup_min_age_days') <> 'number' OR (p->>'cleanup_min_age_days')::integer NOT BETWEEN 30 AND 365 THEN RETURN false; END IF;
  IF jsonb_typeof(p->'require_verified_backup_before_cleanup') <> 'boolean' THEN RETURN false; END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;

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
        'requires_drive_backup', false,
        'protected_summary', 'Nunca remove membros ativos ou convites aceitos.'
      ),
      jsonb_build_object(
        'id', 'old_read_notifications',
        'label', 'Notificações já lidas antigas',
        'description', 'Avisos internos já lidos anteriores ao período de retenção.',
        'count', c_notifs,
        'reclaimable_bytes', c_notifs::bigint * 512,
        'requires_drive_backup', false,
        'protected_summary', 'Preserva todas as notificações não lidas e recentes.'
      ),
      jsonb_build_object(
        'id', 'quarantined_rejected_files',
        'label', 'Anexos rejeitados ou uploads incompletos',
        'description', 'Registros rejeitados ou abandonados sem proteção legal.',
        'count', c_files,
        'reclaimable_bytes', b_files,
        'requires_drive_backup', true,
        'protected_summary', 'Nunca altera anexos disponíveis, em quarentena ou sob retenção legal.'
      ),
      jsonb_build_object(
        'id', 'archived_temp_logs',
        'label', 'Logs temporários e comandos antigos',
        'description', 'Chaves de idempotência expiradas e eventos informativos antigos.',
        'count', c_logs,
        'reclaimable_bytes', c_logs::bigint * 1024,
        'requires_drive_backup', true,
        'protected_summary', 'Mantém intactos a auditoria legal e alertas críticos.'
      ),
      jsonb_build_object(
        'id', 'archived_closed_records',
        'label', 'Registros auxiliares de arquivamento',
        'description', 'Comandos históricos de arquivamento já preservados no backup do Drive.',
        'count', c_archives,
        'reclaimable_bytes', c_archives::bigint * 1024,
        'requires_drive_backup', true,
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

  SELECT revision, policy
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
    'drive_file_id', r.drive_file_id,
    'drive_file_name', r.drive_file_name,
    'drive_folder_id', r.drive_folder_id,
    'sha256', r.sha256,
    'plaintext_bytes', r.plaintext_bytes,
    'stored_bytes', r.stored_bytes,
    'encrypted', r.encrypted,
    'records_count', r.records_count,
    'files_count', r.files_count,
    'tables_included', to_jsonb(r.tables_included),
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
        'drive_file_id', r.drive_file_id,
        'drive_file_name', r.drive_file_name,
        'drive_folder_id', r.drive_folder_id,
        'sha256', r.sha256,
        'plaintext_bytes', r.plaintext_bytes,
        'stored_bytes', r.stored_bytes,
        'encrypted', r.encrypted,
        'records_count', r.records_count,
        'files_count', r.files_count,
        'tables_included', to_jsonb(r.tables_included),
        'verified_at', r.verified_at,
        'created_at', r.created_at,
        'created_by_name', r.created_by_name,
        'error_message', r.error_message
      ) ORDER BY r.created_at DESC)
      FROM (
        SELECT * FROM private.security_backup_runs
         WHERE office_id = p_office_id AND deleted_at IS NULL
         ORDER BY created_at DESC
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

CREATE OR REPLACE FUNCTION private.security_backup_save_policy(
  p_office_id uuid,
  p_expected_revision integer,
  p_policy jsonb,
  p_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_sid uuid;
  v_old jsonb;
  v_payload jsonb;
  v_rev_now integer;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);
  v_sid := (auth.jwt()->>'session_id')::uuid;
  IF v_sid IS NULL OR p_key IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 0 OR NOT private.security_backup_valid_policy(p_policy) THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END IF;

  PERFORM 1 FROM public.offices WHERE id = p_office_id FOR NO KEY UPDATE;
  v_actor := private.privacy_settings_actor(p_office_id);

  v_payload := jsonb_build_object('revision', p_expected_revision, 'policy', p_policy);
  SELECT payload INTO v_old
    FROM private.security_backup_commands
   WHERE office_id = p_office_id AND actor_id = v_actor AND session_id = v_sid AND key = p_key;
  IF FOUND THEN
    IF v_old <> v_payload THEN
      RAISE EXCEPTION 'SECURITY_BACKUP_CONFLICT' USING ERRCODE = 'PT409';
    END IF;
    RETURN private.security_backup_state(p_office_id);
  END IF;

  SELECT revision INTO v_rev_now FROM private.security_backup_policies WHERE office_id = p_office_id;
  IF coalesce(v_rev_now, 0) <> p_expected_revision OR p_expected_revision >= 2147483646 THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_CONFLICT' USING ERRCODE = 'PT409';
  END IF;

  INSERT INTO private.security_backup_policies (office_id, revision, policy, updated_by)
  VALUES (p_office_id, p_expected_revision + 1, p_policy, v_actor)
  ON CONFLICT (office_id) DO UPDATE
    SET revision = EXCLUDED.revision,
        policy = EXCLUDED.policy,
        updated_by = v_actor,
        updated_at = clock_timestamp();

  INSERT INTO private.security_backup_commands (office_id, actor_id, session_id, key, payload)
  VALUES (p_office_id, v_actor, v_sid, p_key, v_payload);

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (p_office_id, 'info', 'policy', 'Política de segurança e backup atualizada.', v_actor);

  PERFORM private.emit_business_event(p_office_id, 'security_backup.policy_updated', 'office', p_office_id, gen_random_uuid(), '{}'::jsonb);
  RETURN private.security_backup_state(p_office_id);
END;
$$;

CREATE OR REPLACE FUNCTION private.security_backup_export_snapshot(p_office_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_office_name text;
  j_customers jsonb;
  j_services jsonb;
  j_requests jsonb;
  j_files jsonb;
  j_charges jsonb;
  j_cash jsonb;
  j_archives jsonb;
  v_records integer;
  v_files integer;
BEGIN
  PERFORM private.privacy_settings_actor(p_office_id);

  SELECT name INTO v_office_name FROM public.offices WHERE id = p_office_id;

  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_customers
    FROM (SELECT * FROM public.customers WHERE office_id = p_office_id ORDER BY created_at DESC LIMIT 5000) t;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_services
    FROM (SELECT * FROM public.services WHERE office_id = p_office_id ORDER BY created_at DESC LIMIT 1000) t;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_requests
    FROM (SELECT * FROM public.requests WHERE office_id = p_office_id ORDER BY created_at DESC LIMIT 5000) t;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_files
    FROM (SELECT * FROM public.files WHERE office_id = p_office_id AND status <> 'removido' ORDER BY created_at DESC LIMIT 5000) t;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_charges
    FROM (SELECT * FROM private.charges WHERE office_id = p_office_id ORDER BY created_at DESC LIMIT 5000) t;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_cash
    FROM (SELECT * FROM private.cash_sessions WHERE office_id = p_office_id ORDER BY opened_at DESC LIMIT 2000) t;
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO j_archives
    FROM (SELECT * FROM private.request_archives WHERE office_id = p_office_id ORDER BY archived_at DESC LIMIT 3000) t;

  v_records :=
    jsonb_array_length(j_customers) +
    jsonb_array_length(j_services) +
    jsonb_array_length(j_requests) +
    jsonb_array_length(j_charges) +
    jsonb_array_length(j_cash) +
    jsonb_array_length(j_archives);
  v_files := jsonb_array_length(j_files);

  RETURN jsonb_build_object(
    'version', 1,
    'office_id', p_office_id,
    'office_name', coalesce(v_office_name, 'Escritorio JN'),
    'exported_at', clock_timestamp(),
    'tables', jsonb_build_object(
      'customers', j_customers,
      'services', j_services,
      'requests', j_requests,
      'files_manifest', j_files,
      'charges', j_charges,
      'cash_sessions', j_cash,
      'request_archives', j_archives
    ),
    'summary', jsonb_build_object(
      'records_count', v_records,
      'files_count', v_files,
      'tables_included', jsonb_build_array('customers','services','requests','files_manifest','charges','cash_sessions','request_archives')
    )
  );
END;
$$;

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

  PERFORM private.emit_business_event(p_office_id, 'security_backup.run_recorded', 'office', p_office_id, gen_random_uuid(), jsonb_build_object('run_id', v_run_id, 'status', p_status));
  RETURN jsonb_build_object('run_id', v_run_id, 'state', private.security_backup_state(p_office_id));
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
         error_message = CASE WHEN p_ok THEN NULL ELSE 'Falha na conferência SHA-256 no Google Drive.' END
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
      THEN 'Integridade SHA-256 do backup no Google Drive reconfirmada com sucesso.'
      ELSE 'Divergência de integridade detectada ao verificar arquivo no Google Drive.'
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

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (p_office_id, 'warning', 'backup', 'Cópia de backup removida do Google Drive após confirmação explícita (' || left(coalesce(v_name, ''), 80) || ').', v_actor);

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

-- Public SECURITY INVOKER RPC wrappers (canonical pattern)
CREATE OR REPLACE FUNCTION public.security_backup_state(p_office_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_state(p_office_id);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_save_policy(
  p_office_id uuid, p_expected_revision integer, p_policy jsonb, p_key uuid
)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_save_policy(p_office_id, p_expected_revision, p_policy, p_key);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_export_snapshot(p_office_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_export_snapshot(p_office_id);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_record_run(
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
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_record_run(
    p_office_id, p_trigger, p_status, p_drive_file_id, p_drive_file_name, p_drive_folder_id,
    p_sha256, p_plaintext_bytes, p_stored_bytes, p_encrypted, p_records_count, p_files_count,
    p_tables_included, p_verified_at, p_error_message
  );
$$;

CREATE OR REPLACE FUNCTION public.security_backup_mark_verified(p_office_id uuid, p_run_id uuid, p_ok boolean)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_mark_verified(p_office_id, p_run_id, p_ok);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_delete_record(p_office_id uuid, p_run_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_delete_record(p_office_id, p_run_id);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_cleanup_preview(p_office_id uuid, p_min_age_days integer DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_cleanup_preview(p_office_id, p_min_age_days);
$$;

CREATE OR REPLACE FUNCTION public.security_backup_cleanup_execute(
  p_office_id uuid, p_categories text[], p_min_age_days integer, p_verified_backup_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_cleanup_execute(p_office_id, p_categories, p_min_age_days, p_verified_backup_id);
$$;

REVOKE ALL ON FUNCTION
  private.security_backup_default_policy(),
  private.security_backup_valid_policy(jsonb),
  private.security_backup_cleanup_preview(uuid, integer),
  private.security_backup_state(uuid),
  private.security_backup_save_policy(uuid, integer, jsonb, uuid),
  private.security_backup_export_snapshot(uuid),
  private.security_backup_record_run(uuid, text, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[], timestamptz, text),
  private.security_backup_mark_verified(uuid, uuid, boolean),
  private.security_backup_delete_record(uuid, uuid),
  private.security_backup_cleanup_execute(uuid, text[], integer, uuid),
  public.security_backup_cleanup_preview(uuid, integer),
  public.security_backup_state(uuid),
  public.security_backup_save_policy(uuid, integer, jsonb, uuid),
  public.security_backup_export_snapshot(uuid),
  public.security_backup_record_run(uuid, text, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[], timestamptz, text),
  public.security_backup_mark_verified(uuid, uuid, boolean),
  public.security_backup_delete_record(uuid, uuid),
  public.security_backup_cleanup_execute(uuid, text[], integer, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  private.security_backup_cleanup_preview(uuid, integer),
  private.security_backup_state(uuid),
  private.security_backup_save_policy(uuid, integer, jsonb, uuid),
  private.security_backup_export_snapshot(uuid),
  private.security_backup_record_run(uuid, text, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[], timestamptz, text),
  private.security_backup_mark_verified(uuid, uuid, boolean),
  private.security_backup_delete_record(uuid, uuid),
  private.security_backup_cleanup_execute(uuid, text[], integer, uuid),
  public.security_backup_cleanup_preview(uuid, integer),
  public.security_backup_state(uuid),
  public.security_backup_save_policy(uuid, integer, jsonb, uuid),
  public.security_backup_export_snapshot(uuid),
  public.security_backup_record_run(uuid, text, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[], timestamptz, text),
  public.security_backup_mark_verified(uuid, uuid, boolean),
  public.security_backup_delete_record(uuid, uuid),
  public.security_backup_cleanup_execute(uuid, text[], integer, uuid)
TO authenticated;

NOTIFY pgrst, 'reload schema';
