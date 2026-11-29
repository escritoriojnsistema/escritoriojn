import type { ClientFinance } from '../../../shared/finance';

type ClientChargeItem = ClientFinance['items'][number];
type ClientHistoryItem = ClientFinance['history'][number];

export const CLIENT_FINANCE_BATCH_SIZE = 5;
export const CLIENT_FINANCE_AUTO_LOAD_CAP = 50;

export type AccumulatedClientFinance = ClientFinance & {
  loaded_charge_page: number;
  has_more_charges: boolean;
  loaded_history_page: number;
  has_more_history: boolean;
};

export function formatChargesTotal(total: number): string {
  const safe = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  return `Total: ${safe} ${safe === 1 ? 'cobrança' : 'cobranças'}`;
}

export function formatHistoryTotal(total: number): string {
  const safe = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  return `Total: ${safe} ${safe === 1 ? 'operação' : 'operações'}`;
}

export function mergeById<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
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

export function shouldLoadMoreFinance(
  loadedCount: number,
  total: number,
  cap = CLIENT_FINANCE_AUTO_LOAD_CAP,
): boolean {
  return loadedCount < total && loadedCount < cap;
}

export type FetchClientFinancePage = (
  chargePage: number,
  historyPage: number,
  signal: AbortSignal,
) => Promise<ClientFinance>;

export async function collectClientFinancePages(
  fetchPage: FetchClientFinancePage,
  signal: AbortSignal,
  options?: {
    batchSize?: number;
    autoLoadCap?: number;
    isFatalError?: (cause: unknown) => boolean;
  },
): Promise<AccumulatedClientFinance> {
  const batchSize = options?.batchSize ?? CLIENT_FINANCE_BATCH_SIZE;
  const cap = options?.autoLoadCap ?? CLIENT_FINANCE_AUTO_LOAD_CAP;

  const first = await fetchPage(1, 1, signal);
  let items: ClientChargeItem[] = mergeById([], first.items);
  let history: ClientHistoryItem[] = mergeById([], first.history);
  let total = first.total;
  let historyTotal = first.history_total;
  let summary = first.summary;
  let loadedChargePage = 1;
  let loadedHistoryPage = 1;
  let chargesExhausted =
    items.length >= total || first.items.length < batchSize;
  let historyExhausted =
    history.length >= historyTotal || first.history.length < batchSize;

  while (
    !signal.aborted &&
    ((!chargesExhausted && shouldLoadMoreFinance(items.length, total, cap)) ||
      (!historyExhausted &&
        shouldLoadMoreFinance(history.length, historyTotal, cap)))
  ) {
    const wantCharges =
      !chargesExhausted && shouldLoadMoreFinance(items.length, total, cap);
    const wantHistory =
      !historyExhausted &&
      shouldLoadMoreFinance(history.length, historyTotal, cap);

    const nextChargePage = wantCharges
      ? loadedChargePage + 1
      : loadedChargePage;
    const nextHistoryPage = wantHistory
      ? loadedHistoryPage + 1
      : loadedHistoryPage;

    try {
      const next = await fetchPage(nextChargePage, nextHistoryPage, signal);
      summary = next.summary;
      total = next.total;
      historyTotal = next.history_total;

      if (wantCharges) {
        const prevLen = items.length;
        items = mergeById(items, next.items);
        loadedChargePage = nextChargePage;
        if (
          next.items.length < batchSize ||
          items.length === prevLen ||
          items.length >= total
        ) {
          chargesExhausted = true;
        }
      }

      if (wantHistory) {
        const prevLen = history.length;
        history = mergeById(history, next.history);
        loadedHistoryPage = nextHistoryPage;
        if (
          next.history.length < batchSize ||
          history.length === prevLen ||
          history.length >= historyTotal
        ) {
          historyExhausted = true;
        }
      }
    } catch (cause) {
      if (signal.aborted || options?.isFatalError?.(cause)) throw cause;
      break;
    }
  }

  return {
    ...first,
    items,
    total,
    summary,
    history,
    history_total: historyTotal,
    page: 1,
    history_page: 1,
    loaded_charge_page: loadedChargePage,
    has_more_charges: !chargesExhausted && items.length < total,
    loaded_history_page: loadedHistoryPage,
    has_more_history: !historyExhausted && history.length < historyTotal,
  };
}
