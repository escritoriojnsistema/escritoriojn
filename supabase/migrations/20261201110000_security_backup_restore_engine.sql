-- Motor de backup completo e restauração do arquivo .jnbak
-- Estado final das funções aplicadas hoje no projeto (versões 20261201105950 a 20261201110552),
-- consolidado neste arquivo para que o repositório reproduza o banco a partir das migrations.
-- Estritamente aditivo: não altera dados, permissões de usuários nem tabelas operacionais.

CREATE TABLE IF NOT EXISTS private.security_restore_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL,
  created_by uuid,
  created_by_name text,
  source_sha256 text NOT NULL,
  source_exported_at timestamptz,
  pre_restore_backup_id uuid,
  tables_restored integer NOT NULL DEFAULT 0,
  rows_deleted integer NOT NULL DEFAULT 0,
  rows_inserted integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'completed',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS security_restore_runs_office_idx
  ON private.security_restore_runs (office_id, created_at DESC);

ALTER TABLE private.security_restore_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.security_restore_runs FROM PUBLIC, anon, authenticated, service_role;

-- Escopo completo do escritório: todas as tabelas com office_id + filhas vinculadas,
-- ordenadas pelas dependências de chave estrangeira para permitir restauração consistente.
CREATE OR REPLACE FUNCTION private.security_backup_scope()
RETURNS TABLE(ord integer, schema_name text, table_name text, scope_sql text, restorable boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_excluded text[] := ARRAY[
    'private.security_backup_runs',
    'private.security_backup_vault',
    'private.security_backup_commands',
    'private.security_backup_policies',
    'private.security_cleanup_runs',
    'private.security_restore_runs',
    'private.security_events',
    'private.file_process_leases'
  ];
  v_scope jsonb := '{}'::jsonb;
  v_names text[];
  v_ordered text[] := ARRAY[]::text[];
  v_pending text[];
  v_next text[];
  v_name text;
  v_deps_map jsonb;
  v_idx integer := 0;
  v_progress boolean;
  v_rec record;
BEGIN
  FOR v_rec IN
    SELECT n.nspname || '.' || c.relname AS full_name
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
       AND a.attname = 'office_id' AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname IN ('public', 'private')
       AND (n.nspname || '.' || c.relname) <> ALL (v_excluded)
  LOOP
    v_scope := v_scope || jsonb_build_object(v_rec.full_name, 'office_id = $1');
  END LOOP;

  FOR v_rec IN
    SELECT * FROM (VALUES
      ('private.portal_grant_events32', 'private.portal_grants32',
        'grant_id IN (SELECT id FROM private.portal_grants32 WHERE office_id = $1)'),
      ('private.team_member_identities', 'public.memberships',
        'membership_id IN (SELECT id FROM public.memberships WHERE office_id = $1)'),
      ('private.team_member_permissions', 'public.memberships',
        'membership_id IN (SELECT id FROM public.memberships WHERE office_id = $1)'),
      ('private.release_authority25', 'public.memberships',
        'membership_id IN (SELECT id FROM public.memberships WHERE office_id = $1)'),
      ('private.team_invite_credentials', 'private.team_invitations',
        'invitation_id IN (SELECT id FROM private.team_invitations WHERE office_id = $1)'),
      ('private.audit_report_events', 'private.audit_reports',
        'report_id IN (SELECT id FROM private.audit_reports WHERE office_id = $1)'),
      ('private.audit_report_seals', 'private.audit_reports',
        'report_id IN (SELECT id FROM private.audit_reports WHERE office_id = $1)'),
      ('private.retention_redaction_context', 'private.retention_purges',
        'purge_id IN (SELECT id FROM private.retention_purges WHERE office_id = $1)'),
      ('private.delivery_events26', 'private.deliveries',
        'delivery_id IN (SELECT id FROM private.deliveries WHERE office_id = $1)')
    ) AS x(child, parent, predicate)
  LOOP
    IF v_scope ? v_rec.parent
       AND to_regclass(v_rec.child) IS NOT NULL
       AND NOT (v_scope ? v_rec.child) THEN
      v_scope := v_scope || jsonb_build_object(v_rec.child, v_rec.predicate);
    END IF;
  END LOOP;

  SELECT coalesce(array_agg(k ORDER BY k), ARRAY[]::text[])
    INTO v_names
    FROM jsonb_object_keys(v_scope) AS k;

  SELECT coalesce(jsonb_object_agg(x.child, x.parents), '{}'::jsonb)
    INTO v_deps_map
    FROM (
      SELECT cn.nspname || '.' || cc.relname AS child,
             to_jsonb(array_agg(DISTINCT pn.nspname || '.' || pc.relname)) AS parents
        FROM pg_catalog.pg_constraint k
        JOIN pg_catalog.pg_class cc ON cc.oid = k.conrelid
        JOIN pg_catalog.pg_namespace cn ON cn.oid = cc.relnamespace
        JOIN pg_catalog.pg_class pc ON pc.oid = k.confrelid
        JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
       WHERE k.contype = 'f'
         AND k.confrelid <> k.conrelid
         AND (cn.nspname || '.' || cc.relname) = ANY (v_names)
         AND (pn.nspname || '.' || pc.relname) = ANY (v_names)
       GROUP BY 1
    ) x;

  v_pending := v_names;
  WHILE coalesce(array_length(v_pending, 1), 0) > 0 LOOP
    v_progress := false;
    v_next := ARRAY[]::text[];
    FOREACH v_name IN ARRAY v_pending LOOP
      IF NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements_text(coalesce(v_deps_map -> v_name, '[]'::jsonb)) d
         WHERE d <> ALL (v_ordered)
      ) THEN
        v_ordered := v_ordered || v_name;
        v_progress := true;
      ELSE
        v_next := v_next || v_name;
      END IF;
    END LOOP;
    IF NOT v_progress THEN
      v_ordered := v_ordered || v_next;
      v_next := ARRAY[]::text[];
    END IF;
    v_pending := v_next;
  END LOOP;

  FOREACH v_name IN ARRAY v_ordered LOOP
    v_idx := v_idx + 1;
    ord := v_idx;
    schema_name := split_part(v_name, '.', 1);
    table_name := split_part(v_name, '.', 2);
    scope_sql := v_scope ->> v_name;
    restorable := (v_name <> 'public.audit_events');
    RETURN NEXT;
  END LOOP;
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
  v_sql text := '';
  v_chunk text;
  v_tables jsonb := '{}'::jsonb;
  v_columns jsonb;
  v_records integer;
  v_files integer;
  v_names text[];
  v_uncovered text[];
  v_total integer;
  r record;
  v_pos integer := 0;
  v_parts text[] := ARRAY[]::text[];
