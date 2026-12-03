import { useCallback } from 'react';
import { useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import {
  buildForwardReturnState,
  defaultReturnLabelForPath,
  extractReturnStack,
  normalizeInternalPath,
  resolveReturnFromState,
  type NavigationPortal,
  type NavigationReturnEntry,
  type ResolvedNavigationReturn,
} from '../../../shared/navigationReturn';
import type { AccessContext } from '../../../shared/access';

export type OriginMeta = {
  label?: string;
  office_id?: string;
  request_id?: string;
  protocol?: string;
  document_id?: string;
  document_entry?: 'text' | 'review';
  customer_id?: string;
  charge_id?: string;
  session_id?: string;
  tab?: string;
  scope?: string;
  status?: string;
  query?: string;
  section?: string;
  search?: string;
  open_manual_payment?: boolean;
};

type CrossNavHop = {
  fromKey: string;
  fromIdx: number | null;
  toIdx: number | null;
  fromPathname: string;
  toPathname: string;
  target: NavigationReturnEntry;
};

type PendingOverlay = {
  pathname: string;
  patch: Record<string, unknown>;
};

const STORAGE_KEY = 'jn:nav-return:v1';
const HOPS_STORAGE_KEY = 'jn:nav-hops:v1';
const OVERLAY_STORAGE_KEY = 'jn:nav-overlay:v1';
const MAX_STORED_KEYS = 32;
const MAX_HISTORY_POP_DELTA = 10;

let crossHopTrailCache: CrossNavHop[] | null = null;
let pendingReturnOverlayCache: PendingOverlay | null = null;

function getCurrentHistoryIndex(): number | null {
  if (typeof window === 'undefined' || !window.history?.state) return null;
  const idx = (window.history.state as { idx?: unknown }).idx;
  return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 ? idx : null;
}

function readStorageMap(): Record<string, NavigationReturnEntry[]> {
  if (typeof window === 'undefined' || !window.sessionStorage) return {};
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, NavigationReturnEntry[]>;
  } catch {
    return {};
  }
}

function writeStorageMap(map: Record<string, NavigationReturnEntry[]>): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const keys = Object.keys(map);
    const trimmed =
      keys.length > MAX_STORED_KEYS
        ? Object.fromEntries(keys.slice(-MAX_STORED_KEYS).map(k => [k, map[k]]))
        : map;
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore sessionStorage quota errors safely; location.state still works.
  }
}

function readHopTrail(): CrossNavHop[] {
  if (crossHopTrailCache !== null) return crossHopTrailCache;
  if (typeof window === 'undefined' || !window.sessionStorage) {
    crossHopTrailCache = [];
    return crossHopTrailCache;
  }
  try {
    const raw = window.sessionStorage.getItem(HOPS_STORAGE_KEY);
    if (!raw) {
      crossHopTrailCache = [];
      return crossHopTrailCache;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      crossHopTrailCache = [];
      return crossHopTrailCache;
    }
    crossHopTrailCache = parsed.filter(
      (item): item is CrossNavHop =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as CrossNavHop).fromPathname === 'string' &&
        typeof (item as CrossNavHop).toPathname === 'string' &&
        Boolean((item as CrossNavHop).target),
    );
    return crossHopTrailCache;
  } catch {
    crossHopTrailCache = [];
    return crossHopTrailCache;
  }
}

function writeHopTrail(trail: CrossNavHop[]): void {
  const trimmed =
    trail.length > MAX_STORED_KEYS ? trail.slice(-MAX_STORED_KEYS) : [...trail];
  crossHopTrailCache = trimmed;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(HOPS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore sessionStorage quota errors safely.
  }
}

function pruneStaleHops(trail: CrossNavHop[], currentIdx: number | null): CrossNavHop[] {
  if (currentIdx === null) return trail;
  const pruned = trail.filter(
    hop => hop.toIdx === null || hop.toIdx <= currentIdx,
  );
  if (pruned.length !== trail.length) {
    writeHopTrail(pruned);
  }
  return pruned;
}

function writePendingOverlay(overlay: PendingOverlay | null): void {
  pendingReturnOverlayCache = overlay;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    if (!overlay) {
      window.sessionStorage.removeItem(OVERLAY_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(OVERLAY_STORAGE_KEY, JSON.stringify(overlay));
    }
  } catch {
    // Ignore sessionStorage quota errors safely.
  }
}

