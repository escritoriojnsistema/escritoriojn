import { serviceMoney, type ServiceSummary } from '../../../shared/services';

export const SERVICES_BATCH_SIZE = 5;
export const SERVICES_AUTO_LOAD_CAP = 50;
export const SERVICE_VERSIONS_PAGE_SIZE = 3;
export const CHECKLIST_REQUESTS_BATCH_SIZE = 5;
export const CHECKLIST_ATTACHMENTS_PAGE_SIZE = 3;

function safeCount(total: number): number {
  return Number.isFinite(total) ? Math.max(0, Math.floor(total)) : 0;
}

export function formatServicesTotal(total: number): string {
  const safe = safeCount(total);
  return `Total: ${safe === 1 ? '1 serviço' : `${safe} serviços`}`;
}

export function formatVersionCount(total: number): string {
  const safe = safeCount(total);
  return safe === 1 ? '1 versão registrada' : `${safe} versões registradas`;
}

export function formatTemplateCount(total: number): string {
  const safe = safeCount(total);
  return safe === 1 ? '1 modelo aprovado' : `${safe} modelos aprovados`;
}

export function formatChecklistRequestsTotal(total: number): string {
  const safe = safeCount(total);
  return `Total: ${safe === 1 ? '1 solicitação' : `${safe} solicitações`}`;
}

export function formatChecklistEntriesTotal(total: number): string {
  const safe = safeCount(total);
  return `Total: ${safe === 1 ? '1 item' : `${safe} itens`}`;
}

export function formatServiceMeta(
  service: Pick<
    ServiceSummary,
    | 'category'
    | 'category_name'
    | 'category_parent_name'
    | 'price_cents'
    | 'unit'
    | 'version'
    | 'effective_from'
  >,
  nowMs: number = Date.now(),
): string {
  const categoryPath = [
    service.category_parent_name,
    service.category_name ?? service.category,
  ]
    .map(part => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' › ');

  const pricePart = `${serviceMoney(service.price_cents)}/${service.unit}`;
  const versionPart = `v${service.version}`;
  const effectiveAt = Date.parse(service.effective_from);
  const scheduled = Number.isFinite(effectiveAt) && effectiveAt > nowMs;

  const parts = [categoryPath, pricePart, versionPart].filter(Boolean);
  if (scheduled) parts.push('agendado');
  return parts.join(' · ');
}

export function mergeByKey<T>(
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

export function mergeServicePages<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  return mergeByKey(existing, incoming, item => item.id);
}

export function shouldLoadMoreServicePages(params: {
  loadedCount: number;
  total: number;
  lastBatchSize: number;
  pageSize?: number;
  maxItems?: number;
}): boolean {
  const pageSize = params.pageSize ?? SERVICES_BATCH_SIZE;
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

export type CollectedPagesResult<TPage, TItem> = {
  items: TItem[];
  total: number;
  loadedPage: number;
  lastBatchSize: number;
  firstPage: TPage;
};

export async function collectPaginatedItems<TPage, TItem>(params: {
  fetchPage: (page: number, signal?: AbortSignal) => Promise<TPage>;
  getItems: (page: TPage) => readonly TItem[];
  getTotal: (page: TPage) => number;
  getKey: (item: TItem) => string;
  pageSize: number;
  maxItems?: number;
  signal?: AbortSignal;
  isFatalError?: (cause: unknown) => boolean;
  onBatch?: (state: CollectedPagesResult<TPage, TItem>) => void;
}): Promise<CollectedPagesResult<TPage, TItem>> {
  const {
    fetchPage,
    getItems,
    getTotal,
    getKey,
    pageSize,
    maxItems = SERVICES_AUTO_LOAD_CAP,
    signal,
    isFatalError,
    onBatch,
  } = params;

  const firstPage = await fetchPage(1, signal);
  const firstItems = [...getItems(firstPage)];
  let state: CollectedPagesResult<TPage, TItem> = {
    items: firstItems,
    total: getTotal(firstPage),
    loadedPage: 1,
    lastBatchSize: firstItems.length,
    firstPage,
  };
  onBatch?.(state);

  while (
    !signal?.aborted &&
    shouldLoadMoreServicePages({
      loadedCount: state.items.length,
      total: state.total,
      lastBatchSize: state.lastBatchSize,
      pageSize,
      maxItems,
    })
  ) {
    const nextPage = state.loadedPage + 1;
    try {
      const pageData = await fetchPage(nextPage, signal);
      if (signal?.aborted) break;
      const incoming = getItems(pageData);
      const merged = mergeByKey(state.items, incoming, getKey);
      const progressed = merged.length > state.items.length;
      state = {
        items: merged,
        total: getTotal(pageData),
        loadedPage: nextPage,
        lastBatchSize: incoming.length,
        firstPage,
      };
      onBatch?.(state);
      if (!progressed) break;
    } catch (cause) {
      if (signal?.aborted) throw cause;
      if (isFatalError?.(cause)) throw cause;
      break;
    }
  }

  return state;
}
