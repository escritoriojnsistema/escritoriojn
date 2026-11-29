import test from 'node:test';
import assert from 'node:assert/strict';
import type { AccountNotice, AccountNotices } from '../shared/notifications';
import {
  NOTIFICATIONS_BATCH_SIZE,
  collectNotificationPages,
  formatNotificationsTotal,
  mergeNotices,
  shouldLoadMoreNotices,
} from '../src/features/notifications/notificationsListModel';

function notice(id: string, read = false): AccountNotice {
  return {
    id,
    kind: 'handoff',
    created_at: '2026-10-21T20:58:32.000Z',
    read_at: read ? '2026-10-21T21:00:00.000Z' : null,
    can_open: true,
    request_id: '11111111-1111-4111-8111-111111111111',
    protocol: 'AT-000001',
    attendant_name: null,
  };
}

test('formatNotificationsTotal formats zero, singular, plural, and invalid counts', () => {
  assert.equal(formatNotificationsTotal(0), 'Total: 0 notificações');
  assert.equal(formatNotificationsTotal(1), 'Total: 1 notificação');
  assert.equal(formatNotificationsTotal(2), 'Total: 2 notificações');
  assert.equal(formatNotificationsTotal(-4), 'Total: 0 notificações');
  assert.equal(formatNotificationsTotal(Number.NaN), 'Total: 0 notificações');
});

test('mergeNotices preserves order and deduplicates overlapping pages', () => {
  const merged = mergeNotices([notice('n1'), notice('n2')], [notice('n2'), notice('n3')]);
  assert.deepEqual(
    merged.map(n => n.id),
    ['n1', 'n2', 'n3'],
  );
});

test('shouldLoadMoreNotices respects total and auto-load cap', () => {
  assert.equal(shouldLoadMoreNotices(5, 12, 50), true);
  assert.equal(shouldLoadMoreNotices(12, 12, 50), false);
  assert.equal(shouldLoadMoreNotices(50, 80, 50), false);
});

test('collectNotificationPages accumulates multi-page batches using backend batch size 5', async () => {
  const calls: Array<{ page: number; size: number }> = [];
  const pages: Record<number, AccountNotices> = {
    1: {
      items: [notice('n1'), notice('n2'), notice('n3'), notice('n4'), notice('n5')],
      total: 7,
      unread: 3,
      page: 1,
      page_size: 5,
    },
    2: {
      items: [notice('n5'), notice('n6'), notice('n7')],
      total: 7,
      unread: 3,
      page: 2,
      page_size: 5,
    },
  };

  const result = await collectNotificationPages(async (page, size) => {
    calls.push({ page, size });
    return pages[page];
  });

  assert.deepEqual(calls, [
    { page: 1, size: NOTIFICATIONS_BATCH_SIZE },
    { page: 2, size: NOTIFICATIONS_BATCH_SIZE },
  ]);
  assert.deepEqual(
    result.items.map(n => n.id),
    ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'],
  );
  assert.equal(result.total, 7);
  assert.equal(result.unread, 3);
  assert.equal(result.loaded_page, 2);
  assert.equal(result.has_more, false);
});

test('collectNotificationPages tolerates transient follow-up errors and rethrows fatal errors', async () => {
  const transient = await collectNotificationPages(
    async page => {
      if (page === 1) {
        return {
          items: [notice('n1'), notice('n2'), notice('n3'), notice('n4'), notice('n5')],
          total: 10,
          unread: 2,
          page: 1,
          page_size: 5,
        };
      }
      throw { status: 503 };
    },
    undefined,
    { isFatalError: cause => (cause as { status?: number })?.status === 401 },
  );

  assert.equal(transient.items.length, 5);
  assert.equal(transient.has_more, true);

  await assert.rejects(
    collectNotificationPages(
      async page => {
        if (page === 1) {
          return {
            items: [notice('n1'), notice('n2'), notice('n3'), notice('n4'), notice('n5')],
            total: 10,
            unread: 2,
            page: 1,
            page_size: 5,
          };
        }
        throw { status: 401 };
      },
      undefined,
      { isFatalError: cause => (cause as { status?: number })?.status === 401 },
    ),
  );
});