function readPendingOverlay(): PendingOverlay | null {
  if (pendingReturnOverlayCache !== null) return pendingReturnOverlayCache;
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(OVERLAY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as PendingOverlay).pathname === 'string' &&
      (parsed as PendingOverlay).patch &&
      typeof (parsed as PendingOverlay).patch === 'object'
    ) {
      pendingReturnOverlayCache = parsed as PendingOverlay;
      return pendingReturnOverlayCache;
    }
    return null;
  } catch {
    return null;
  }
}

export function rememberReturnStackForKey(
  locationKey: string | undefined,
  state: unknown,
  portal: NavigationPortal,
): void {
  const stack = extractReturnStack(state, portal);
  if (stack.length === 0) return;
  const idx = getCurrentHistoryIndex();
  if (!locationKey && idx === null) return;
  const map = readStorageMap();
  if (locationKey) {
    map[`${portal}:${locationKey}`] = stack;
  }
  if (idx !== null) {
    map[`${portal}:idx:${idx}`] = stack;
  }
  writeStorageMap(map);
}

export function clearReturnStackForKey(
  locationKey: string | undefined,
  portal: NavigationPortal,
): void {
  const idx = getCurrentHistoryIndex();
  if (!locationKey && idx === null) return;
  const map = readStorageMap();
  let changed = false;
  if (locationKey) {
    const composite = `${portal}:${locationKey}`;
    if (Object.hasOwn(map, composite)) {
      delete map[composite];
      changed = true;
    }
  }
  if (idx !== null) {
    const idxKey = `${portal}:idx:${idx}`;
    if (Object.hasOwn(map, idxKey)) {
      delete map[idxKey];
      changed = true;
    }
  }
  if (changed) writeStorageMap(map);
}

export function readReturnStackForKey(
  locationKey: string | undefined,
  portal: NavigationPortal,
): NavigationReturnEntry[] {
  const map = readStorageMap();
  if (locationKey) {
    const byKey = map[`${portal}:${locationKey}`];
    if (Array.isArray(byKey) && byKey.length > 0) return byKey;
  }
  const idx = getCurrentHistoryIndex();
  if (idx !== null) {
    const byIdx = map[`${portal}:idx:${idx}`];
    if (Array.isArray(byIdx) && byIdx.length > 0) return byIdx;
  }
  return [];
}

export function resolveEffectiveReturnTarget(
  locationKey: string | undefined,
  locationState: unknown,
  portal: NavigationPortal,
  contexts: AccessContext[],
  currentPathname: string,
  currentEntityId?: string,
): ResolvedNavigationReturn | null {
  const liveState = readLiveRouterState(locationState);
  const direct = resolveReturnFromState(
    liveState,
    portal,
    contexts,
    currentPathname,
    currentEntityId,
  );
  if (direct) return direct;

  const mirrored = readReturnStackForKey(locationKey, portal);
  if (mirrored.length === 0) return null;
  return resolveReturnFromState(
    { return_stack: mirrored },
    portal,
    contexts,
    currentPathname,
    currentEntityId,
  );
}

export function recordCrossNavigationHop(
  fromKey: string,
  fromPathname: string,
  toPathname: string,
  originEntry: NavigationReturnEntry,
): void {
  const normFrom = normalizeInternalPath(fromPathname);
  const normTo = normalizeInternalPath(toPathname);
  if (normFrom === normTo) return;
  const currentIdx = getCurrentHistoryIndex();
  const baseTrail = pruneStaleHops(readHopTrail(), currentIdx);
  const nextTrail = [
    ...baseTrail,
    {
      fromKey,
      fromIdx: currentIdx,
      toIdx: currentIdx !== null ? currentIdx + 1 : null,
      fromPathname: normFrom,
      toPathname: normTo,
      target: originEntry,
    },
  ];
  writeHopTrail(nextTrail);
}

export function consumePendingReturnPatch(
  pathname: string,
): Record<string, unknown> | null {
  const overlay = readPendingOverlay();
  if (!overlay) return null;
  if (normalizeInternalPath(pathname) !== overlay.pathname) {
    return null;
  }
  writePendingOverlay(null);
  return overlay.patch;
}

export function mergeReturnState(
  pathname: string,
  locationState: unknown,
): Record<string, unknown> {
  const base =
    locationState && typeof locationState === 'object' && !Array.isArray(locationState)
      ? (locationState as Record<string, unknown>)
      : {};
  const patch = consumePendingReturnPatch(pathname);
  return patch ? { ...base, ...patch } : base;
}

