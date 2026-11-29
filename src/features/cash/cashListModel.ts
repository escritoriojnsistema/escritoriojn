import type { CashDashboard, CashSession } from '../../../shared/cash';

export const CASH_SESSIONS_BATCH_SIZE: 5 = 5;
export const CASH_SESSIONS_AUTO_LOAD_CAP = 50;

export function mergeCashSessions(
  existing: CashSession[],
  incoming: CashSession[],
): CashSession[] {
  if (!incoming.length) return existing;
  if (!existing.length) return incoming.slice();
  const seen = new Set(existing.map(item => item.id));
  const merged = existing.slice();
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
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
  const first = await fetchPage(1, signal);
  let sessions = mergeCashSessions([], first.sessions);
  let total = first.total;
  let loadedPage = 1;
  let lastBatchSize = first.sessions.length;
  let latest = first;

  const makeState = (): AccumulatedCashDashboard => ({
    dashboard: {
      ...latest,
      sessions,
      total,
      page: 1,
    },
    loadedPage,
    lastBatchSize,
  });

  onProgress?.(makeState());

  while (
    !signal.aborted &&
    shouldLoadMoreCashPages({
      loadedCount: sessions.length,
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
      const before = sessions.length;
      sessions = mergeCashSessions(sessions, next.sessions);
      total = next.total;
      loadedPage = nextPage;
      lastBatchSize = next.sessions.length;
      latest = next;
      onProgress?.(makeState());
      if (sessions.length === before) break;
    } catch (cause) {
      if (signal.aborted) throw cause;
      if (isFatalError?.(cause)) throw cause;
      break;
    }
  }

  return makeState();
}

export function formatCashSessionsTotal(total: number): string {
  const safe = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  if (safe === 1) return 'Total: 1 caixa';
  return `Total: ${safe} caixas`;
}
