import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const FORMAT_ENCRYPTED = 'jn-drive-backup-enc-v1';
const FORMAT_SIGNED = 'jn-drive-backup-gzip-v1';

export type BackupSnapshotPayload = {
  version: 1;
  office_id: string;
  office_name: string;
  exported_at: string;
  tables: Record<string, unknown[]>;
  summary: {
    records_count: number;
    files_count: number;
    tables_included: string[];
  };
};

export type PackedDriveBackup = {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  sha256: string;
  plaintextBytes: number;
  storedBytes: number;
  encrypted: boolean;
};

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function resolveEncryptionKey(rawKey = process.env.BACKUP_ENCRYPTION_KEY): Buffer | null {
  if (!rawKey || typeof rawKey !== 'string') return null;
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  try {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) return decoded;
  } catch {
    return null;
  }
  return null;
}

export function isBackupEncryptionConfigured(): boolean {
  return resolveEncryptionKey() !== null;
}

export function packBackupForDrive(
  snapshot: BackupSnapshotPayload,
  wantEncryption: boolean,
  rawKey = process.env.BACKUP_ENCRYPTION_KEY,
): PackedDriveBackup {
  const jsonBytes = Buffer.from(JSON.stringify(snapshot), 'utf8');
  if (jsonBytes.length > MAX_SNAPSHOT_BYTES) {
    throw new Error('BACKUP_TOO_LARGE');
  }
  const compressed = gzipSync(jsonBytes, { level: 9 });
  const stamp = snapshot.exported_at.replace(/[:.]/g, '-').slice(0, 19);
  const safeOffice = snapshot.office_id.slice(0, 8);

  const key = wantEncryption ? resolveEncryptionKey(rawKey) : null;
  if (key) {
    const iv = randomBytes(12);
    const header = Buffer.from(
      JSON.stringify({
        format: FORMAT_ENCRYPTED,
        office_id: snapshot.office_id,
        exported_at: snapshot.exported_at,
        plaintext_sha256: sha256Hex(jsonBytes),
        iv: iv.toString('base64'),
      }),
      'utf8',
    );
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(header.length, 0);

    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(header);
    const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const tag = cipher.getAuthTag();

    const archive = Buffer.concat([lenBuf, header, ciphertext, tag]);
    return {
      buffer: archive,
      fileName: `backup-jn-${safeOffice}-${stamp}.jnbak`,
      mimeType: 'application/octet-stream',
      sha256: sha256Hex(archive),
      plaintextBytes: jsonBytes.length,
      storedBytes: archive.length,
      encrypted: true,
    };
  }

  const envelope = Buffer.from(
    JSON.stringify({
      format: FORMAT_SIGNED,
      office_id: snapshot.office_id,
      exported_at: snapshot.exported_at,
      plaintext_sha256: sha256Hex(jsonBytes),
      gzip_base64: compressed.toString('base64'),
    }),
    'utf8',
  );
  return {
    buffer: envelope,
    fileName: `backup-jn-${safeOffice}-${stamp}.json`,
    mimeType: 'application/json',
    sha256: sha256Hex(envelope),
    plaintextBytes: jsonBytes.length,
    storedBytes: envelope.length,
    encrypted: false,
  };
}

export function unpackBackupFromDrive(
  archive: Buffer,
  expectedSha256: string,
  rawKey = process.env.BACKUP_ENCRYPTION_KEY,
): BackupSnapshotPayload {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256) || sha256Hex(archive) !== expectedSha256) {
    throw new Error('BACKUP_HASH_MISMATCH');
  }

  // Signed JSON format starts with '{'
  if (archive[0] === 0x7b) {
    const envelope = JSON.parse(archive.toString('utf8')) as {
      format?: string;
      plaintext_sha256?: string;
      gzip_base64?: string;
    };
    if (envelope.format !== FORMAT_SIGNED || typeof envelope.gzip_base64 !== 'string') {
      throw new Error('BACKUP_INVALID_FORMAT');
    }
    const jsonBytes = gunzipSync(Buffer.from(envelope.gzip_base64, 'base64'), {
      maxOutputLength: MAX_SNAPSHOT_BYTES,
    });
    if (sha256Hex(jsonBytes) !== envelope.plaintext_sha256) {
      throw new Error('BACKUP_INNER_HASH_MISMATCH');
    }
    return JSON.parse(jsonBytes.toString('utf8')) as BackupSnapshotPayload;
  }

  const key = resolveEncryptionKey(rawKey);
  if (!key) throw new Error('BACKUP_KEY_MISSING');
  if (archive.length < 24) throw new Error('BACKUP_INVALID_FORMAT');

  const headerLen = archive.readUInt32BE(0);
  if (headerLen < 2 || headerLen > 8192 || archive.length < 4 + headerLen + 16) {
    throw new Error('BACKUP_INVALID_FORMAT');
  }
  const headerBuf = archive.subarray(4, 4 + headerLen);
  const header = JSON.parse(headerBuf.toString('utf8')) as {
    format?: string;
    iv?: string;
    plaintext_sha256?: string;
  };
  if (header.format !== FORMAT_ENCRYPTED || typeof header.iv !== 'string') {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  const tag = archive.subarray(archive.length - 16);
  const ciphertext = archive.subarray(4 + headerLen, archive.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
  decipher.setAAD(headerBuf);
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const jsonBytes = gunzipSync(compressed, { maxOutputLength: MAX_SNAPSHOT_BYTES });
  if (sha256Hex(jsonBytes) !== header.plaintext_sha256) {
    throw new Error('BACKUP_INNER_HASH_MISMATCH');
  }
  return JSON.parse(jsonBytes.toString('utf8')) as BackupSnapshotPayload;
}
