type DirectoryHandleLike = {
  name: string;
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

export type ExportSaveResult =
  | { cancelled: true }
  | { cancelled: false; method: 'folder' | 'download'; folderName: string | null };

export function supportsLocalFolderPicker(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof (window as WindowWithDirectoryPicker).showDirectoryPicker === 'function';
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function triggerEncryptedFileDownload(fileName: string, bytes: Uint8Array): void {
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

/**
 * Saves the password-encrypted .jnbak file (and companion SHA-256 receipt) into a
 * user-selected local folder via File System Access API when supported, or seamlessly
 * downloads the encrypted .jnbak file on mobile/browsers without directory picking.
 */
export async function saveBackupToFolderOrDownload(input: {
  fileName: string;
  archiveBase64: string;
  readmeText: string;
  preferFolderPicker: boolean;
}): Promise<ExportSaveResult> {
  const bytes = base64ToUint8Array(input.archiveBase64);
  const picker =
    input.preferFolderPicker && typeof window !== 'undefined'
      ? (window as WindowWithDirectoryPicker).showDirectoryPicker
      : undefined;

  if (typeof picker === 'function') {
    try {
      const dir = await picker({
        id: 'escritorio-jn-backups',
        mode: 'readwrite',
        startIn: 'documents',
      });

      const backupHandle = await dir.getFileHandle(input.fileName, { create: true });
      const backupStream = await backupHandle.createWritable();
      await backupStream.write(bytes);
      await backupStream.close();

      const receiptName = `${input.fileName.replace(/\.jnbak$/i, '')}-comprovante.txt`;
      const receiptHandle = await dir.getFileHandle(receiptName, { create: true });
      const receiptStream = await receiptHandle.createWritable();
      await receiptStream.write(input.readmeText);
      await receiptStream.close();

      return { cancelled: false, method: 'folder', folderName: dir.name };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { cancelled: true };
      }
      // Fall back to direct encrypted download if blocked by iframe/browser policy
    }
  }

  triggerEncryptedFileDownload(input.fileName, bytes);
  return { cancelled: false, method: 'download', folderName: null };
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
