import type { AccountNotice, AccountNotices } from '../../../shared/notifications';

export const NOTIFICATIONS_BATCH_SIZE = 5 as const;
export const NOTIFICATIONS_AUTO_LOAD_CAP = 50;

export type AccumulatedNotices = AccountNotices & {
  loaded_page: number;
  has_more: boolean;
};

export function formatNotificationsTotal(total: number): string {
  const safe = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  return `Total: ${safe} ${safe === 1 ? 'notificação' : 'notificações'}`;
}

export function mergeNotices(
  existing: AccountNotice[],
  incoming: AccountNotice[],
): AccountNotice[] {
  if (!existing.length) return [...incoming];
  const seen = new Set(existing.map(item => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export function shouldLoadMoreNotices(
  loadedCount: number,
  total: number,
  cap = NOTIFICATIONS_AUTO_LOAD_CAP,
): boolean {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const safeLoaded = Number.isFinite(loadedCount) && loadedCount > 0 ? Math.floor(loadedCount) : 0;
  return safeLoaded < safeTotal && safeLoaded < cap;
}

export async function collectNotificationPages(
  fetchPage: (page: number, size: 3 | 5, signal?: AbortSignal) => Promise<AccountNotices>,
  signal?: AbortSignal,
  options?: {
    batchSize?: 3 | 5;
    cap?: number;
    isFatalError?: (cause: unknown) => boolean;
  },
): Promise<AccumulatedNotices> {
  const batchSize = options?.batchSize ?? NOTIFICATIONS_BATCH_SIZE;
  const cap = options?.cap ?? NOTIFICATIONS_AUTO_LOAD_CAP;
  const isFatal = options?.isFatalError ?? (() => false);

  const first = await fetchPage(1, batchSize, signal);
  let items = mergeNotices([], first.items);
  let loadedPage = 1;
  let total = first.total;
  let unread = first.unread;

  const maxPages = Math.max(1, Math.ceil(Math.min(total, cap) / batchSize));
  while (loadedPage < maxPages && shouldLoadMoreNotices(items.length, total, cap)) {
    if (signal?.aborted) break;
    const nextPage = loadedPage + 1;
    try {
      const next = await fetchPage(nextPage, batchSize, signal);
      total = next.total;
      unread = next.unread;
      const before = items.length;
      items = mergeNotices(items, next.items);
      loadedPage = nextPage;
      if (next.items.length < batchSize || items.length === before) break;
    } catch (cause) {
      if (signal?.aborted || isFatal(cause)) throw cause;
      break;
    }
  }

  return {
    ...first,
    items,
    total,
    unread,
    page: 1,
    page_size: batchSize,
    loaded_page: loadedPage,
    has_more: items.length < total,
  };
}
