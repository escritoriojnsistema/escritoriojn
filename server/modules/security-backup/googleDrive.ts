import type { DriveConnectionStatus } from '../../../shared/securityBackup.js';
import { sha256Hex } from './cryptoBackup.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class GoogleDriveError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function authHeader(accessToken: string) {
  const token = accessToken.trim();
  if (!token || token.length > 4096 || /\s/.test(token)) {
    throw new GoogleDriveError(
      401,
      'DRIVE_TOKEN_INVALID',
      'Conecte sua conta Google Drive antes de continuar.',
    );
  }
  return { Authorization: `Bearer ${token}` };
}

async function driveFetch(url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: AbortSignal.any([
        AbortSignal.timeout(30_000),
        ...(init.signal ? [init.signal] : []),
      ]),
    });
  } catch {
    throw new GoogleDriveError(
      503,
      'DRIVE_UNAVAILABLE',
      'Não foi possível comunicar com o Google Drive. Confira a conexão e tente novamente.',
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new GoogleDriveError(
      401,
      'DRIVE_AUTH_EXPIRED',
      'A autorização do Google Drive expirou ou foi revogada. Conecte novamente sua conta Google.',
    );
  }
  return res;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function getDriveAbout(accessToken: string): Promise<{
  email: string | null;
  name: string | null;
  limitBytes: number | null;
  usedBytes: number | null;
}> {
  const res = await driveFetch(
    `${DRIVE_API}/about?fields=user(emailAddress,displayName),storageQuota(limit,usage)`,
    { method: 'GET', headers: authHeader(accessToken) },
  );
  if (!res.ok) {
    throw new GoogleDriveError(
      502,
      'DRIVE_ABOUT_FAILED',
      'Não foi possível consultar os dados da conta Google Drive.',
    );
  }
  const body = (await res.json()) as {
    user?: { emailAddress?: string; displayName?: string };
    storageQuota?: { limit?: string; usage?: string };
  };
  const limit = body.storageQuota?.limit ? Number(body.storageQuota.limit) : null;
  const used = body.storageQuota?.usage ? Number(body.storageQuota.usage) : null;
  return {
    email: body.user?.emailAddress ?? null,
    name: body.user?.displayName ?? null,
    limitBytes: Number.isFinite(limit) ? limit : null,
    usedBytes: Number.isFinite(used) ? used : null,
  };
}

export async function ensureDriveBackupFolder(
  accessToken: string,
  preferredFolderId: string,
  folderName: string,
): Promise<{ id: string; name: string }> {
  const safeName = folderName.trim() || 'Escritorio JN - Backups';
  const headers = authHeader(accessToken);

  if (preferredFolderId && /^[A-Za-z0-9_-]{8,160}$/.test(preferredFolderId)) {
    const check = await driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(preferredFolderId)}?fields=id,name,mimeType,trashed`,
      { method: 'GET', headers },
    );
    if (check.ok) {
      const existing = (await check.json()) as {
        id?: string;
        name?: string;
        mimeType?: string;
        trashed?: boolean;
      };
      if (existing.id && existing.mimeType === FOLDER_MIME && !existing.trashed) {
        return { id: existing.id, name: existing.name || safeName };
      }
    }
  }

  const q = `mimeType='${FOLDER_MIME}' and name='${escapeDriveQuery(safeName)}' and trashed=false`;
  const search = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`,
    { method: 'GET', headers },
  );
  if (search.ok) {
    const data = (await search.json()) as { files?: Array<{ id?: string; name?: string }> };
    const found = data.files?.[0];
    if (found?.id) {
      return { id: found.id, name: found.name || safeName };
    }
  }

  const create = await driveFetch(`${DRIVE_API}/files?fields=id,name`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: safeName,
      mimeType: FOLDER_MIME,
    }),
  });
  if (!create.ok) {
    throw new GoogleDriveError(
      502,
      'DRIVE_FOLDER_CREATE_FAILED',
      'Não foi possível criar a pasta de backups no Google Drive.',
    );
  }
  const created = (await create.json()) as { id?: string; name?: string };
  if (!created.id) {
    throw new GoogleDriveError(
      502,
      'DRIVE_FOLDER_INVALID',
      'Resposta inesperada ao criar pasta no Google Drive.',
    );
  }
  return { id: created.id, name: created.name || safeName };
}

