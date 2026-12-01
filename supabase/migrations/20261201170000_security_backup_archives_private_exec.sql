-- Security & Backup archives: restore caller privilege on the private layer.
-- Follow-up (strictly additive) to 20261201160000_security_backup_archives_integration.sql.
--
-- The public wrappers of that migration are SECURITY INVOKER and delegate to the
-- private security DEFINER functions. Because the same migration also revoked
-- EXECUTE on the private functions from authenticated, every wrapper call failed
-- with 42501 (permission denied for function ...). Every other module of this
-- system grants EXECUTE on both layers to authenticated for exactly this reason.
-- No grant is added for anon or PUBLIC, and nothing else is changed.

BEGIN;

GRANT EXECUTE ON FUNCTION
  private.security_backup_archive_events(uuid, uuid[]),
  private.security_backup_archive_cleanups(uuid, uuid[]),
  private.security_backup_archive_backups(uuid, uuid[]),
  private.security_backup_archived_list(uuid)
TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
