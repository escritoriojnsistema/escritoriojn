import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const FORMAT_VAULT_ENCRYPTED = 'jn-db-backup-enc-v1';
const FORMAT_VAULT_SIGNED = 'jn-db-backup-gzip-v1';
const FORMAT_PASSWORD_EXPORT = 'jn-password-backup-v1';

// Legacy formats accepted when reading older vault entries
const LEGACY_ENCRYPTED_FORMATS = new Set([FORMAT_VAULT_ENCRYPTED, 'jn-drive-backup-enc-v1']);
const LEGACY_SIGNED_FORMATS = new Set([FORMAT_VAULT_SIGNED, 'jn-drive-backup-gzip-v1']);

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 32;

export type BackupSnapshotPayload = {
  /** 2 = snapshot completo por tabela (schema.table); 1 = cofre legado de 7 tabelas. */
  version: 1 | 2;
  office_id: string;
  office_name: string;
  exported_at: string;
  tables: Record<string, unknown[]>;
  summary: {
    records_count: number;
    files_count: number;
    tables_included: string[];
    tables_count?: number;
    uncovered_tables?: string[];
    restorable?: boolean;
    storage_objects_included?: boolean;
  };
};

export type PackedVaultBackup = {
  buffer: Buffer;
  format: 'jn-db-backup-enc-v1' | 'jn-db-backup-gzip-v1';
  fileName: string;
  mimeType: string;
  sha256: string;
  plaintextBytes: number;
  storedBytes: number;
  encrypted: boolean;
};

export type PackedPasswordExport = {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  sha256: string;
  plaintextBytes: number;
  storedBytes: number;
  readmeText: string;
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

export function packBackupForVault(
  snapshot: BackupSnapshotPayload,
  wantEncryption: boolean,
  rawKey = process.env.BACKUP_ENCRYPTION_KEY,
): PackedVaultBackup {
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
        format: FORMAT_VAULT_ENCRYPTED,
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
      format: FORMAT_VAULT_ENCRYPTED,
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
      format: FORMAT_VAULT_SIGNED,
      office_id: snapshot.office_id,
      exported_at: snapshot.exported_at,
      plaintext_sha256: sha256Hex(jsonBytes),
      gzip_base64: compressed.toString('base64'),
    }),
    'utf8',
  );
  return {
    buffer: envelope,
    format: FORMAT_VAULT_SIGNED,
    fileName: `backup-jn-${safeOffice}-${stamp}.json`,
    mimeType: 'application/json',
    sha256: sha256Hex(envelope),
    plaintextBytes: jsonBytes.length,
    storedBytes: envelope.length,
    encrypted: false,
  };
}