BEGIN
  PERFORM private.privacy_settings_actor(p_office_id);

  SELECT name INTO v_office_name FROM public.offices WHERE id = p_office_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_NOT_FOUND' USING ERRCODE = 'PT404';
  END IF;

  v_chunk := '';
  FOR r IN SELECT * FROM private.security_backup_scope() ORDER BY ord LOOP
    v_pos := v_pos + 1;
    v_chunk := v_chunk
      || CASE WHEN v_chunk = '' THEN '' ELSE ', ' END
      || format(
        '%L, (SELECT coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) FROM %I.%I t WHERE %s)',
        r.schema_name || '.' || r.table_name, r.schema_name, r.table_name, r.scope_sql
      );
    IF v_pos % 40 = 0 THEN
      v_parts := v_parts || ('jsonb_build_object(' || v_chunk || ')');
      v_chunk := '';
    END IF;
  END LOOP;
  IF v_chunk <> '' THEN
    v_parts := v_parts || ('jsonb_build_object(' || v_chunk || ')');
  END IF;

  IF coalesce(array_length(v_parts, 1), 0) > 0 THEN
    v_sql := 'SELECT ' || array_to_string(v_parts, ' || ');
    EXECUTE v_sql INTO v_tables USING p_office_id;
  END IF;

  SELECT coalesce(sum(jsonb_array_length(e.value)), 0)::integer,
         coalesce(array_agg(e.key ORDER BY e.key) FILTER (WHERE jsonb_array_length(e.value) > 0), ARRAY[]::text[])
    INTO v_records, v_names
    FROM jsonb_each(v_tables) e;

  v_files := coalesce(jsonb_array_length(v_tables -> 'public.files'), 0);
  v_total := (SELECT count(*)::integer FROM jsonb_object_keys(v_tables));

  SELECT coalesce(jsonb_object_agg(x.full_name, x.cols), '{}'::jsonb)
    INTO v_columns
    FROM (
      SELECT n.nspname || '.' || c.relname AS full_name,
             to_jsonb(array_agg(a.attname::text ORDER BY a.attnum)) AS cols
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
         AND a.attnum > 0 AND NOT a.attisdropped
       WHERE (n.nspname || '.' || c.relname) IN (SELECT jsonb_object_keys(v_tables))
       GROUP BY n.nspname, c.relname
    ) x;

  SELECT coalesce(array_agg(DISTINCT cn.nspname || '.' || cc.relname ORDER BY cn.nspname || '.' || cc.relname), ARRAY[]::text[])
    INTO v_uncovered
    FROM pg_catalog.pg_constraint k
    JOIN pg_catalog.pg_class cc ON cc.oid = k.conrelid
    JOIN pg_catalog.pg_namespace cn ON cn.oid = cc.relnamespace
    JOIN pg_catalog.pg_class pc ON pc.oid = k.confrelid
    JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
   WHERE k.contype = 'f'
     AND cn.nspname IN ('public', 'private')
     AND (pn.nspname || '.' || pc.relname) IN (SELECT jsonb_object_keys(v_tables))
     AND (cn.nspname || '.' || cc.relname) NOT IN (SELECT jsonb_object_keys(v_tables))
     AND (cn.nspname || '.' || cc.relname) NOT LIKE 'private.security_%'
     AND (cn.nspname || '.' || cc.relname) <> 'private.file_process_leases';

  RETURN jsonb_build_object(
    'version', 2,
    'office_id', p_office_id,
    'office_name', coalesce(v_office_name, 'Escritorio JN'),
    'exported_at', clock_timestamp(),
    'tables', v_tables,
    'summary', jsonb_build_object(
      'records_count', v_records,
      'files_count', v_files,
      'tables_count', v_total,
      'tables_included', to_jsonb(v_names),
      'uncovered_tables', to_jsonb(v_uncovered),
      'columns', v_columns,
      'restorable', true,
      'storage_objects_included', false
    )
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

  IF p_trigger NOT IN ('manual', 'pre_cleanup', 'scheduled', 'pre_restore')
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

  INSERT INTO private.security_backup_vault (run_id, office_id, format, archive_base64, sha256)
  VALUES (v_run_id, p_office_id, p_format, p_archive_base64, p_sha256);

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

CREATE OR REPLACE FUNCTION private.security_backup_restore_snapshot(
  p_office_id uuid,
  p_snapshot jsonb,
  p_source_sha256 text,
  p_pre_restore_backup_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid;
  v_actor_name text;
  v_tables jsonb;
  v_rows jsonb;
  v_exported_at timestamptz;
  v_scope jsonb;
  v_t record;
  v_cols text;
  v_n integer;
  v_expected integer;
  v_deleted integer := 0;
  v_inserted integer := 0;
  v_restored integer := 0;
  v_skipped text[] := ARRAY[]::text[];
  v_ignored text[] := ARRAY[]::text[];
  v_run_id uuid;
BEGIN
  v_actor := private.privacy_settings_actor(p_office_id);

  IF p_snapshot IS NULL
     OR jsonb_typeof(p_snapshot) <> 'object'
     OR p_snapshot ->> 'version' IS DISTINCT FROM '2'
     OR p_snapshot ->> 'office_id' IS DISTINCT FROM p_office_id::text
     OR jsonb_typeof(p_snapshot -> 'tables') IS DISTINCT FROM 'object'
     OR p_source_sha256 IS NULL OR p_source_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END IF;
  v_tables := p_snapshot -> 'tables';
  BEGIN
    v_exported_at := (p_snapshot ->> 'exported_at')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
  END;

  IF p_pre_restore_backup_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM private.security_backup_runs r
      JOIN private.security_backup_vault v ON v.run_id = r.id
     WHERE r.id = p_pre_restore_backup_id
       AND r.office_id = p_office_id
       AND r.trigger = 'pre_restore'
       AND r.status = 'verified'
       AND r.deleted_at IS NULL
       AND r.created_at >= clock_timestamp() - interval '30 minutes'
  ) THEN
    RAISE EXCEPTION 'PRE_RESTORE_BACKUP_REQUIRED' USING ERRCODE = 'PT409';
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('security_backup_restore:' || p_office_id::text, 0)) THEN
    RAISE EXCEPTION 'RESTORE_IN_PROGRESS' USING ERRCODE = 'PT409';
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.ord), '[]'::jsonb)
    INTO v_scope
    FROM private.security_backup_scope() s;

  SELECT coalesce(array_agg(k ORDER BY k), ARRAY[]::text[])
    INTO v_ignored
    FROM jsonb_object_keys(v_tables) k
   WHERE NOT EXISTS (
     SELECT 1 FROM jsonb_to_recordset(v_scope) AS x(schema_name text, table_name text)
      WHERE x.schema_name || '.' || x.table_name = k);

  SELECT coalesce(array_agg(x.schema_name || '.' || x.table_name ORDER BY x.ord), ARRAY[]::text[])
    INTO v_skipped
    FROM jsonb_to_recordset(v_scope)
      AS x(ord integer, schema_name text, table_name text, restorable boolean)
   WHERE x.restorable AND NOT (v_tables ? (x.schema_name || '.' || x.table_name));

  FOR v_t IN
    SELECT x.schema_name, x.table_name
      FROM jsonb_to_recordset(v_scope)
        AS x(schema_name text, table_name text, restorable boolean)
     WHERE x.restorable
       AND v_tables ? (x.schema_name || '.' || x.table_name)
       AND EXISTS (
         SELECT 1 FROM pg_catalog.pg_trigger g
          WHERE g.tgrelid = format('%I.%I', x.schema_name, x.table_name)::regclass
            AND NOT g.tgisinternal)
  LOOP
    EXECUTE format('ALTER TABLE %I.%I DISABLE TRIGGER USER', v_t.schema_name, v_t.table_name);
  END LOOP;

  FOR v_t IN
    SELECT x.*
      FROM jsonb_to_recordset(v_scope)
        AS x(ord integer, schema_name text, table_name text, scope_sql text, restorable boolean)
     WHERE x.restorable AND v_tables ? (x.schema_name || '.' || x.table_name)
     ORDER BY x.ord DESC
  LOOP
    EXECUTE format('DELETE FROM %I.%I WHERE %s', v_t.schema_name, v_t.table_name, v_t.scope_sql)
      USING p_office_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_deleted := v_deleted + v_n;
  END LOOP;

  FOR v_t IN
    SELECT x.*
      FROM jsonb_to_recordset(v_scope)
        AS x(ord integer, schema_name text, table_name text, scope_sql text, restorable boolean)
     WHERE x.restorable AND v_tables ? (x.schema_name || '.' || x.table_name)
     ORDER BY x.ord
  LOOP
    v_rows := v_tables -> (v_t.schema_name || '.' || v_t.table_name);
    IF jsonb_typeof(v_rows) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
    END IF;
    v_expected := jsonb_array_length(v_rows);
    IF v_expected > 0 THEN
      SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum)
        INTO v_cols
        FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = format('%I.%I', v_t.schema_name, v_t.table_name)::regclass
         AND a.attnum > 0
         AND NOT a.attisdropped
         AND a.attgenerated = ''
         AND (v_rows -> 0) ? a.attname::text;
      IF v_cols IS NULL THEN
        RAISE EXCEPTION 'SECURITY_BACKUP_VALIDATION' USING ERRCODE = 'PT422';
      END IF;
      EXECUTE format(
        'INSERT INTO %1$I.%2$I (%3$s) OVERRIDING SYSTEM VALUE SELECT %3$s FROM jsonb_populate_recordset(NULL::%1$I.%2$I, $1)',
        v_t.schema_name, v_t.table_name, v_cols
      ) USING v_rows;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_inserted := v_inserted + v_n;
    END IF;

    EXECUTE format('SELECT count(*)::integer FROM %I.%I WHERE %s', v_t.schema_name, v_t.table_name, v_t.scope_sql)
      INTO v_n USING p_office_id;
    IF v_n <> v_expected THEN
      RAISE EXCEPTION 'RESTORE_SCOPE_MISMATCH:%', v_t.schema_name || '.' || v_t.table_name USING ERRCODE = 'PT422';
    END IF;
    v_restored := v_restored + 1;
  END LOOP;

  SET CONSTRAINTS ALL IMMEDIATE;

  FOR v_t IN
    SELECT x.schema_name, x.table_name
      FROM jsonb_to_recordset(v_scope)
        AS x(schema_name text, table_name text, restorable boolean)
     WHERE x.restorable
       AND v_tables ? (x.schema_name || '.' || x.table_name)
       AND EXISTS (
         SELECT 1 FROM pg_catalog.pg_trigger g
          WHERE g.tgrelid = format('%I.%I', x.schema_name, x.table_name)::regclass
            AND NOT g.tgisinternal)
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE TRIGGER USER', v_t.schema_name, v_t.table_name);
  END LOOP;

  PERFORM private.privacy_settings_actor(p_office_id);

  SELECT coalesce(raw_user_meta_data->>'full_name', email, 'Super administrador')
    INTO v_actor_name
    FROM auth.users
   WHERE id = v_actor;

  INSERT INTO private.security_restore_runs (
    office_id, created_by, created_by_name, source_sha256, source_exported_at,
    pre_restore_backup_id, tables_restored, rows_deleted, rows_inserted, status
  ) VALUES (
    p_office_id, v_actor, v_actor_name, p_source_sha256, v_exported_at,
    p_pre_restore_backup_id, v_restored, v_deleted, v_inserted, 'completed'
  )
  RETURNING id INTO v_run_id;

  INSERT INTO private.security_events (office_id, severity, category, summary, actor_id)
  VALUES (
    p_office_id,
    'warning',
    'backup',
    'Banco restaurado a partir de arquivo .jnbak: ' || v_inserted || ' registro(s) recuperado(s) em '
      || v_restored || ' tabela(s).',
    v_actor
  );

  PERFORM private.emit_business_event(
    p_office_id,
    'security_backup.restore_completed',
    'office',
    p_office_id,
    gen_random_uuid(),
    '{}'::jsonb
  );

  RETURN jsonb_build_object(
    'run_id', v_run_id,
    'tables_restored', v_restored,
    'rows_deleted', v_deleted,
    'rows_inserted', v_inserted,
    'skipped_tables', to_jsonb(v_skipped),
    'ignored_tables', to_jsonb(v_ignored),
    'pre_restore_backup_id', p_pre_restore_backup_id,
    'state', private.security_backup_state(p_office_id)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.security_backup_export_snapshot(p_office_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_export_snapshot(p_office_id);
$$;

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

CREATE OR REPLACE FUNCTION public.security_backup_restore_snapshot(
  p_office_id uuid,
  p_snapshot jsonb,
  p_source_sha256 text,
  p_pre_restore_backup_id uuid
)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT private.security_backup_restore_snapshot(
    p_office_id, p_snapshot, p_source_sha256, p_pre_restore_backup_id
  );
$$;

REVOKE ALL ON FUNCTION
  private.security_backup_scope(),
  private.security_backup_export_snapshot(uuid),
  private.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  private.security_backup_restore_snapshot(uuid, jsonb, text, uuid),
  public.security_backup_export_snapshot(uuid),
  public.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  public.security_backup_restore_snapshot(uuid, jsonb, text, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  private.security_backup_scope(),
  private.security_backup_export_snapshot(uuid),
  private.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  private.security_backup_restore_snapshot(uuid, jsonb, text, uuid),
  public.security_backup_export_snapshot(uuid),
  public.security_backup_store_db_backup(uuid, text, text, text, text, text, bigint, bigint, boolean, integer, integer, text[]),
  public.security_backup_restore_snapshot(uuid, jsonb, text, uuid)
TO authenticated;

NOTIFY pgrst, 'reload schema';
