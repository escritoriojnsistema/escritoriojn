import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  computeSecurityPosture,
  defaultSecurityBackupPolicy,
  formatBytesPtBr,
  validCleanupCategories,
  validSecurityBackupPolicy,
} from '../shared/securityBackup';
import {
  packBackupForDrive,
  unpackBackupFromDrive,
  type BackupSnapshotPayload,
} from '../server/modules/security-backup/cryptoBackup';
import { hasSuspiciousPayload } from '../server/security/shield';

const sampleSnapshot: BackupSnapshotPayload = {
  version: 1,
  office_id: '11111111-1111-4111-8111-111111111111',
  office_name: 'Escritório JN',
  exported_at: '2026-11-29T12:00:00.000Z',
  tables: {
    customers: [{ id: 'c1', name: 'Maria Silva' }],
    requests: [{ id: 'r1', status: 'aberto' }],
  },
  summary: {
    records_count: 2,
    files_count: 0,
    tables_included: ['customers', 'requests'],
  },
};

test('validSecurityBackupPolicy accepts default policy and rejects out-of-range values', () => {
  assert.equal(validSecurityBackupPolicy(defaultSecurityBackupPolicy), true);
  assert.equal(
    validSecurityBackupPolicy({ ...defaultSecurityBackupPolicy, session_idle_minutes: 5 }),
    false,
  );
  assert.equal(
    validSecurityBackupPolicy({ ...defaultSecurityBackupPolicy, drive_folder_name: 'ab' }),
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

test('computeSecurityPosture yields 100/100 when all controls and fresh verified backup are active', () => {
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

test('computeSecurityPosture lowers score when Drive backup is missing and cleanup guard is disabled', () => {
  const result = computeSecurityPosture({
    policy: { ...defaultSecurityBackupPolicy, require_verified_backup_before_cleanup: false },
    lastVerifiedBackupAt: null,
    encryptionKeyConfigured: false,
    reclaimableBytes: 60 * 1024 * 1024,
    recentCriticalAlerts: 2,
  });
  assert.ok(result.score < 50);
  assert.ok(result.checks.some(c => c.id === 'drive-backup-freshness' && c.status === 'critical'));
  assert.ok(result.checks.some(c => c.id === 'safe-cleanup-guard' && c.status === 'critical'));
});

test('packBackupForDrive and unpackBackupFromDrive round-trip with AES-256-GCM and detect tampering', () => {
  const hexKey = randomBytes(32).toString('hex');
  const packed = packBackupForDrive(sampleSnapshot, true, hexKey);
  assert.equal(packed.encrypted, true);
  assert.ok(packed.fileName.endsWith('.jnbak'));
  assert.match(packed.sha256, /^[0-9a-f]{64}$/);

  const unpacked = unpackBackupFromDrive(packed.buffer, packed.sha256, hexKey);
  assert.deepEqual(unpacked, sampleSnapshot);

  // Tampering with ciphertext must fail integrity check
  const tampered = Buffer.from(packed.buffer);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => unpackBackupFromDrive(tampered, packed.sha256, hexKey), /BACKUP_HASH_MISMATCH/);
});

test('packBackupForDrive supports signed gzip envelope when encryption is disabled', () => {
  const packed = packBackupForDrive(sampleSnapshot, false);
  assert.equal(packed.encrypted, false);
  assert.ok(packed.fileName.endsWith('.json'));
  const unpacked = unpackBackupFromDrive(packed.buffer, packed.sha256);
  assert.deepEqual(unpacked, sampleSnapshot);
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

test('Google Drive integration uses pure Google OAuth + Supabase with zero Firebase', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.firebase, undefined);
  assert.equal(pkg.devDependencies?.firebase, undefined);

  const authSource = readFileSync('src/features/settings/googleDriveAuth.ts', 'utf8');
  assert.equal(/firebase/i.test(authSource), false);
  assert.ok(authSource.includes('https://www.googleapis.com/auth/drive.file'));
  assert.ok(authSource.includes('https://accounts.google.com/gsi/client'));
  assert.ok(authSource.includes('VITE_GOOGLE_DRIVE_CLIENT_ID'));
});

