import type { CashDashboard, CashSession } from '../../../shared/cash';

export const CASH_SESSIONS_BATCH_SIZE: 5 = 5;
export const CASH_SESSIONS_AUTO_LOAD_CAP = 50;
export const CASH_LIST_BATCH_SIZE = 5;
export const CASH_LIST_AUTO_LOAD_CAP = 50;

export function mergeItemsByKey<T>(
  existing: T[],
  incoming: T[],
  getKey: (item: T) => string,
): T[] {
  if (!incoming.length) return existing;
  if (!existing.length) {
    const seen = new Set<string>();
    const unique: T[] = [];
    for (const item of incoming) {
      const key = getKey(item);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(item);
      }
    }
    return unique;
  }
  const seen = new Set(existing.map(getKey));
  const merged = existing.slice();
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

export function mergeCashSessions(
  existing: CashSession[],
  incoming: CashSession[],
): CashSession[] {
  return mergeItemsByKey(existing, incoming, item => item.id);
}

export function shouldLoadMoreCashPages({
  loadedCount,
  total,
  lastBatchSize,
  pageSize = CASH_SESSIONS_BATCH_SIZE,
  maxItems,
}: {
  loadedCount: number;
  total: number;
  lastBatchSize: number;
  pageSize?: number;
  maxItems?: number;
}): boolean {
  if (lastBatchSize <= 0 || lastBatchSize < pageSize) return false;
  if (loadedCount >= total) return false;
  if (typeof maxItems === 'number' && loadedCount >= maxItems) return false;
  return true;
}

export type AccumulatedPage<TPage, TItem> = {
  firstPage: TPage;
  latestPage: TPage;
  items: TItem[];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
};

export async function collectPaginatedItems<TPage, TItem>({
  fetchPage,
  getItems,
  getTotal,
  getKey,
  pageSize = CASH_LIST_BATCH_SIZE,
  maxItems = CASH_LIST_AUTO_LOAD_CAP,
  signal,
  isFatalError,
  onProgress,
}: {
  fetchPage: (page: number, signal: AbortSignal) => Promise<TPage>;
  getItems: (page: TPage) => TItem[];
  getTotal: (page: TPage) => number;
  getKey: (item: TItem) => string;
  pageSize?: number;
  maxItems?: number;
  signal: AbortSignal;
  isFatalError?: (cause: unknown) => boolean;
  onProgress?: (state: AccumulatedPage<TPage, TItem>) => void;
}): Promise<AccumulatedPage<TPage, TItem>> {
  const firstPage = await fetchPage(1, signal);
  const firstItems = getItems(firstPage);
  let items = mergeItemsByKey([], firstItems, getKey);
  let total = getTotal(firstPage);
  let loadedPage = 1;
  let lastBatchSize = firstItems.length;
  let latestPage = firstPage;

  const makeState = (): AccumulatedPage<TPage, TItem> => ({
    firstPage,
    latestPage,
    items,
    total,
    loadedPage,
    lastBatchSize,
  });

  onProgress?.(makeState());

  while (
    !signal.aborted &&
    shouldLoadMoreCashPages({
      loadedCount: items.length,
      total,
      lastBatchSize,
      pageSize,
      maxItems,
    })
  ) {
    const nextPage = loadedPage + 1;
    try {
      const next = await fetchPage(nextPage, signal);
      if (signal.aborted) break;
      const incoming = getItems(next);
      const before = items.length;
      items = mergeItemsByKey(items, incoming, getKey);
      total = getTotal(next);
      loadedPage = nextPage;
      lastBatchSize = incoming.length;
      latestPage = next;
      onProgress?.(makeState());
      if (items.length === before) break;
    } catch (cause) {
      if (signal.aborted) throw cause;
      if (isFatalError?.(cause)) throw cause;
      break;
    }
  }

  return makeState();
}

export type AccumulatedCashDashboard = {
  dashboard: CashDashboard;
  loadedPage: number;
  lastBatchSize: number;
};

export async function collectCashDashboardPages({
  fetchPage,
  pageSize = CASH_SESSIONS_BATCH_SIZE,
  maxItems = CASH_SESSIONS_AUTO_LOAD_CAP,
  signal,
  isFatalError,
  onProgress,
}: {
  fetchPage: (page: number, signal: AbortSignal) => Promise<CashDashboard>;
  pageSize?: number;
  maxItems?: number;
  signal: AbortSignal;
  isFatalError?: (cause: unknown) => boolean;
  onProgress?: (state: AccumulatedCashDashboard) => void;
}): Promise<AccumulatedCashDashboard> {
  const result = await collectPaginatedItems({
    fetchPage,
    getItems: page => page.sessions,
    getTotal: page => page.total,
    getKey: session => session.id,
    pageSize,
    maxItems,
    signal,
    isFatalError,
    onProgress: onProgress
      ? state =>
          onProgress({
            dashboard: {
              ...state.latestPage,
              sessions: state.items,
              total: state.total,
              page: 1,
            },
            loadedPage: state.loadedPage,
            lastBatchSize: state.lastBatchSize,
          })
      : undefined,
  });

  return {
    dashboard: {
      ...result.latestPage,
      sessions: result.items,
      total: result.total,
      page: 1,
    },
    loadedPage: result.loadedPage,
    lastBatchSize: result.lastBatchSize,
  };
}

export function formatCashCount(
  total: number,
  singular: string,
  plural: string,
): string {
  const safe = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  if (safe === 1) return `Total: 1 ${singular}`;
  return `Total: ${safe} ${plural}`;
}

export function formatCashSessionsTotal(total: number): string {
  return formatCashCount(total, 'caixa', 'caixas');
}
