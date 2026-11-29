import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClientFinance } from '../shared/finance';
import {
  CLIENT_FINANCE_BATCH_SIZE,
  collectClientFinancePages,
  formatChargesTotal,
  formatHistoryTotal,
  mergeById,
  shouldLoadMoreFinance,
} from '../src/features/payments/paymentsListModel';

type ClientChargeItem = ClientFinance['items'][number];
type ClientHistoryItem = ClientFinance['history'][number];

function makeCharge(index: number): ClientChargeItem {
  return {
    id: `chg-${index}`,
    request_id: `req-${index}`,
    protocol: `AT-00000${index}`,
    version: 1,
    due_cents: 5000,
    paid_cents: 0,
    balance_cents: 5000,
    status: 'open',
    installments: [],
    services: ['Serviço teste'],
  };
}

function makeEntry(index: number): ClientHistoryItem {
  return {
    id: `ent-${index}`,
    kind: 'received',
    created_at: `2026-10-21T10:0${index % 10}:00Z`,
    amount_cents: 2000,
    protocol: `AT-00000${index}`,
    request_id: `req-${index}`,
    charge_id: `chg-${index}`,
    payment_method_name: 'Pix',
  };
}

test('formatChargesTotal and formatHistoryTotal format zero, singular, plural, and invalid counts', () => {
  assert.equal(formatChargesTotal(0), 'Total: 0 cobranças');
  assert.equal(formatChargesTotal(1), 'Total: 1 cobrança');
  assert.equal(formatChargesTotal(4), 'Total: 4 cobranças');
  assert.equal(formatChargesTotal(-2), 'Total: 0 cobranças');

  assert.equal(formatHistoryTotal(0), 'Total: 0 operações');
  assert.equal(formatHistoryTotal(1), 'Total: 1 operação');
  assert.equal(formatHistoryTotal(8), 'Total: 8 operações');
  assert.equal(formatHistoryTotal(Number.NaN), 'Total: 0 operações');
});

test('mergeById preserves order and deduplicates overlapping batches', () => {
  const first = [makeCharge(1), makeCharge(2)];
  const second = [makeCharge(2), makeCharge(3)];
  assert.deepEqual(
    mergeById(first, second).map(c => c.id),
    ['chg-1', 'chg-2', 'chg-3'],
  );
});

test('shouldLoadMoreFinance respects total and cap', () => {
  assert.equal(shouldLoadMoreFinance(5, 12, 50), true);
  assert.equal(shouldLoadMoreFinance(12, 12, 50), false);
  assert.equal(shouldLoadMoreFinance(50, 80, 50), false);
});

test('collectClientFinancePages makes single request when totals fit in one batch', async () => {
  const calls: Array<[number, number]> = [];
  const controller = new AbortController();

  const result = await collectClientFinancePages(
    async (chargePage, historyPage) => {
      calls.push([chargePage, historyPage]);
      return {
        items: [makeCharge(1), makeCharge(2)],
        total: 2,
        page: chargePage,
        page_size: CLIENT_FINANCE_BATCH_SIZE,
        summary: { due_cents: 10000, paid_cents: 0, balance_cents: 10000 },
        history: [makeEntry(1)],
        history_total: 1,
        history_page: historyPage,
      };
    },
    controller.signal,
  );

  assert.deepEqual(calls, [[1, 1]]);
  assert.equal(result.items.length, 2);
  assert.equal(result.history.length, 1);
  assert.equal(result.has_more_charges, false);
  assert.equal(result.has_more_history, false);
});

test('collectClientFinancePages accumulates multi-page charges and history independently', async () => {
  const allCharges = Array.from({ length: 7 }, (_, i) => makeCharge(i + 1));
  const allHistory = Array.from({ length: 12 }, (_, i) => makeEntry(i + 1));
  const calls: Array<[number, number]> = [];
  const controller = new AbortController();

  const result = await collectClientFinancePages(
    async (chargePage, historyPage): Promise<ClientFinance> => {
      calls.push([chargePage, historyPage]);
      return {
        items: allCharges.slice((chargePage - 1) * 5, chargePage * 5),
        total: allCharges.length,
        page: chargePage,
        page_size: 5,
        summary: { due_cents: 35000, paid_cents: 24000, balance_cents: 11000 },
        history: allHistory.slice((historyPage - 1) * 5, historyPage * 5),
        history_total: allHistory.length,
        history_page: historyPage,
      };
    },
    controller.signal,
  );

  assert.deepEqual(calls, [
    [1, 1],
    [2, 2],
    [2, 3],
  ]);
  assert.equal(result.items.length, 7);
  assert.equal(result.history.length, 12);
  assert.equal(result.loaded_charge_page, 2);
  assert.equal(result.loaded_history_page, 3);
  assert.equal(result.has_more_charges, false);
  assert.equal(result.has_more_history, false);
});

test('collectClientFinancePages tolerates transient follow-up error and rethrows fatal auth error', async () => {
  const controller = new AbortController();
  const partial = await collectClientFinancePages(
    async (chargePage, historyPage) => {
      if (chargePage === 1 && historyPage === 1) {
        return {
          items: Array.from({ length: 5 }, (_, i) => makeCharge(i + 1)),
          total: 8,
          page: 1,
          page_size: 5,
          summary: { due_cents: 40000, paid_cents: 0, balance_cents: 40000 },
          history: [],
          history_total: 0,
          history_page: 1,
        };
      }
      throw new Error('503');
    },
    controller.signal,
    { isFatalError: () => false },
  );
  assert.equal(partial.items.length, 5);
  assert.equal(partial.has_more_charges, true);

  await assert.rejects(
    collectClientFinancePages(
      async chargePage => {
        if (chargePage === 1) {
          return {
            items: Array.from({ length: 5 }, (_, i) => makeCharge(i + 1)),
            total: 8,
            page: 1,
            page_size: 5,
            summary: { due_cents: 40000, paid_cents: 0, balance_cents: 40000 },
            history: [],
            history_total: 0,
            history_page: 1,
          };
        }
        throw new Error('401');
      },
      controller.signal,
      { isFatalError: cause => cause instanceof Error && cause.message === '401' },
    ),
    /401/,
  );
});
