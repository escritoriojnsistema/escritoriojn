import { normalizePathname, paths, portalForPath } from '../app/routes';

/**
 * Unified Loading & Database Hydration Coordinator for Escritório JN.
 *
 * Coordinates three synchronous/asynchronous loading phases so screens never
 * flash unhydrated or stale UI before database data arrives:
 *   1. `auth`  — login, callback verification, and initial `/api/auth/context`.
 *   2. `route` — lazy screen chunk downloads (`Suspense`) + route-to-effect settle bridge.
 *   3. `data`  — foreground API/Supabase database queries, refreshes, and mutations.
 *
 * Silent background heartbeats (activity, notification badge polling, presence
 * heartbeats, public privacy notices) are excluded so they never interrupt work.
 */

export type LoadingKind = 'auth' | 'route' | 'data';

export interface LoadingSnapshot {
  /** Whether the blurred animated overlay should be rendered and visible. */
  visible: boolean;
  /** True while actively fading out after work finished. */
  exiting: boolean;
  /** Highest-priority active phase driving the contextual label. */
  kind: LoadingKind;
  /** User-facing Portuguese label displayed beneath the animated emblem. */
  label: string;
  /** Count of currently active foreground tokens. */
  activeCount: number;
}

export interface ScreenTimingRecord {
  pathname: string;
  startedAt: number;
  routeReadyAt: number | null;
  dbReadyAt: number | null;
  routeOpenMs: number | null;
  dbSyncMs: number | null;
  totalReadyMs: number | null;
  requestCount: number;
}

export interface CoordinatorOptions {
  /** Window holding the overlay across route mount -> useEffect DB fetch launch. */
  routeSettleMs?: number;
  /** Maximum time the initial screen hydration may keep data requests foregrounded. */
  hydrationMaxMs?: number;
  /** Quiet window after the last initial query so chained queries stay foregrounded. */
  hydrationSettleMs?: number;
  /** Brief grace period after activeCount hits 0 so chained DB fetches never flicker. */
  releaseGraceMs?: number;
  /** Minimum visible duration once shown to prevent jarring strobe blinks. */
  minVisibleMs?: number;
  /** Fade-out animation duration before unmounting the overlay DOM. */
  exitDurationMs?: number;
  /** Clock function (injectable for deterministic unit tests). */
  now?: () => number;
  /** Timer scheduler (injectable for deterministic unit tests). */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  /** Timer canceller (injectable for deterministic unit tests). */
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

interface ActiveToken {
  id: number;
  kind: LoadingKind;
  label?: string;
  startedAt: number;
  /** Only tokens created during the initial screen hydration drive the overlay. */
  show: boolean;
}

const SILENT_PATH_PATTERNS: readonly RegExp[] = [
  /^\/api\/auth\/activity(?:\?|$)/,
  /^\/api\/auth\/team-login-guidance(?:\?|$)/,
  /^\/api\/notifications\/summary(?:\?|$)/,
  /^\/api\/notifications\/read(?:\?|$)/,
  /^\/api\/document-commercial\/presence(?:\/update)?(?:\?|$)/,
  /^\/api\/privacy\/(?:public|copyright-public)(?:\?|$)/,
];

const DEFAULT_LABELS: Record<LoadingKind, string> = {
  auth: 'Validando acesso...',
  route: 'Carregando tela...',
  data: 'Atualizando dados...',
};

const KIND_PRIORITY: Record<LoadingKind, number> = {
  auth: 3,
  data: 2,
  route: 1,
};

const PUBLIC_PORTAL_PATHS = new Set<string>([paths.team, paths.client, paths.signup]);

/**
 * Returns true if the pathname belongs to an authenticated/operational screen
 * that requires route-to-database hydration bridging.
 */
export function isOperationalScreenPath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  if (PUBLIC_PORTAL_PATHS.has(normalized)) return false;
  if (normalized === paths.authenticated || normalized === paths.invitation) return true;
  return portalForPath(normalized) !== undefined;
}

/**
 * Returns true if the request path is a silent background heartbeat or
 * lightweight public notice that should never show the fullscreen overlay.
 */
export function isSilentBackgroundRequest(path: string): boolean {
  const normalized = path.trim();
  return SILENT_PATH_PATTERNS.some(pattern => pattern.test(normalized));
}