export function clearCrossNavigationTrail(): void {
  writeHopTrail([]);
  writePendingOverlay(null);
}

export function buildReturnEntryFromMeta(
  currentPathname: string,
  originMeta: OriginMeta,
): NavigationReturnEntry {
  const pathname = normalizeInternalPath(currentPathname);
  return {
    pathname,
    label: originMeta.label ?? defaultReturnLabelForPath(pathname, originMeta),
    ...(originMeta.office_id ? { office_id: originMeta.office_id } : {}),
    ...(originMeta.request_id ? { request_id: originMeta.request_id } : {}),
    ...(originMeta.protocol ? { protocol: originMeta.protocol } : {}),
    ...(originMeta.document_id ? { document_id: originMeta.document_id } : {}),
    ...(originMeta.document_entry ? { document_entry: originMeta.document_entry } : {}),
    ...(originMeta.customer_id ? { customer_id: originMeta.customer_id } : {}),
    ...(originMeta.charge_id ? { charge_id: originMeta.charge_id } : {}),
    ...(originMeta.session_id ? { session_id: originMeta.session_id } : {}),
    ...(originMeta.tab ? { tab: originMeta.tab } : {}),
    ...(originMeta.scope ? { scope: originMeta.scope } : {}),
    ...(originMeta.status ? { status: originMeta.status } : {}),
    ...(originMeta.query ? { query: originMeta.query } : {}),
    ...(originMeta.section ? { section: originMeta.section } : {}),
    ...(originMeta.search ? { search: originMeta.search } : {}),
    ...(originMeta.open_manual_payment ? { open_manual_payment: true } : {}),
  };
}

export function createForwardReturnState(
  currentPathname: string,
  currentLocationState: unknown,
  originMeta: OriginMeta,
  targetState: Record<string, unknown> | undefined,
  portal: NavigationPortal,
  targetPathname?: string,
): Record<string, unknown> {
  const entry = buildReturnEntryFromMeta(currentPathname, originMeta);
  return buildForwardReturnState(
    entry,
    targetState,
    currentLocationState,
    portal,
    targetPathname,
  );
}

/**
 * Navigates back to a resolved return target without trapping browser history.
 * - When a recorded cross-module hop leads back to the exact origin entry,
 *   computes the exact negative history delta (e.g. -1 or -N) and pops browser
 *   history via navigate(delta), storing a pending overlay so the origin screen
 *   restores its exact record, tab, and filters and refreshes live data.
 * - When no matching backward hop exists (e.g., direct entry or cleared stack),
 *   navigates to the target with { replace: true } so the destination module is
 *   replaced instead of creating a browser Back ping-pong loop.
 */
export function navigateToReturnTarget(
  navigate: NavigateFunction,
  currentPathname: string,
  returnTarget: ResolvedNavigationReturn,
): void {
  const normCurrent = normalizeInternalPath(currentPathname);
  const normTarget = normalizeInternalPath(returnTarget.target.pathname);
  const currentIdx = getCurrentHistoryIndex();
  const trail = pruneStaleHops(readHopTrail(), currentIdx);

  let matchedHopIndex = -1;
  for (let i = trail.length - 1; i >= 0; i -= 1) {
    const hop = trail[i];
    if (hop.toPathname === normCurrent && hop.fromPathname === normTarget) {
      matchedHopIndex = i;
      break;
    }
  }

  if (
    matchedHopIndex >= 0 &&
    typeof window !== 'undefined' &&
    window.history.length > 1
  ) {
    const hop = trail[matchedHopIndex];
    let delta: number | null = null;
    if (
      typeof hop.fromIdx === 'number' &&
      typeof currentIdx === 'number' &&
      currentIdx > hop.fromIdx
    ) {
      const candidateDelta = hop.fromIdx - currentIdx;
      if (candidateDelta < 0 && candidateDelta >= -MAX_HISTORY_POP_DELTA) {
        delta = candidateDelta;
      }
    } else if (matchedHopIndex === trail.length - 1 && currentIdx === null) {
      delta = -1;
    }

    if (delta !== null) {
      writeHopTrail(trail.slice(0, matchedHopIndex));
      writePendingOverlay({
        pathname: normTarget,
        patch: returnTarget.location_state,
      });
      navigate(delta);
      return;
    }
  }

  const pruneIndex = trail.findIndex(h => h.fromPathname === normTarget);
  if (pruneIndex >= 0) {
    writeHopTrail(trail.slice(0, pruneIndex));
  }

  const dest = `${returnTarget.target.pathname}${returnTarget.target.search ?? ''}`;
  navigate(dest, { state: returnTarget.location_state, replace: true });
}

