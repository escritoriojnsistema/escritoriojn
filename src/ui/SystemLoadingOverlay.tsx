import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { normalizePathname } from '../app/routes';
import { useAuth } from '../features/auth/AuthProvider';
import { AnimatedBrandEmblem } from './AnimatedBrandEmblem';
import { isOperationalScreenPath, loadingCoordinator } from './loadingCoordinator';
import './systemLoading.css';

/**
 * Fallback element for React `<Suspense>` boundaries and auth-loading gates.
 * Holds a `'route'` token in the unified loadingCoordinator while mounted so
 * chunk downloads and session checks seamlessly display the blurred Caduceus overlay.
 */
export function RouteLoadingFallback({ label = 'Carregando tela...' }: { label?: string }) {
  useLayoutEffect(() => loadingCoordinator.begin('route', label), [label]);
  return null;
}

/**
 * Global blurred loading overlay with the animated Golden Caduceus emblem.
 *
 * Uses `useLayoutEffect` on route changes so the blurred overlay paints on frame 0
 * (before any unhydrated/stale screen can flash) and stays continuously visible
 * until all foreground database queries finish and commit to the DOM.
 */
export function SystemLoadingOverlay() {
  const { pathname } = useLocation();
  const auth = useAuth();
  const normalized = normalizePathname(pathname);
  const isPrivateRoute = isOperationalScreenPath(normalized);
  const previousPath = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!isPrivateRoute) {
      previousPath.current = normalized;
      return;
    }
    if (previousPath.current !== normalized) {
      previousPath.current = normalized;
      loadingCoordinator.beginRouteTransition(normalized, 'Atualizando dados...');
    }
  }, [isPrivateRoute, normalized]);

  useEffect(() => {
    if (!isPrivateRoute || auth.status !== 'loading') return;
    return loadingCoordinator.begin('auth', 'Validando acesso...');
  }, [isPrivateRoute, auth.status]);

  const state = useSyncExternalStore(
    loadingCoordinator.subscribe,
    loadingCoordinator.getSnapshot,
    loadingCoordinator.getSnapshot,
  );

  if (!state.visible) return null;

  return (
    <div
      className={`jn-loading-overlay${state.exiting ? ' is-exiting' : ''}`}
      role="status"
      aria-live="polite"
      aria-busy={!state.exiting}
      data-loading-kind={state.kind}
    >
      <div className="jn-loading-stage">
        <div className="jn-loading-halo">
          <AnimatedBrandEmblem size={102} />
        </div>
        <div className="jn-loading-caption">
          <span className="jn-loading-brand">Escritório JN</span>
          <p className="jn-loading-label">{state.label}</p>
        </div>
      </div>
    </div>
  );
}
