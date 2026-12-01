import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  CLEANUP_CATEGORY_IDS,
  computeSecurityPosture,
  defaultSecurityBackupPolicy,
  formatBytesPtBr,
  validCleanupCategories,
  validSecurityBackupPolicy,
} from '../shared/securityBackup';
import {
  packBackupForVault,
  packBackupWithPassword,
  unpackBackupFromVault,
  unpackBackupWithPassword,
  type BackupSnapshotPayload,
} from '../server/modules/security-backup/cryptoBackup';
import { hasSuspiciousPayload } from '../server/security/shield';

const sampleSnapshot: BackupSnapshotPayload = {
  version: 2,
  office_id: '11111111-1111-4111-8111-111111111111',
  office_name: 'Escritório JN',
  exported_at: '2026-11-30T12:00:00.000Z',
  tables: {
    'public.customers': [{ id: 'c1', name: 'Maria Silva', office_id: '11111111-1111-4111-8111-111111111111' }],
    'public.requests': [{ id: 'r1', status: 'aberto', office_id: '11111111-1111-4111-8111-111111111111' }],
  },
  summary: {
    records_count: 2,
    files_count: 0,
    tables_count: 2,
    tables_included: ['public.customers', 'public.requests'],
    restorable: true,
  },
};

test('validSecurityBackupPolicy accepts default policy and rejects out-of-range values', () => {
  assert.equal(validSecurityBackupPolicy(defaultSecurityBackupPolicy), true);
  assert.equal(
    validSecurityBackupPolicy({ ...defaultSecurityBackupPolicy, session_idle_minutes: 5 }),
    false,
  );
  assert.equal(
    validSecurityBackupPolicy({ ...defaultSecurityBackupPolicy, export_folder_name: 'ab' }),
    false,
  );
  assert.equal(
    validSecurityBackupPolicy({ ...defaultSecurityBackupPolicy, extra_field: true }),
    false,
  );
});

test('validCleanupCategories rejects empty, duplicate, or unknown categories', () => {
  assert.equal(validCleanupCategories(['expired_invitations', 'old_read_notifications']), true);
  assert.equal(validCleanupCategories([]), false);
  assert.equal(validCleanupCategories(['expired_invitations', 'expired_invitations']), false);
  assert.equal(validCleanupCategories(['customers']), false);
});

test('cleanup catalog only offers categories the database can actually delete', () => {
  // Anexos exigem exclusão física pelo worker do Storage, não tombstone de metadados.
  // request_archive_commands possui gatilho imutável e não pode entrar nesta limpeza.
  assert.equal((CLEANUP_CATEGORY_IDS as readonly string[]).includes('archived_closed_records'), false);
  assert.equal(validCleanupCategories(['quarantined_rejected_files']), false);
  assert.deepEqual([...CLEANUP_CATEGORY_IDS], [
    'expired_invitations',
    'old_read_notifications',
    'archived_temp_logs',
  ]);
  assert.equal(validCleanupCategories([...CLEANUP_CATEGORY_IDS]), true);
});

test('computeSecurityPosture yields 100/100 when all controls and fresh DB vault backup are active', () => {
  const result = computeSecurityPosture({
    policy: defaultSecurityBackupPolicy,
    lastVerifiedBackupAt: new Date().toISOString(),
    encryptionKeyConfigured: true,
    reclaimableBytes: 1024,
    recentCriticalAlerts: 0,
  });
  assert.equal(result.score, 100);
  assert.ok(result.checks.every(c => c.status === 'ok'));
});

test('computeSecurityPosture lowers score when DB backup is missing and cleanup guard is disabled', () => {
  const result = computeSecurityPosture({
    policy: { ...defaultSecurityBackupPolicy, require_verified_backup_before_cleanup: false },
    lastVerifiedBackupAt: null,
    encryptionKeyConfigured: false,
    reclaimableBytes: 60 * 1024 * 1024,
    recentCriticalAlerts: 2,
  });
  assert.ok(result.score < 50);
  assert.ok(result.checks.some(c => c.id === 'db-backup-freshness' && c.status === 'critical'));
  assert.ok(result.checks.some(c => c.id === 'safe-cleanup-guard' && c.status === 'critical'));
});

