export const SETTINGS_BATCH_SIZE = 5;
export const SETTINGS_AUTO_LOAD_CAP = 50;

export function mergeUniqueByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  getKey: (item: T) => string,
): T[] {
  if (existing.length === 0) return [...incoming];
  if (incoming.length === 0) return [...existing];
  const seen = new Set(existing.map(getKey));
  const merged = [...existing];
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function mergeUniqueById<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  return mergeUniqueByKey(existing, incoming, item => item.id);
}

export function upsertUniqueByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  getKey: (item: T) => string,
): T[] {
  if (existing.length === 0) return [...incoming];
  if (incoming.length === 0) return [...existing];
  const incomingByKey = new Map<string, T>();
  for (const item of incoming) {
    incomingByKey.set(getKey(item), item);
  }
  const seen = new Set<string>();
  const updated: T[] = [];
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      updated.push(item);
    }
  }
  for (const item of existing) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      updated.push(incomingByKey.get(key) ?? item);
    }
  }
  return updated;
}

export function shouldLoadMoreSettingsPages(params: {
  loadedCount: number;
  total: number;
  lastBatchSize: number;
  pageSize?: number;
  maxItems?: number;
}): boolean {
  const pageSize = params.pageSize ?? SETTINGS_BATCH_SIZE;
  if (params.lastBatchSize <= 0) return false;
  if (params.lastBatchSize < pageSize) return false;
  if (params.loadedCount >= params.total) return false;
  if (
    typeof params.maxItems === 'number' &&
    params.loadedCount >= params.maxItems
  ) {
    return false;
  }
  return true;
}

export function isNearScrollBottom(params: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  threshold?: number;
}): boolean {
  const threshold = params.threshold ?? 140;
  return params.scrollHeight - params.scrollTop - params.clientHeight <= threshold;
}

export function formatSettingsTotal(
  total: number,
  singular: string,
  plural: string,
): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  return `Total: ${safe === 1 ? `1 ${singular}` : `${safe} ${plural}`}`;
}
