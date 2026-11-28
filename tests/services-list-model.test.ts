import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKLIST_ATTACHMENTS_PAGE_SIZE,
  CHECKLIST_REQUESTS_BATCH_SIZE,
  SERVICES_AUTO_LOAD_CAP,
  SERVICES_BATCH_SIZE,
  SERVICE_VERSIONS_PAGE_SIZE,
  collectPaginatedItems,
  formatChecklistEntriesTotal,
  formatChecklistRequestsTotal,
  formatServiceMeta,
  formatServicesTotal,
  formatTemplateCount,
  formatVersionCount,
  mergeByKey,
  mergeServicePages,
  shouldLoadMoreServicePages,
} from '../src/features/services/servicesListModel';

test('formatServicesTotal handles singular, plural, zero, and invalid numbers', () => {
  assert.equal(formatServicesTotal(0), 'Total: 0 serviços');
  assert.equal(formatServicesTotal(1), 'Total: 1 serviço');
  assert.equal(formatServicesTotal(2), 'Total: 2 serviços');
  assert.equal(formatServicesTotal(14), 'Total: 14 serviços');
  assert.equal(formatServicesTotal(-3), 'Total: 0 serviços');
  assert.equal(formatServicesTotal(3.9), 'Total: 3 serviços');
  assert.equal(formatServicesTotal(Number.NaN), 'Total: 0 serviços');
});

test('formatVersionCount avoids Total: prefix and handles singular/plural', () => {
  assert.equal(formatVersionCount(0), '0 versões registradas');
  assert.equal(formatVersionCount(1), '1 versão registrada');
  assert.equal(formatVersionCount(5), '5 versões registradas');
  assert.equal(formatVersionCount(5).includes('Total:'), false);
});

test('formatTemplateCount, formatChecklistRequestsTotal, and formatChecklistEntriesTotal format counts cleanly', () => {
  assert.equal(formatTemplateCount(0), '0 modelos aprovados');
  assert.equal(formatTemplateCount(1), '1 modelo aprovado');
  assert.equal(formatTemplateCount(6), '6 modelos aprovados');

  assert.equal(formatChecklistRequestsTotal(0), 'Total: 0 solicitações');
  assert.equal(formatChecklistRequestsTotal(1), 'Total: 1 solicitação');
  assert.equal(formatChecklistRequestsTotal(7), 'Total: 7 solicitações');

  assert.equal(formatChecklistEntriesTotal(0), 'Total: 0 itens');
  assert.equal(formatChecklistEntriesTotal(1), 'Total: 1 item');
  assert.equal(formatChecklistEntriesTotal(4), 'Total: 4 itens');
});

test('formatServiceMeta formats category hierarchy, BRL price, version, and scheduled state', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const active = formatServiceMeta(
    {
      category: 'Documentos',
      category_name: 'Documentos',
      unit: 'unidade',
      price_cents: 4000,
      version: 2,
      effective_from: '2026-10-01T00:00:00.000Z',
    },
    now,
  );
  assert.match(active, /^Documentos · R\$\s?40,00\/unidade · v2$/);

  const nestedScheduled = formatServiceMeta(
    {
      category: 'CCIR',
      category_parent_name: 'Rural',
      category_name: 'CCIR',
      unit: 'processo',
      price_cents: 35000,
      version: 1,
      effective_from: '2026-12-15T00:00:00.000Z',
    },
    now,
  );
  assert.match(
    nestedScheduled,
    /^Rural › CCIR · R\$\s?350,00\/processo · v1 · agendado$/,
  );
});

test('mergeByKey and mergeServicePages preserve order and deduplicate overlapping server pages', () => {
  const page1 = [
    { id: 's1', name: 'Contrato' },
    { id: 's2', name: 'Salário' },
  ];
  const page2 = [
    { id: 's2', name: 'Salário duplicado' },
    { id: 's3', name: 'CCIR' },
  ];
  assert.deepEqual(mergeServicePages(page1, page2), [
    { id: 's1', name: 'Contrato' },
    { id: 's2', name: 'Salário' },
    { id: 's3', name: 'CCIR' },
  ]);
  assert.deepEqual(mergeServicePages([], page2), page2);
  assert.deepEqual(mergeServicePages(page1, []), page1);

  const versions1 = [{ id: 'v1', number: 3 }, { id: 'v1', number: 2 }];
  const versions2 = [{ id: 'v1', number: 2 }, { id: 'v1', number: 1 }];
  assert.deepEqual(
    mergeByKey(versions1, versions2, v => `${v.id}:${v.number}`),
    [
      { id: 'v1', number: 3 },
      { id: 'v1', number: 2 },
      { id: 'v1', number: 1 },
    ],
  );
});