test('packBackupForVault and unpackBackupFromVault round-trip with AES-256-GCM and detect tampering', () => {
  const hexKey = randomBytes(32).toString('hex');
  const packed = packBackupForVault(sampleSnapshot, true, hexKey);
  assert.equal(packed.encrypted, true);
  assert.equal(packed.format, 'jn-db-backup-enc-v1');
  assert.ok(packed.fileName.endsWith('.jnbak'));
  assert.match(packed.sha256, /^[0-9a-f]{64}$/);

  const unpacked = unpackBackupFromVault(packed.buffer, packed.sha256, hexKey);
  assert.deepEqual(unpacked, sampleSnapshot);

  const tampered = Buffer.from(packed.buffer);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => unpackBackupFromVault(tampered, packed.sha256, hexKey), /BACKUP_HASH_MISMATCH/);
});

test('packBackupForVault supports signed gzip envelope when encryption is disabled', () => {
  const packed = packBackupForVault(sampleSnapshot, false);
  assert.equal(packed.encrypted, false);
  assert.equal(packed.format, 'jn-db-backup-gzip-v1');
  assert.ok(packed.fileName.endsWith('.json'));
  const unpacked = unpackBackupFromVault(packed.buffer, packed.sha256);
  assert.deepEqual(unpacked, sampleSnapshot);
});

test('legacy version-1 snapshots stay readable by unpackBackupWithPassword', () => {
  const legacy: BackupSnapshotPayload = {
    version: 1,
    office_id: sampleSnapshot.office_id,
    office_name: sampleSnapshot.office_name,
    exported_at: sampleSnapshot.exported_at,
    tables: { customers: [{ id: 'c1' }], files_manifest: [] },
    summary: { records_count: 1, files_count: 0, tables_included: ['customers', 'files_manifest'] },
  };
  const exported = packBackupWithPassword(legacy, 'SuperAdmin#2026!');
  const opened = unpackBackupWithPassword(exported.buffer, 'SuperAdmin#2026!', exported.sha256);
  assert.equal(opened.snapshot.version, 1);
  assert.deepEqual(opened.snapshot.tables.customers, [{ id: 'c1' }]);
});

test('packBackupWithPassword and unpackBackupWithPassword encrypt with Super Admin login password and reject wrong password', () => {
  const adminPwd = 'SuperAdmin#2026!';
  const exported = packBackupWithPassword(sampleSnapshot, adminPwd);
  assert.ok(exported.fileName.endsWith('-protegido.jnbak'));
  assert.match(exported.sha256, /^[0-9a-f]{64}$/);
  assert.ok(exported.readmeText.includes(exported.sha256));

  const unlocked = unpackBackupWithPassword(exported.buffer, adminPwd, exported.sha256);
  assert.deepEqual(unlocked.snapshot, sampleSnapshot);
  assert.equal(unlocked.sha256, exported.sha256);

  assert.throws(
    () => unpackBackupWithPassword(exported.buffer, 'SenhaErrada123'),
    /BACKUP_WRONG_PASSWORD/,
  );

  const tampered = Buffer.from(exported.buffer);
  tampered[tampered.length - 1] ^= 0x55;
  assert.throws(
    () => unpackBackupWithPassword(tampered, adminPwd),
    /BACKUP_WRONG_PASSWORD/,
  );
});

test('hasSuspiciousPayload detects prototype pollution keys and null bytes', () => {
  assert.equal(hasSuspiciousPayload({ office_id: 'abc', nested: { safe: true } }), false);
  assert.equal(hasSuspiciousPayload(JSON.parse('{"__proto__":{"polluted":true}}')), true);
  assert.equal(hasSuspiciousPayload({ text: 'hello\u0000world' }), true);
});