export async function listDriveBackupFiles(
  accessToken: string,
  folderId: string,
): Promise<DriveConnectionStatus['files']> {
  if (!folderId || !/^[A-Za-z0-9_-]{8,160}$/.test(folderId)) return [];
  const q = `'${escapeDriveQuery(folderId)}' in parents and trashed=false and mimeType!='${FOLDER_MIME}'`;
  const res = await driveFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(q)}&orderBy=createdTime desc&pageSize=50&fields=files(id,name,size,createdTime,sha256Checksum)`,
    { method: 'GET', headers: authHeader(accessToken) },
  );
  if (!res.ok) return [];
  const body = (await res.json()) as {
    files?: Array<{
      id?: string;
      name?: string;
      size?: string;
      createdTime?: string;
      sha256Checksum?: string;
    }>;
  };
  return (body.files ?? [])
    .filter((f): f is Required<Pick<typeof f, 'id' | 'name'>> & typeof f => Boolean(f.id && f.name))
    .map(f => ({
      id: f.id,
      name: f.name,
      size_bytes: Number(f.size ?? 0) || 0,
      created_time: f.createdTime ?? new Date().toISOString(),
      sha256_checksum: f.sha256Checksum ?? null,
    }));
}

export async function uploadAndVerifyDriveBackup(
  accessToken: string,
  folderId: string,
  fileName: string,
  mimeType: string,
  content: Buffer,
  expectedSha256: string,
): Promise<{ fileId: string; fileName: string; verified: boolean; verifiedAt: string }> {
  const boundary = `jn-backup-boundary-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const metadata = JSON.stringify({
    name: fileName,
    parents: [folderId],
    description: `Backup verificado Escritorio JN | SHA-256: ${expectedSha256}`,
  });

  const prefix = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf8',
  );
  const suffix = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const multipartBody = Buffer.concat([prefix, content, suffix]);

  const upload = await driveFetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,size,sha256Checksum`,
    {
      method: 'POST',
      headers: {
        ...authHeader(accessToken),
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    },
  );
  if (!upload.ok) {
    throw new GoogleDriveError(
      502,
      'DRIVE_UPLOAD_FAILED',
      'Falha ao enviar o arquivo de backup para o Google Drive.',
    );
  }
  const uploaded = (await upload.json()) as {
    id?: string;
    name?: string;
    sha256Checksum?: string;
  };
  if (!uploaded.id) {
    throw new GoogleDriveError(
      502,
      'DRIVE_UPLOAD_INVALID',
      'O Google Drive não retornou o identificador do arquivo enviado.',
    );
  }

  // Independent integrity readback: prefer Drive's server-computed SHA-256 or download & hash
  let verified = uploaded.sha256Checksum?.toLowerCase() === expectedSha256.toLowerCase();
  if (!verified) {
    verified = await verifyDriveFileHash(accessToken, uploaded.id, expectedSha256);
  }

  return {
    fileId: uploaded.id,
    fileName: uploaded.name || fileName,
    verified,
    verifiedAt: new Date().toISOString(),
  };
}

export async function verifyDriveFileHash(
  accessToken: string,
  fileId: string,
  expectedSha256: string,
): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(fileId) || !/^[a-f0-9]{64}$/i.test(expectedSha256)) {
    return false;
  }
  const download = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    { method: 'GET', headers: authHeader(accessToken) },
  );
  if (!download.ok) return false;
  const downloaded = Buffer.from(await download.arrayBuffer());
  return sha256Hex(downloaded).toLowerCase() === expectedSha256.toLowerCase();
}

export async function deleteDriveBackupFile(
  accessToken: string,
  fileId: string,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(fileId)) {
    throw new GoogleDriveError(422, 'DRIVE_FILE_ID_INVALID', 'Identificador de arquivo inválido.');
  }
  const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: authHeader(accessToken),
  });
  if (!res.ok && res.status !== 404) {
    throw new GoogleDriveError(
      502,
      'DRIVE_DELETE_FAILED',
      'Não foi possível excluir o arquivo do Google Drive.',
    );
  }
}

export async function inspectDriveConnection(
  accessToken: string,
  preferredFolderId: string,
  folderName: string,
): Promise<DriveConnectionStatus> {
  const about = await getDriveAbout(accessToken);
  const folder = await ensureDriveBackupFolder(accessToken, preferredFolderId, folderName);
  const files = await listDriveBackupFiles(accessToken, folder.id);
  return {
    connected: true,
    account_email: about.email,
    account_name: about.name,
    folder_id: folder.id,
    folder_name: folder.name,
    quota_limit_bytes: about.limitBytes,
    quota_used_bytes: about.usedBytes,
    files,
  };
}