export function readLiveRouterState(fallback: unknown): Record<string, unknown> {
  if (typeof window !== 'undefined' && window.history?.state) {
    const usr = (window.history.state as { usr?: unknown }).usr;
    if (usr && typeof usr === 'object' && !Array.isArray(usr)) {
      return usr as Record<string, unknown>;
    }
  }
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) {
    return fallback as Record<string, unknown>;
  }
  return {};
}

export function extractOriginFromLocationState(
  locationState: unknown,
  fallbackOffice?: string,
  search?: string,
): OriginMeta {
  const s = readLiveRouterState(locationState);
  const str = (key: string) =>
    typeof s[key] === 'string' && (s[key] as string).trim()
      ? (s[key] as string)
      : undefined;
  const office_id = str('office_id') ?? fallbackOffice;
  const request_id = str('request_id');
  const protocol = str('protocol');
  const document_id = str('document_id');
  const document_entry =
    s.document_entry === 'review' || s.document_entry === 'text'
      ? s.document_entry
      : undefined;
  const customer_id = str('customer_id');
  const charge_id = str('charge_id');
  const session_id = str('session_id');
  const tab = str('tab');
  const scope = str('scope');
  const status = str('status');
  const query = str('query');
  const section = str('section');
  return {
    ...(office_id ? { office_id } : {}),
    ...(request_id ? { request_id } : {}),
    ...(protocol ? { protocol } : {}),
    ...(document_id ? { document_id } : {}),
    ...(document_entry ? { document_entry } : {}),
    ...(customer_id ? { customer_id } : {}),
    ...(charge_id ? { charge_id } : {}),
    ...(session_id ? { session_id } : {}),
    ...(tab ? { tab } : {}),
    ...(scope ? { scope } : {}),
    ...(status ? { status } : {}),
    ...(query ? { query } : {}),
    ...(section ? { section } : {}),
    ...(search ? { search } : {}),
  };
}

export function useCrossNavigation(portal: NavigationPortal = 'team') {
  const location = useLocation();
  const navigate = useNavigate();

  const forwardState = useCallback(
    (
      originMeta: OriginMeta,
      targetState?: Record<string, unknown>,
      targetPathname?: string,
    ) => {
      const baseState = readLiveRouterState(location.state);
      const mirrored = readReturnStackForKey(location.key, portal);
      const effectiveState =
        extractReturnStack(baseState, portal).length > 0
          ? baseState
          : mirrored.length > 0
            ? { ...baseState, return_stack: mirrored }
            : baseState;

      return createForwardReturnState(
        location.pathname,
        effectiveState,
        originMeta,
        targetState,
        portal,
        targetPathname,
      );
    },
    [location.key, location.pathname, location.state, portal],
  );

  const navigateForward = useCallback(
    (
      to: string,
      originMeta: OriginMeta,
      targetState?: Record<string, unknown>,
    ) => {
      const targetPathname = to.split('?')[0];
      const originEntry = buildReturnEntryFromMeta(location.pathname, originMeta);
      const nextState = forwardState(originMeta, targetState, targetPathname);
      recordCrossNavigationHop(location.key, location.pathname, targetPathname, originEntry);
      navigate(to, { state: nextState });
    },
    [forwardState, location.key, location.pathname, navigate],
  );

  const syncCurrentState = useCallback(
    (patch: Record<string, unknown>) => {
      const existing = readLiveRouterState(location.state);
      const mirrored = readReturnStackForKey(location.key, portal);
      let changed = false;
      const next: Record<string, unknown> = { ...existing };

      if (!Array.isArray(next.return_stack) && mirrored.length > 0) {
        next.return_stack = mirrored;
        changed = true;
      }

      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) {
          if (Object.hasOwn(next, key)) {
            delete next[key];
            changed = true;
          }
        } else if (next[key] !== value) {
          next[key] = value;
          changed = true;
        }
      }
      if (!changed) return;
      rememberReturnStackForKey(location.key, next, portal);
      navigate(`${location.pathname}${location.search}`, {
        replace: true,
        state: next,
      });
    },
    [location.key, location.pathname, location.search, location.state, navigate, portal],
  );

  return { forwardState, navigateForward, syncCurrentState, location, navigate };
}