export function unpackBackupFromVault(
  archive: Buffer,
  expectedSha256: string,
  rawKey = process.env.BACKUP_ENCRYPTION_KEY,
): BackupSnapshotPayload {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256) || sha256Hex(archive) !== expectedSha256) {
    throw new Error('BACKUP_HASH_MISMATCH');
  }

  if (archive[0] === 0x7b) {
    const envelope = JSON.parse(archive.toString('utf8')) as {
      format?: string;
      plaintext_sha256?: string;
      gzip_base64?: string;
    };
    if (
      !envelope.format ||
      !LEGACY_SIGNED_FORMATS.has(envelope.format) ||
      typeof envelope.gzip_base64 !== 'string'
    ) {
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
  if (
    !header.format ||
    !LEGACY_ENCRYPTED_FORMATS.has(header.format) ||
    typeof header.iv !== 'string'
  ) {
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

/**
 * Encrypts a verified backup snapshot using a key derived from the Super Administrator's
 * verified login password via scrypt + AES-256-GCM with authenticated header metadata.
 */
export function packBackupWithPassword(
  snapshot: BackupSnapshotPayload,
  password: string,
): PackedPasswordExport {
  if (typeof password !== 'string' || password.length < 4) {
    throw new Error('BACKUP_PASSWORD_INVALID');
  }
  const jsonBytes = Buffer.from(JSON.stringify(snapshot), 'utf8');
  if (jsonBytes.length > MAX_SNAPSHOT_BYTES) {
    throw new Error('BACKUP_TOO_LARGE');
  }
  const compressed = gzipSync(jsonBytes, { level: 9 });
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const derivedKey = scryptSync(password, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });

  const stamp = snapshot.exported_at.replace(/[:.]/g, '-').slice(0, 19);
  const safeOffice = snapshot.office_id.slice(0, 8);
  const fileName = `backup-jn-${safeOffice}-${stamp}-protegido.jnbak`;

  const header = Buffer.from(
    JSON.stringify({
      format: FORMAT_PASSWORD_EXPORT,
      kdf: 'scrypt',
      kdf_params: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      office_id: snapshot.office_id,
      office_name: snapshot.office_name,
      exported_at: snapshot.exported_at,
      plaintext_sha256: sha256Hex(jsonBytes),
    }),
    'utf8',
  );

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(header.length, 0);

  const cipher = createCipheriv('aes-256-gcm', derivedKey, iv);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  derivedKey.fill(0);

  const archive = Buffer.concat([lenBuf, header, ciphertext, tag]);
  const archiveSha = sha256Hex(archive);

  const readmeText = [
    'ESCRITORIO JN - COMPROVANTE DE BACKUP PROTEGIDO POR SENHA',
    '==========================================================',
    `Arquivo: ${fileName}`,
    `Escritorio: ${snapshot.office_name}`,
    `Data da exportacao: ${snapshot.exported_at}`,
    `Registros incluidos: ${snapshot.summary.records_count}`,
    `Referencias de anexos: ${snapshot.summary.files_count}`,
    `Tabelas: ${snapshot.summary.tables_included.join(', ')}`,
    `SHA-256 do arquivo: ${archiveSha}`,
    'Criptografia: AES-256-GCM + derivacao scrypt com a senha de login do Super Administrador.',
    '',
    'Para validar a integridade e destravar a conferencia deste arquivo,',
    'acesse Configuracoes -> Seguranca e Backup -> Backup do Banco -> Validar arquivo exportado.',
  ].join('\n');

  return {
    buffer: archive,
    fileName,
    mimeType: 'application/octet-stream',
    sha256: archiveSha,
    plaintextBytes: jsonBytes.length,
    storedBytes: archive.length,
    readmeText,
  };
}

export function unpackBackupWithPassword(
  archive: Buffer,
  password: string,
  expectedSha256?: string,
): { snapshot: BackupSnapshotPayload; sha256: string } {
  const actualSha = sha256Hex(archive);
  if (expectedSha256 && (!/^[a-f0-9]{64}$/.test(expectedSha256) || actualSha !== expectedSha256)) {
    throw new Error('BACKUP_HASH_MISMATCH');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('BACKUP_WRONG_PASSWORD');
  }
  if (archive.length < 24) {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  const headerLen = archive.readUInt32BE(0);
  if (headerLen < 2 || headerLen > 8192 || archive.length < 4 + headerLen + 16) {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  let header: {
    format?: string;
    kdf?: string;
    kdf_params?: { N?: number; r?: number; p?: number };
    salt?: string;
    iv?: string;
    plaintext_sha256?: string;
  };
  const headerBuf = archive.subarray(4, 4 + headerLen);
  try {
    header = JSON.parse(headerBuf.toString('utf8'));
  } catch {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  if (
    header.format !== FORMAT_PASSWORD_EXPORT ||
    header.kdf !== 'scrypt' ||
    typeof header.salt !== 'string' ||
    typeof header.iv !== 'string' ||
    typeof header.plaintext_sha256 !== 'string'
  ) {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  const N = Number(header.kdf_params?.N ?? SCRYPT_N);
  const r = Number(header.kdf_params?.r ?? SCRYPT_R);
  const p = Number(header.kdf_params?.p ?? SCRYPT_P);
  if (N < 1024 || N > 65536 || r < 1 || r > 16 || p < 1 || p > 4) {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  const salt = Buffer.from(header.salt, 'base64');
  const iv = Buffer.from(header.iv, 'base64');
  if (salt.length < 16 || iv.length !== 12) {
    throw new Error('BACKUP_INVALID_FORMAT');
  }

  const derivedKey = scryptSync(password, salt, SCRYPT_KEY_LEN, { N, r, p });
  try {
    const tag = archive.subarray(archive.length - 16);
    const ciphertext = archive.subarray(4 + headerLen, archive.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', derivedKey, iv);
    decipher.setAAD(headerBuf);
    decipher.setAuthTag(tag);
    const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const jsonBytes = gunzipSync(compressed, { maxOutputLength: MAX_SNAPSHOT_BYTES });
    if (sha256Hex(jsonBytes) !== header.plaintext_sha256) {
      throw new Error('BACKUP_INNER_HASH_MISMATCH');
    }
    const snapshot = JSON.parse(jsonBytes.toString('utf8')) as BackupSnapshotPayload;
    return { snapshot, sha256: actualSha };
  } catch (err) {
    if (
      err instanceof Error &&
      ['BACKUP_INNER_HASH_MISMATCH', 'BACKUP_INVALID_FORMAT'].includes(err.message)
    ) {
      throw err;
    }
    throw new Error('BACKUP_WRONG_PASSWORD');
  } finally {
    derivedKey.fill(0);
  }
}
