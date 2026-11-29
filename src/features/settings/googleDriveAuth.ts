import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';
import firebaseConfig from '../../../firebase-applet-config.json';

export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export type DriveAuthSession = {
  accessToken: string;
  email: string | null;
  displayName: string | null;
  connectedAt: string;
};

// Strictly in-memory token storage (never persisted to localStorage or sessionStorage).
let memorySession: DriveAuthSession | null = null;
let firebaseApp: FirebaseApp | null = null;
let firebaseAuth: Auth | null = null;
let listenerBound = false;

function ensureFirebaseAuth(): Auth {
  if (firebaseAuth) return firebaseAuth;
  if (!firebaseConfig?.apiKey || !firebaseConfig?.projectId) {
    throw new Error('Integração com o Google Drive indisponível neste ambiente.');
  }
  firebaseApp =
    getApps().find(app => app.name === 'jn-drive-oauth') ??
    initializeApp(firebaseConfig, 'jn-drive-oauth');
  firebaseAuth = getAuth(firebaseApp);

  if (!listenerBound) {
    listenerBound = true;
    onAuthStateChanged(firebaseAuth, user => {
      if (!user) {
        memorySession = null;
      }
    });
  }
  return firebaseAuth;
}

export function getCachedDriveSession(): DriveAuthSession | null {
  return memorySession;
}

export function clearCachedDriveToken(): void {
  memorySession = null;
}

export async function connectGoogleDrive(): Promise<DriveAuthSession> {
  const auth = ensureFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.addScope(GOOGLE_DRIVE_FILE_SCOPE);
  provider.setCustomParameters({
    prompt: 'select_account',
  });

  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;
    if (!accessToken) {
      throw new Error(
        'Não foi possível obter a permissão do Google Drive. Tente conectar novamente.',
      );
    }
    memorySession = {
      accessToken,
      email: result.user.email ?? null,
      displayName: result.user.displayName ?? null,
      connectedAt: new Date().toISOString(),
    };
    return memorySession;
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Conexão com o Google cancelada antes da confirmação.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'O navegador bloqueou a janela de autorização do Google. Permita pop-ups para este site e tente novamente.',
      );
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error(
        'Este domínio ainda precisa ser autorizado nas configurações de autenticação do projeto Google.',
      );
    }
    if (err instanceof Error && err.message) {
      throw err;
    }
    throw new Error('Não foi possível conectar ao Google Drive. Tente novamente.');
  }
}

export async function disconnectGoogleDrive(): Promise<void> {
  memorySession = null;
  if (!firebaseAuth) return;
  try {
    await signOut(firebaseAuth);
  } catch {
    // Keep memory token cleared even if remote sign-out fails.
  }
}
