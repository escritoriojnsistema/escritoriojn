type DirectoryHandleLike = {
  name: string;
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<DirectoryHandleLike>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: BlobPart | Uint8Array | string) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

type WindowWithDirectoryPicker = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads';
  }) => Promise<DirectoryHandleLike>;
};

export type BackupFolder = {
  name: string;
  parentName: string;
  writeFile: (fileName: string, bytes: Uint8Array) => Promise<void>;
};

export type BackupFolderSelection =
  | { kind: 'picked'; folder: BackupFolder }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string };

export function supportsLocalFolderPicker(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof (window as WindowWithDirectoryPicker).showDirectoryPicker === 'function';
}

function safeDirectoryName(value: string): string {
  const cleaned = value
    .normalize('NFKC')
    .trim()
    .replace(/[\\/<>:"|?*\u0000-\u001f]/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/[. ]+$/g, '')
    .slice(0, 72);
  return cleaned || 'Backup Escritorio JN';
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Opens the folder picker while the click still counts as a user gesture, then creates
 * the configured subfolder before any network request. Only the encrypted .jnbak is written.
 * The operating-system folder itself is not password-protected.
 */
export async function pickBackupFolder(
  configuredFolderName: string,
): Promise<BackupFolderSelection> {
  const picker =
    typeof window !== 'undefined'
      ? (window as WindowWithDirectoryPicker).showDirectoryPicker
      : undefined;
  if (typeof picker !== 'function') return { kind: 'unsupported' };

  try {
    const root = await picker({
      id: 'escritorio-jn-backups',
      mode: 'readwrite',
      startIn: 'documents',
    });
    const target = await root.getDirectoryHandle(safeDirectoryName(configuredFolderName), {
      create: true,
    });
    return {
      kind: 'picked',
      folder: {
        name: target.name,
        parentName: root.name,
        writeFile: async (fileName: string, bytes: Uint8Array) => {
          const handle = await target.getFileHandle(fileName, { create: true });
          const stream = await handle.createWritable();
          try {
            await stream.write(bytes);
          } finally {
            await stream.close();
          }
        },
      },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { kind: 'cancelled' };
    }
    return {
      kind: 'error',
      message: 'Não foi possível criar ou acessar a pasta de backup escolhida. Verifique a permissão do navegador e tente novamente.',
    };
  }
}

export function downloadBackupFile(fileName: string, bytes: Uint8Array): void {
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const blob = new Blob([safeBytes.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export async function readFileAsBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