export function createLoadingCoordinator(options: CoordinatorOptions = {}) {
  const routeSettleMs = options.routeSettleMs ?? 160;
  const hydrationMaxMs = options.hydrationMaxMs ?? 4_000;
  const hydrationSettleMs = options.hydrationSettleMs ?? 250;
  const releaseGraceMs = options.releaseGraceMs ?? 90;
  const minVisibleMs = options.minVisibleMs ?? 260;
  const exitDurationMs = options.exitDurationMs ?? 200;
  const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? (id => clearTimeout(id));

  let nextId = 1;
  const active = new Map<number, ActiveToken>();
  const listeners = new Set<() => void>();

  let visible = false;
  let exiting = false;
  let shownAt = 0;
  let lastKind: LoadingKind = 'data';
  let lastLabel: string = DEFAULT_LABELS.data;

  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let routeLatchTimer: ReturnType<typeof setTimeout> | null = null;
  let routeLatchToken: number | null = null;

  // The blurred overlay is only shown while a screen is being opened and its
  // first database queries are hydrating. Any later request (user action,
  // refresh, notification heartbeat, in-screen panel) stays silent so screens
  // never start "loading by themselves" after they are already loaded.
  let hydrating = false;
  let hydrationDataSeen = false;
  let hydrationTimer: ReturnType<typeof setTimeout> | null = null;
  let hydrationSettleTimer: ReturnType<typeof setTimeout> | null = null;

  // Per-route screen opening & DB hydration timings (in-memory only, bounded to 40 entries)
  const timings: ScreenTimingRecord[] = [];
  let currentRouteTiming: ScreenTimingRecord | null = null;

  let snapshot: LoadingSnapshot = {
    visible: false,
    exiting: false,
    kind: 'data',
    label: DEFAULT_LABELS.data,
    activeCount: 0,
  };

  function showingCount(): number {
    let count = 0;
    for (const token of active.values()) if (token.show) count += 1;
    return count;
  }

  function showingDataCount(): number {
    let count = 0;
    for (const token of active.values()) {
      if (token.show && token.kind === 'data') count += 1;
    }
    return count;
  }

  function startHydration() {
    hydrating = true;
    hydrationDataSeen = false;
    if (hydrationSettleTimer !== null) {
      clearTimer(hydrationSettleTimer);
      hydrationSettleTimer = null;
    }
    if (hydrationTimer !== null) clearTimer(hydrationTimer);
    hydrationTimer = setTimer(() => {
      hydrationTimer = null;
      hydrating = false;
    }, hydrationMaxMs);
  }

  function scheduleHydrationEnd() {
    if (hydrationSettleTimer !== null) clearTimer(hydrationSettleTimer);
    hydrationSettleTimer = setTimer(() => {
      hydrationSettleTimer = null;
      endHydration();
    }, hydrationSettleMs);
  }

  function endHydration() {
    hydrating = false;
    hydrationDataSeen = false;
    if (hydrationTimer !== null) {
      clearTimer(hydrationTimer);
      hydrationTimer = null;
    }
    if (hydrationSettleTimer !== null) {
      clearTimer(hydrationSettleTimer);
      hydrationSettleTimer = null;
    }
  }

  function resolvePriority(): { kind: LoadingKind; label: string } {
    let best: ActiveToken | null = null;
    for (const token of active.values()) {
      if (!token.show) continue;
      if (!best || KIND_PRIORITY[token.kind] >= KIND_PRIORITY[best.kind]) {
        best = token;
      }
    }
    if (!best) return { kind: lastKind, label: lastLabel };
    return {
      kind: best.kind,
      label: best.label ?? DEFAULT_LABELS[best.kind],
    };
  }

  function emit() {
    const resolved = resolvePriority();
    const count = showingCount();
    if (count > 0) {
      lastKind = resolved.kind;
      lastLabel = resolved.label;
    }
    const next: LoadingSnapshot = {
      visible,
      exiting,
      kind: lastKind,
      label: lastLabel,
      activeCount: count,
    };
    if (
      snapshot.visible === next.visible &&
      snapshot.exiting === next.exiting &&
      snapshot.kind === next.kind &&
      snapshot.label === next.label &&
      snapshot.activeCount === next.activeCount
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function cancelPendingRelease() {
    if (releaseTimer !== null) {
      clearTimer(releaseTimer);
      releaseTimer = null;
    }
    if (exitTimer !== null) {
      clearTimer(exitTimer);
      exitTimer = null;
    }
  }

  function finalizeRouteTiming() {
    if (!currentRouteTiming || currentRouteTiming.dbReadyAt !== null) return;
    const doneAt = now();
    currentRouteTiming.dbReadyAt = doneAt;
    if (currentRouteTiming.routeReadyAt === null) {
      currentRouteTiming.routeReadyAt = doneAt;
      currentRouteTiming.routeOpenMs = Math.max(0, Math.round(doneAt - currentRouteTiming.startedAt));
    }
    currentRouteTiming.dbSyncMs = Math.max(
      0,
      Math.round(doneAt - (currentRouteTiming.routeReadyAt ?? currentRouteTiming.startedAt)),
    );
    currentRouteTiming.totalReadyMs = Math.max(0, Math.round(doneAt - currentRouteTiming.startedAt));
  }

  function scheduleHide() {
    cancelPendingRelease();
    if (!visible) return;
    const elapsed = now() - shownAt;
    const remainingMin = Math.max(0, minVisibleMs - elapsed);
    const delay = Math.max(releaseGraceMs, remainingMin);

    releaseTimer = setTimer(() => {
      releaseTimer = null;
      if (showingCount() > 0) return;
      finalizeRouteTiming();
      exiting = true;
      emit();

      exitTimer = setTimer(() => {
        exitTimer = null;
        if (showingCount() > 0) return;
        visible = false;
        exiting = false;
        emit();
      }, exitDurationMs);
    }, delay);
  }

  function begin(kind: LoadingKind, label?: string): () => void {
    const id = nextId++;
    const startedAt = now();
    // `auth`/`route` always drive the overlay; `data` only during the initial
    // hydration of a freshly opened screen.
    const show = kind !== 'data' || hydrating;
    if (kind === 'data' && hydrating) {
      hydrationDataSeen = true;
      if (hydrationSettleTimer !== null) {
        clearTimer(hydrationSettleTimer);
        hydrationSettleTimer = null;
      }
    }
    active.set(id, { id, kind, label, startedAt, show });

    if (kind === 'data' && currentRouteTiming && currentRouteTiming.dbReadyAt === null) {
      currentRouteTiming.requestCount += 1;
      if (currentRouteTiming.routeReadyAt === null) {
        currentRouteTiming.routeReadyAt = startedAt;
        currentRouteTiming.routeOpenMs = Math.max(0, Math.round(startedAt - currentRouteTiming.startedAt));
      }
    }

    if (show) {
      cancelPendingRelease();
      if (!visible) {
        visible = true;
        exiting = false;
        shownAt = startedAt;
      } else if (exiting) {
        exiting = false;
      }
    }
    emit();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      active.delete(id);
      if (hydrating && hydrationDataSeen && showingDataCount() === 0) {
        scheduleHydrationEnd();
      }
      if (showingCount() === 0) {
        scheduleHide();
      }
      emit();
    };
  }

  function openRouteLatch(label: string, onSettled?: () => void) {
    if (routeLatchTimer !== null) {
      clearTimer(routeLatchTimer);
      routeLatchTimer = null;
    }
    if (routeLatchToken !== null) {
      active.delete(routeLatchToken);
      routeLatchToken = null;
    }

    const startedAt = now();
    const id = nextId++;
    routeLatchToken = id;
    active.set(id, { id, kind: 'route', label, startedAt, show: true });
    cancelPendingRelease();
    if (!visible) {
      visible = true;
      exiting = false;
      shownAt = startedAt;
    } else if (exiting) {
      exiting = false;
    }
    emit();

    routeLatchTimer = setTimer(() => {
      routeLatchTimer = null;
      if (routeLatchToken === id) {
        routeLatchToken = null;
        active.delete(id);
        // No foreground query was launched while the screen mounted: stop
        // hydrating so a later click/refresh never opens the fullscreen overlay.
        if (!hydrationDataSeen) endHydration();
        onSettled?.();
        if (showingCount() === 0) {
          scheduleHide();
        }
        emit();
      }
    }, routeSettleMs);
  }

  function beginRouteTransition(pathname: string, label = 'Carregando tela...'): void {
    const startedAt = now();
    const record: ScreenTimingRecord = {
      pathname,
      startedAt,
      routeReadyAt: null,
      dbReadyAt: null,
      routeOpenMs: null,
      dbSyncMs: null,
      totalReadyMs: null,
      requestCount: 0,
    };
    currentRouteTiming = record;
    timings.push(record);
    if (timings.length > 40) timings.shift();

    startHydration();
    openRouteLatch(label, () => {
      if (currentRouteTiming === record && record.routeReadyAt === null) {
        record.routeReadyAt = now();
        record.routeOpenMs = Math.max(0, Math.round(record.routeReadyAt - record.startedAt));
      }
    });
  }

  /**
   * Marks the start of a new screen inside the same route (for example opening
   * one request, then its create/edit sub-view). Only the queries launched while
   * this screen hydrates keep the fullscreen overlay; everything after it is
   * silent so the opened screen remains fully interactive.
   */
  function beginScreen(label = 'Carregando tela...'): void {
    startHydration();
    openRouteLatch(label);
  }

  async function track<T>(kind: LoadingKind, work: () => Promise<T>, label?: string): Promise<T> {
    const end = begin(kind, label);
    try {
      return await work();
    } finally {
      end();
    }
  }

  async function trackFetch<T>(path: string, work: () => Promise<T>, label?: string): Promise<T> {
    if (isSilentBackgroundRequest(path)) {
      return work();
    }
    return track('data', work, label);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot(): LoadingSnapshot {
    return snapshot;
  }

  function getScreenTimings(): readonly ScreenTimingRecord[] {
    return timings;
  }

  function reset() {
    cancelPendingRelease();
    if (routeLatchTimer !== null) {
      clearTimer(routeLatchTimer);
      routeLatchTimer = null;
    }
    routeLatchToken = null;
    endHydration();
    active.clear();
    visible = false;
    exiting = false;
    currentRouteTiming = null;
    timings.length = 0;
    emit();
  }

  return {
    begin,
    beginRouteTransition,
    beginScreen,
    track,
    trackFetch,
    subscribe,
    getSnapshot,
    getScreenTimings,
    reset,
  };
}

export const loadingCoordinator = createLoadingCoordinator();
