import test from 'node:test';
import assert from 'node:assert/strict';
import type { CashDashboard, CashSession } from '../shared/cash';
import {
  CASH_SESSIONS_AUTO_LOAD_CAP,
  CASH_SESSIONS_BATCH_SIZE,
  collectCashDashboardPages,
  formatCashSessionsTotal,
  mergeCashSessions,
  shouldLoadMoreCashPages,
} from '../src/features/cash/cashListModel';

function makeSession(index: number): CashSession {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    unit_id: '11111111-1111-4111-8111-111111111111',
    unit_name: `Unidade ${index}`,
    cash_account_id: '22222222-2222-4222-8222-222222222222',
    account_name: `Caixa ${index}`,
    operator_name: `Operador ${index}`,
    is_self: index % 2 === 1,
    status: index % 2 === 1 ? 'open' : 'closed',
    opened_at: '2026-11-28T10:00:00Z',
    opening_cents: 10000,
    numerario_cents: 15000,
    received_cents: 5000,
  };
}

function makeDashboard(
  sessions: CashSession[],
  total: number,
  page: number,
): CashDashboard {
  return {
    sessions,
    total,
    page,
    page_size: CASH_SESSIONS_BATCH_SIZE,
    scope: 'all',
    can_open: true,
    can_manage: true,
    can_read_all: true,
  };
}

test('formatCashSessionsTotal handles zero, singular, plural, and invalid counts', () => {
  assert.equal(formatCashSessionsTotal(0), 'Total: 0 caixas');
  assert.equal(formatCashSessionsTotal(1), 'Total: 1 caixa');
  assert.equal(formatCashSessionsTotal(7), 'Total: 7 caixas');
  assert.equal(formatCashSessionsTotal(-3), 'Total: 0 caixas');
  assert.equal(formatCashSessionsTotal(Number.NaN), 'Total: 0 caixas');
});

test('mergeCashSessions preserves order and deduplicates overlapping session pages', () => {
  const s1 = makeSession(1);
  const s2 = makeSession(2);
  const s3 = makeSession(3);
  const merged = mergeCashSessions([s1, s2], [s2, s3]);
  assert.deepEqual(
    merged.map(item => item.id),
    [s1.id, s2.id, s3.id],
  );
});

test('shouldLoadMoreCashPages respects batch size, total, and auto-load cap', () => {
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 5,
      total: 12,
      lastBatchSize: 5,
      pageSize: 5,
      maxItems: CASH_SESSIONS_AUTO_LOAD_CAP,
    }),
    true,
  );
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 7,
      total: 12,
      lastBatchSize: 2,
      pageSize: 5,
    }),
    false,
  );
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 50,
      total: 80,
      lastBatchSize: 5,
      pageSize: 5,
      maxItems: 50,
    }),
    false,
  );
  assert.equal(
    shouldLoadMoreCashPages({
      loadedCount: 12,
      total: 12,
      lastBatchSize: 5,
      pageSize: 5,
    }),
    false,
  );
});

test('collectCashDashboardPages accumulates multiple pages and deduplicates sessions', async () => {
  const all = Array.from({ length: 7 }, (_, i) => makeSession(i + 1));
  const pagesCalled: number[] = [];
  const progressCounts: number[] = [];
  const controller = new AbortController();

  const result = await collectCashDashboardPages({
    fetchPage: async page => {
      pagesCalled.push(page);
      if (page === 1) return makeDashboard(all.slice(0, 5), 7, 1);
      return makeDashboard([all[4], all[5], all[6]], 7, 2);
    },
    signal: controller.signal,
    onProgress: state => progressCounts.push(state.dashboard.sessions.length),
  });

  assert.deepEqual(pagesCalled, [1, 2]);
  assert.deepEqual(progressCounts, [5, 7]);
  assert.equal(result.dashboard.sessions.length, 7);
  assert.equal(result.dashboard.total, 7);
  assert.equal(result.loadedPage, 2);
  assert.equal(result.lastBatchSize, 3);
});

test('collectCashDashboardPages tolerates transient follow-up errors but rethrows fatal errors', async () => {
  const all = Array.from({ length: 10 }, (_, i) => makeSession(i + 1));
  const controller = new AbortController();

  const partial = await collectCashDashboardPages({
    fetchPage: async page => {
      if (page === 1) return makeDashboard(all.slice(0, 5), 10, 1);
      throw { status: 503 };
    },
    signal: controller.signal,
    isFatalError: cause =>
      typeof cause === 'object' &&
      cause !== null &&
      'status' in cause &&
      (cause.status === 401 || cause.status === 403),
  });

  assert.equal(partial.dashboard.sessions.length, 5);
  assert.equal(partial.loadedPage, 1);

  await assert.rejects(
    () =>
      collectCashDashboardPages({
        fetchPage: async page => {
          if (page === 1) return makeDashboard(all.slice(0, 5), 10, 1);
          throw { status: 403 };
        },
        signal: controller.signal,
        isFatalError: cause =>
          typeof cause === 'object' &&
          cause !== null &&
          'status' in cause &&
          (cause.status === 401 || cause.status === 403),
      }),
    err => typeof err === 'object' && err !== null && 'status' in err && err.status === 403,
  );
});
