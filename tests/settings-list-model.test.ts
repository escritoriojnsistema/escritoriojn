import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatSettingsTotal,
  isNearScrollBottom,
  mergeUniqueById,
  mergeUniqueByKey,
  SETTINGS_AUTO_LOAD_CAP,
  SETTINGS_BATCH_SIZE,
  shouldLoadMoreSettingsPages,
  upsertUniqueByKey,
} from '../src/features/settings/settingsListModel';

describe('settingsListModel', () => {
  it('merges items by id preserving order and deduplicating overlap', () => {
    const first = [
      { id: 'a', name: 'Ana' },
      { id: 'b', name: 'Bruno' },
    ];
    const second = [
      { id: 'b', name: 'Bruno Dup' },
      { id: 'c', name: 'Carla' },
    ];
    assert.deepEqual(mergeUniqueById(first, second), [
      { id: 'a', name: 'Ana' },
      { id: 'b', name: 'Bruno' },
      { id: 'c', name: 'Carla' },
    ]);
  });

  it('supports composite keys via mergeUniqueByKey', () => {
    const merged = mergeUniqueByKey(
      [{ kind: 'file', target: '1' }],
      [
        { kind: 'file', target: '1' },
        { kind: 'doc', target: '1' },
      ],
      item => `${item.kind}:${item.target}`,
    );
    assert.equal(merged.length, 2);
  });

  it('refreshes page 1 items via upsertUniqueByKey while preserving deeper loaded pages', () => {
    const existing = [
      { id: '1', status: 'pending' },
      { id: '2', status: 'pending' },
      { id: '3', status: 'accepted' },
    ];
    const refreshedPage1 = [
      { id: '1', status: 'sent' },
      { id: '2', status: 'sent' },
    ];
    assert.deepEqual(
      upsertUniqueByKey(existing, refreshedPage1, item => item.id),
      [
        { id: '1', status: 'sent' },
        { id: '2', status: 'sent' },
        { id: '3', status: 'accepted' },
      ],
    );
  });

  it('stops auto-loading when reaching total, short batch, empty batch, or cap', () => {
    assert.equal(
      shouldLoadMoreSettingsPages({
        loadedCount: 5,
        total: 12,
        lastBatchSize: 5,
        pageSize: SETTINGS_BATCH_SIZE,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      }),
      true,
    );
    assert.equal(
      shouldLoadMoreSettingsPages({
        loadedCount: 12,
        total: 12,
        lastBatchSize: 5,
      }),
      false,
    );
    assert.equal(
      shouldLoadMoreSettingsPages({
        loadedCount: 8,
        total: 20,
        lastBatchSize: 3,
        pageSize: 5,
      }),
      false,
    );
    assert.equal(
      shouldLoadMoreSettingsPages({
        loadedCount: 50,
        total: 80,
        lastBatchSize: 5,
        maxItems: SETTINGS_AUTO_LOAD_CAP,
      }),
      false,
    );
    assert.equal(
      shouldLoadMoreSettingsPages({
        loadedCount: 50,
        total: 80,
        lastBatchSize: 5,
      }),
      true,
    );
  });

  it('detects scroll near bottom within threshold', () => {
    assert.equal(
      isNearScrollBottom({ scrollHeight: 800, scrollTop: 300, clientHeight: 360 }),
      true,
    );
    assert.equal(
      isNearScrollBottom({ scrollHeight: 800, scrollTop: 100, clientHeight: 360 }),
      false,
    );
  });

  it('formats singular, plural, zero, and negative totals safely', () => {
    assert.equal(formatSettingsTotal(0, 'registro', 'registros'), 'Total: 0 registros');
    assert.equal(formatSettingsTotal(1, 'registro', 'registros'), 'Total: 1 registro');
    assert.equal(formatSettingsTotal(7, 'categoria', 'categorias'), 'Total: 7 categorias');
    assert.equal(formatSettingsTotal(-3, 'lote', 'lotes'), 'Total: 0 lotes');
  });
});
