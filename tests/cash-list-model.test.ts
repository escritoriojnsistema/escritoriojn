import test from 'node:test';
import assert from 'node:assert/strict';
import type { CashDashboard, CashSession } from '../shared/cash';
import {
  CASH_SESSIONS_BATCH_SIZE,
  collectCashDashboardPages,
  collectPaginatedItems,
  formatCashCount,
  formatCashSessionsTotal,
  mergeCashSessions,
  mergeItemsByKey,
  shouldLoadMoreCashPages,
} from '../src/features/cash/cashListModel';

function makeSession(id: string): CashSession {
  return {
    id,
    unit_id: 'unit-1',
    unit_name: 'Unidade Centro',
    cash_account_id: 'acc-1',
    account_name: 'Caixa Principal',
    operator_name: 'Operador Teste',
    is_self: true,
    status: 'open',
    opened_at: '2026-11-28T10:00:00Z',
    opening_cents: 10000,
    numerario_cents: 15000,
    received_cents: 5000,
  };
}

test('formatCashSessionsTotal and formatCashCount handle zero, singular, plural, and invalid counts', () => {
  assert.equal(formatCashSessionsTotal(0), 'Total: 0 caixas');
  assert.equal(formatCashSessionsTotal(1), 'Total: 1 caixa');
  assert.equal(formatCashSessionsTotal(7), 'Total: 7 caixas');
  assert.equal(formatCashSessionsTotal(-3), 'Total: 0 caixas');
  assert.equal(formatCashSessionsTotal(Number.NaN), 'Total: 0 caixas');
  assert.equal(formatCashCount(1, 'operação', 'operações'), 'Total: 1 operação');
  assert.equal(formatCashCount(4, 'operação', 'operações'), 'Total: 4 operações');
  assert.equal(formatCashCount(0, 'registro', 'registros'), 'Total: 0 registros');
});

test('mergeItemsByKey and mergeCashSessions preserve order and deduplicate overlapping pages', () => {
  const s1 = makeSession('s-1');
  const s2 = makeSession('s-2');
  const s3 = makeSession('s-3');
  const merged = mergeCashSessions([s1, s2], [s2, s3]);
  assert.deepEqual(
    merged.map(item => item.id),
    ['s-1', 's-2', 's-3'],
  );

  const uniqueFirst = mergeItemsByKey([], [{ id: 'a' }, { id: 'a' }, { id: 'b' }], x => x.id);
  assert.deepEqual(
    uniqueFirst.map(x => x.id),
    ['a', 'b'],
  );
});

test('shouldLoadMoreCashPages respects batch size, total, and auto-load cap', () => {
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 5,
      total: 12,
      lastBatchSize: CASH_SESSIONS_BATCH_SIZE,
      maxItems: 50,
    }),
    true,
  );
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 12,
      total: 12,
      lastBatchSize: 2,
      maxItems: 50,
    }),
    false,
  );
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 50,
      total: 80,
      lastBatchSize: 5,
      maxItems: 50,
    }),
    false,
  );
});

test('collectCashDashboardPages accumulates multiple pages and deduplicates sessions', async () => {
  const pages: Record<number, CashDashboard> = {
    1: {
      sessions: [
        makeSession('s-1'),
        makeSession('s-2'),
        makeSession('s-3'),
        makeSession('s-4'),
        makeSession('s-5'),
      ],
      total: 7,
      page: 1,
      page_size: 5,
      scope: 'all',
      can_open: true,
      can_manage: true,
      can_read_all: true,
    },
    2: {
      sessions: [makeSession('s-5'), makeSession('s-6'), makeSession('s-7')],
      total: 7,
      page: 2,
      page_size: 5,
      scope: 'all',
      can_open: true,
      can_manage: true,
      can_read_all: true,
    },
  };

  const progressCounts: number[] = [];
  const controller = new AbortController();
  const result = await collectCashDashboardPages({
    fetchPage: async page => pages[page],
    signal: controller.signal,
    onProgress: state => progressCounts.push(state.dashboard.sessions.length),
  });

  assert.deepEqual(progressCounts, [5, 7]);
  assert.equal(result.loadedPage, 2);
  assert.equal(result.dashboard.total, 7);
  assert.deepEqual(
    result.dashboard.sessions.map(item => item.id),
    ['s-1', 's-2', 's-3', 's-4', 's-5', 's-6', 's-7'],
  );
});

test('collectPaginatedItems accumulates generic records and stops cleanly at cap or duplicate page', async () => {
  type Row = { id: string; label: string };
  type Page = { items: Row[]; total: number; page: number };
  const fetched: number[] = [];
  const pages: Record<number, Page> = {
    1: { items: Array.from({ length: 5 }, (_, i) => ({ id: `r-${i + 1}`, label: `Item ${i + 1}` })), total: 12, page: 1 },
    2: { items: Array.from({ length: 5 }, (_, i) => ({ id: `r-${i + 6}`, label: `Item ${i + 6}` })), total: 12, page: 2 },
    3: { items: [{ id: 'r-11', label: 'Item 11' }, { id: 'r-12', label: 'Item 12' }], total: 12, page: 3 },
  };
  const controller = new AbortController();
  const res = await collectPaginatedItems({
    fetchPage: async page => {
      fetched.push(page);
      return pages[page];
    },
    getItems: p => p.items,
    getTotal: p => p.total,
    getKey: r => r.id,
    pageSize: 5,
    maxItems: 10,
    signal: controller.signal,
  });

  assert.deepEqual(fetched, [1, 2]);
  assert.equal(res.items.length, 10);
  assert.equal(res.total, 12);
  assert.equal(res.loadedPage, 2);
});

test('collectCashDashboardPages tolerates transient follow-up errors but rethrows fatal errors', async () => {
  const controller = new AbortController();
  const page1: CashDashboard = {
    sessions: [
      makeSession('a'),
      makeSession('b'),
      makeSession('c'),
      makeSession('d'),
      makeSession('e'),
    ],
    total: 9,
    page: 1,
    page_size: 5,
    scope: 'own',
    can_open: true,
    can_manage: false,
    can_read_all: false,
  };

  const soft = await collectCashDashboardPages({
    fetchPage: async page => {
      if (page === 1) return page1;
      throw { status: 503 };
    },
    signal: controller.signal,
    isFatalError: err => (err as { status?: number })?.status === 403,
  });
  assert.equal(soft.dashboard.sessions.length, 5);
  assert.equal(soft.loadedPage, 1);

  await assert.rejects(
    () =>
      collectCashDashboardPages({
        fetchPage: async page => {
          if (page === 1) return page1;
          throw { status: 403 };
        },
        signal: controller.signal,
        isFatalError: err => (err as { status?: number })?.status === 403,
      }),
    (err: unknown) => (err as { status?: number })?.status === 403,
  );
});