test('shouldLoadMoreServicePages respects batch size, total count, and auto-load cap', () => {
  assert.equal(SERVICES_BATCH_SIZE, 5);
  assert.equal(SERVICES_AUTO_LOAD_CAP, 50);
  assert.equal(SERVICE_VERSIONS_PAGE_SIZE, 3);
  assert.equal(CHECKLIST_REQUESTS_BATCH_SIZE, 5);
  assert.equal(CHECKLIST_ATTACHMENTS_PAGE_SIZE, 3);

  assert.equal(
    shouldLoadMoreServicePages({
      loadedCount: 5,
      total: 12,
      lastBatchSize: 5,
      maxItems: 50,
    }),
    true,
  );
  assert.equal(
    shouldLoadMoreServicePages({
      loadedCount: 12,
      total: 12,
      lastBatchSize: 5,
      maxItems: 50,
    }),
    false,
  );
  assert.equal(
    shouldLoadMoreServicePages({
      loadedCount: 7,
      total: 12,
      lastBatchSize: 2,
      maxItems: 50,
    }),
    false,
  );
  assert.equal(
    shouldLoadMoreServicePages({
      loadedCount: 50,
      total: 80,
      lastBatchSize: 5,
      maxItems: 50,
    }),
    false,
  );
  assert.equal(
    shouldLoadMoreServicePages({
      loadedCount: 50,
      total: 80,
      lastBatchSize: 5,
    }),
    true,
  );
});

test('collectPaginatedItems accumulates multiple pages, deduplicates, stops at cap or partial page', async () => {
  const pages: Record<number, { items: { id: string }[]; total: number }> = {
    1: { items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], total: 5 },
    2: { items: [{ id: 'c' }, { id: 'd' }, { id: 'e' }], total: 5 },
  };
  const requested: number[] = [];
  const batches: number[] = [];

  const result = await collectPaginatedItems({
    fetchPage: async page => {
      requested.push(page);
      return pages[page];
    },
    getItems: p => p.items,
    getTotal: p => p.total,
    getKey: item => item.id,
    pageSize: 3,
    maxItems: 50,
    onBatch: state => batches.push(state.items.length),
  });

  assert.deepEqual(requested, [1, 2]);
  assert.deepEqual(batches, [3, 5]);
  assert.deepEqual(
    result.items.map(i => i.id),
    ['a', 'b', 'c', 'd', 'e'],
  );
  assert.equal(result.total, 5);
  assert.equal(result.loadedPage, 2);
});

test('collectPaginatedItems tolerates transient follow-up errors but rethrows fatal errors', async () => {
  const nonFatal = await collectPaginatedItems({
    fetchPage: async page => {
      if (page === 1) {
        return { items: [{ id: '1' }, { id: '2' }, { id: '3' }], total: 6 };
      }
      throw { status: 503 };
    },
    getItems: p => p.items,
    getTotal: p => p.total,
    getKey: item => item.id,
    pageSize: 3,
    isFatalError: err =>
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      (err.status === 401 || err.status === 403),
  });
  assert.equal(nonFatal.items.length, 3);

  await assert.rejects(
    () =>
      collectPaginatedItems({
        fetchPage: async page => {
          if (page === 1) {
            return { items: [{ id: '1' }, { id: '2' }, { id: '3' }], total: 6 };
          }
          throw { status: 403 };
        },
        getItems: p => p.items,
        getTotal: p => p.total,
        getKey: item => item.id,
        pageSize: 3,
        isFatalError: err =>
          typeof err === 'object' &&
          err !== null &&
          'status' in err &&
          (err.status === 401 || err.status === 403),
      }),
    { status: 403 },
  );
});
