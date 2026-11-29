import { supabase } from '../auth/browser';

export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

export type DriveAuthSession = {
  accessToken: string;
  email: string | null;
  displayName: string | null;
  connectedAt: string;
  expiresAt: number;
  source: 'supabase_google' | 'google_gis';
};

type GisTokenResponse = {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
};

type GisTokenClient = {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
};

type GoogleAccountsWindow = Window & {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          prompt?: string;
          callback: (resp: GisTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => GisTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
};

// Strictly in-memory OAuth access token storage (never persisted to localStorage or sessionStorage).
let memorySession: DriveAuthSession | null = null;
let supabaseListenerBound = false;
let gisScriptPromise: Promise<void> | null = null;

export function validGoogleClientId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return /^[0-9A-Za-z._-]{10,180}\.apps\.googleusercontent\.com$/.test(trimmed);
}

function configuredGoogleClientId(): string | null {
  const raw = import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID;
  return validGoogleClientId(raw) ? raw.trim() : null;
}

function bindSupabaseSignOutCleanup(): void {
  if (supabaseListenerBound || !supabase) return;
  supabaseListenerBound = true;
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !session) {
      memorySession = null;
    }
  });
}

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Ambiente de navegador indisponível.'));
  }
  const win = window as GoogleAccountsWindow;
  if (win.google?.accounts?.oauth2?.initTokenClient) {
    return Promise.resolve();
  }
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_URL}"]`,
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisScriptPromise = null;
          reject(
            new Error(
              'Não foi possível carregar o serviço de autorização do Google. Verifique sua conexão.',
            ),
          );
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.referrerPolicy = 'no-referrer';
    script.onload = () => resolve();
    script.onerror = () => {
      gisScriptPromise = null;
      reject(
        new Error(
          'Não foi possível carregar o serviço de autorização do Google. Verifique sua conexão.',
        ),
      );
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

export function getCachedDriveSession(): DriveAuthSession | null {
  if (!memorySession) return null;
  if (Date.now() >= memorySession.expiresAt) {
    memorySession = null;
    return null;
  }
  return memorySession;
}

export function clearCachedDriveToken(): void {
  memorySession = null;
}

export function isGoogleDriveClientConfigured(): boolean {
  return configuredGoogleClientId() !== null;
}

/**
 * Connects Google Drive directly with Supabase session binding via Google Identity Services OAuth 2.0.
 * 1) Reuses an active Supabase Google provider token if present with Drive access.
 * 2) Otherwise opens Google Identity Services OAuth 2.0 consent popup scoped strictly to drive.file.
 */
export async function connectGoogleDrive(): Promise<DriveAuthSession> {
  bindSupabaseSignOutCleanup();

  // Optional fast-path: if the active Supabase Auth session already carries a Google provider token
  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      const provider = data.session?.user?.app_metadata?.provider;
      const providerToken = data.session?.provider_token;
      if (provider === 'google' && typeof providerToken === 'string' && providerToken.length > 20) {
        const expiresAt = data.session?.expires_at
          ? data.session.expires_at * 1000 - 60_000
          : Date.now() + 50 * 60_000;
        if (expiresAt > Date.now()) {
          memorySession = {
            accessToken: providerToken,
            email: data.session?.user?.email ?? null,
            displayName:
              (data.session?.user?.user_metadata?.full_name as string | undefined) ?? null,
            connectedAt: new Date().toISOString(),
            expiresAt,
            source: 'supabase_google',
          };
          return memorySession;
        }
      }
    } catch {
      // Fall through to Google Identity Services OAuth popup
    }
  }

  const clientId = configuredGoogleClientId();
  if (!clientId) {
    throw new Error(
      'A integração com o Google Drive ainda não foi configurada neste ambiente. Solicite a configuração do cliente Google OAuth.',
    );
  }

  await loadGoogleIdentityScript();
  const oauth2 = (window as GoogleAccountsWindow).google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error('Serviço de autenticação Google indisponível no navegador.');
  }

  const tokenResp = await new Promise<GisTokenResponse>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_FILE_SCOPE,
      prompt: 'select_account',
      callback: resp => {
        if (resp.error) {
          finish(() =>
            reject(
              new Error(
                resp.error === 'access_denied'
                  ? 'Autorização do Google Drive negada pelo usuário.'
                  : 'Não foi possível autorizar o acesso ao Google Drive. Tente novamente.',
              ),
            ),
          );
          return;
        }
        if (!resp.access_token) {
          finish(() =>
            reject(new Error('O Google não retornou a autorização de acesso ao Drive.')),
          );
          return;
        }
        finish(() => resolve(resp));
      },
      error_callback: err => {
        if (err.type === 'popup_closed') {
          finish(() => reject(new Error('Conexão com o Google cancelada antes da confirmação.')));
        } else if (err.type === 'popup_failed_to_open') {
          finish(() =>
            reject(
              new Error(
                'O navegador bloqueou a janela do Google. Permita pop-ups para este site e tente novamente.',
              ),
            ),
          );
        } else {
          finish(() =>
            reject(new Error('Não foi possível abrir a autorização do Google Drive.')),
          );
        }
      },
    });

    client.requestAccessToken({ prompt: 'select_account' });
  });

  const expiresInSec = Math.max(300, Number(tokenResp.expires_in) || 3600);
  memorySession = {
    accessToken: tokenResp.access_token!,
    email: null,
    displayName: null,
    connectedAt: new Date().toISOString(),
    expiresAt: Date.now() + (expiresInSec - 60) * 1000,
    source: 'google_gis',
  };
  return memorySession;
}

export async function disconnectGoogleDrive(): Promise<void> {
  const token = memorySession?.accessToken;
  memorySession = null;
  if (!token || typeof window === 'undefined') return;
  const revoke = (window as GoogleAccountsWindow).google?.accounts?.oauth2?.revoke;
  if (!revoke) return;
  await new Promise<void>(resolve => {
    try {
      revoke(token, () => resolve());
    } catch {
      resolve();
    }
  });
}