test('formatBytesPtBr formats zero and human-readable units cleanly', () => {
  assert.equal(formatBytesPtBr(0), '0 B');
  assert.equal(formatBytesPtBr(1536), '1,5 KB');
});

test('Backup architecture is 100% native Supabase DB + password export with zero Firebase and zero Google Drive OAuth', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.firebase, undefined);
  assert.equal(pkg.devDependencies?.firebase, undefined);
  assert.equal(existsSync('src/features/settings/googleDriveAuth.ts'), false);
  assert.equal(existsSync('server/modules/security-backup/googleDrive.ts'), false);

  const envExample = readFileSync('.env.example', 'utf8');
  assert.equal(envExample.includes('VITE_GOOGLE_DRIVE_CLIENT_ID'), false);
});

test('validOptionalUuidArray validates optional UUID arrays and rejects invalid or duplicate entries', async () => {
  const { validOptionalUuidArray } = await import('../shared/securityBackup');
  assert.equal(validOptionalUuidArray(undefined), true);
  assert.equal(validOptionalUuidArray(null), true);
  assert.equal(validOptionalUuidArray([]), true);
  assert.equal(
    validOptionalUuidArray(['11111111-1111-4111-8111-111111111111']),
    true,
  );
  assert.equal(validOptionalUuidArray(['not-a-uuid']), false);
  assert.equal(
    validOptionalUuidArray([
      '11111111-1111-4111-8111-111111111111',
      '11111111-1111-4111-8111-111111111111',
    ]),
    false,
  );
});

test('clearRecentSecurityEvents removes selected or all in-memory security events cleanly', async () => {
  const {
    clearRecentSecurityEvents,
    getRecentSecurityEvents,
    recordSecurityEvent,
  } = await import('../server/security/shield');
  clearRecentSecurityEvents();
  recordSecurityEvent('info', 'backup', 'Teste evento 1');
  recordSecurityEvent('warning', 'auth', 'Teste evento 2');
  const current = getRecentSecurityEvents(10);
  assert.equal(current.length, 2);
  assert.equal(clearRecentSecurityEvents([current[0].id]), 1);
  assert.equal(getRecentSecurityEvents(10).length, 1);
  assert.equal(clearRecentSecurityEvents(), 1);
  assert.equal(getRecentSecurityEvents(10).length, 0);
});

test('SecurityBackupSettings and ArchivesHubPage comply with UI, cleanup, and archive requirements', () => {
  const secUi = readFileSync('src/features/settings/SecurityBackupSettings.tsx', 'utf8');
  assert.equal(secUi.includes('Proteção absoluta de dados importantes'), false);
  assert.equal(secUi.includes('Simular limpeza'), false);
  assert.equal(secUi.includes('Limpeza inteligente'), false);
  assert.equal(secUi.includes('Sparkles'), false);
  assert.equal(secUi.includes('Limpeza do banco'), true);
  assert.equal(secUi.includes('Executar limpeza'), true);
  assert.equal(secUi.includes('Enviar para arquivados'), true);
  assert.equal(secUi.includes('handleArchiveEvents'), true);
  assert.equal(secUi.includes('handleArchiveCleanups'), true);
  assert.equal(secUi.includes('handlePreviewRestore'), true);

  const archivesHub = readFileSync('src/features/settings/ArchivesHubPage.tsx', 'utf8');
  assert.equal(archivesHub.includes('SecurityBackupArchivePanel'), true);
  assert.equal(archivesHub.includes('security-backup'), true);

  const migrationSql = readFileSync(
    'supabase/migrations/20261201160000_security_backup_archives_integration.sql',
    'utf8',
  );
  assert.equal(migrationSql.includes('public.security_backup_archive_events'), true);
  assert.equal(migrationSql.includes('public.security_backup_archive_cleanups'), true);
  assert.equal(migrationSql.includes('public.security_backup_archive_backups'), true);
  assert.equal(migrationSql.includes('public.security_backup_archived_list'), true);
  assert.equal(migrationSql.includes("'{}'::jsonb"), true);
});

