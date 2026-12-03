import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  createLoadingCoordinator,
  isOperationalScreenPath,
  isSilentBackgroundRequest,
} from '../src/ui/loadingCoordinator';

function createFakeClock() {
  let time = 0;
  let nextTimerId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();

  const setTimer = (fn: () => void, ms: number) => {
    const id = nextTimerId++;
    timers.set(id, { at: time + ms, fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  const clearTimer = (id: ReturnType<typeof setTimeout>) => {
    timers.delete(id as unknown as number);
  };

  const advance = (ms: number) => {
    const target = time + ms;
    while (true) {
      let nextEntry: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of timers.entries()) {
        if (entry[1].at <= target && (!nextEntry || entry[1].at < nextEntry[1].at)) {
          nextEntry = entry;
        }
      }
      if (!nextEntry) break;
      const [id, item] = nextEntry;
      timers.delete(id);
      time = item.at;
      item.fn();
    }
    time = target;
  };

  return { now: () => time, setTimer, clearTimer, advance };
}

test('isSilentBackgroundRequest excludes background heartbeats and tracks foreground DB endpoints', () => {
  for (const silent of [
    '/api/auth/activity',
    '/api/auth/activity?t=1',
    '/api/notifications/summary',
    '/api/notifications/read',
    '/api/document-commercial/presence',
    '/api/document-commercial/presence/update',
    '/api/privacy/public',
    '/api/privacy/copyright-public',
  ]) {
    assert.equal(isSilentBackgroundRequest(silent), true, `expected ${silent} to be silent`);
  }

  for (const foreground of [
    '/api/customers/search',
    '/api/requests/search',
    '/api/cash/summary',
    '/api/charges/search',
    '/api/finance/reports',
    '/api/services/search',
    '/api/documents/search',
    '/api/notifications/search',
    '/api/governance/audit',
    '/api/security-backup/state',
    '/api/settings/categories',
    '/api/team/search',
    '/api/account/profile',
  ]) {
    assert.equal(isSilentBackgroundRequest(foreground), false, `expected ${foreground} to trigger loading`);
  }
});

test('route-to-database handoff keeps blurred overlay continuous until DB data settles and records timing', () => {
  const clock = createFakeClock();
  const coord = createLoadingCoordinator({
    routeSettleMs: 160,
    releaseGraceMs: 90,
    minVisibleMs: 260,
    exitDurationMs: 200,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  // 1. User opens /clientes -> frame-0 route transition activates overlay immediately
  coord.beginRouteTransition('/clientes', 'Atualizando dados...');
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().exiting, false);

  // 2. 12ms later, page's useEffect triggers DB fetch
  clock.advance(12);
  const endDb = coord.begin('data', 'Atualizando dados...');
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().kind, 'data');

  // 3. Route settle window expires at 160ms, but DB query is still in flight -> stays visible!
  clock.advance(200);
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().exiting, false);

  // 4. DB query finishes at t=312ms -> enters release grace (90ms), still visible
  clock.advance(100);
  endDb();
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().exiting, false);

  // 5. After releaseGraceMs (90ms) -> begins smooth fade-out (exiting = true)
  clock.advance(90);
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().exiting, true);

  // 6. After exitDurationMs (200ms) -> cleanly unmounts
  clock.advance(200);
  assert.equal(coord.getSnapshot().visible, false);
  assert.equal(coord.getSnapshot().exiting, false);

  // 7. Timing telemetry captured exact opening & DB sync metrics
  const [timing] = coord.getScreenTimings();
  assert.equal(timing.pathname, '/clientes');
  assert.equal(timing.requestCount, 1);
  assert.equal(timing.routeOpenMs, 12);
  assert.equal(timing.dbSyncMs, 390);
  assert.equal(timing.totalReadyMs, 402);
});

test('chained DB requests within releaseGraceMs never flicker the overlay', () => {
  const clock = createFakeClock();
  const coord = createLoadingCoordinator({
    releaseGraceMs: 90,
    minVisibleMs: 260,
    exitDurationMs: 200,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  coord.beginRouteTransition('/caixa', 'Atualizando dados...');
  const end1 = coord.begin('data');
  clock.advance(280);
  end1();

  // 45ms later (inside 90ms grace window), second dependent DB query starts
  clock.advance(45);
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().exiting, false);

  const end2 = coord.begin('data');
  clock.advance(180);
  assert.equal(coord.getSnapshot().visible, true);
  assert.equal(coord.getSnapshot().exiting, false);

  end2();
  clock.advance(90 + 200);
  assert.equal(coord.getSnapshot().visible, false);
});

test('track() always releases loading token when DB request fails or aborts', async () => {
  const clock = createFakeClock();
  const coord = createLoadingCoordinator({
    releaseGraceMs: 50,
    minVisibleMs: 50,
    exitDurationMs: 50,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  await assert.rejects(
    coord.track('auth', async () => {
      assert.equal(coord.getSnapshot().visible, true);
      assert.equal(coord.getSnapshot().kind, 'auth');
      throw new Error('network failed');
    }),
    /network failed/,
  );

  assert.equal(coord.getSnapshot().activeCount, 0);
  clock.advance(120);
  assert.equal(coord.getSnapshot().visible, false);
});

test('isOperationalScreenPath distinguishes public pages from authenticated screens', () => {
  for (const pub of ['/', '/login', '/login-cliente', '/cadastro', '/recuperar-senha', '/privacidade', '/instalar']) {
    assert.equal(isOperationalScreenPath(pub), false, `${pub} should be public`);
  }
  for (const priv of [
    '/painel',
    '/area-cliente',
    '/acesso',
    '/convite',
    '/clientes',
    '/solicitacoes',
    '/caixa',
    '/configuracoes',
    '/configuracoes/seguranca-backup',
    '/arquivados',
    '/auditoria',
    '/meus-documentos',
  ]) {
    assert.equal(isOperationalScreenPath(priv), true, `${priv} should be operational`);
  }
});

test('AnimatedBrandEmblem and systemLoading.css implement blurred backdrop and twin serpent animation', async () => {
  const emblemSrc = await readFile('src/ui/AnimatedBrandEmblem.tsx', 'utf8');
  assert.ok(emblemSrc.includes('jn-caduceus-serpent-left'));
  assert.ok(emblemSrc.includes('jn-caduceus-serpent-right'));
  assert.ok(emblemSrc.includes('jn-caduceus-serpent-pulse-left'));
  assert.ok(emblemSrc.includes('jn-caduceus-serpent-pulse-right'));
  assert.ok(emblemSrc.includes('CADUCEUS_SERPENT_LEFT_PATH'));

  const cssSrc = await readFile('src/ui/systemLoading.css', 'utf8');
  assert.ok(cssSrc.includes('backdrop-filter: blur('));
  assert.ok(cssSrc.includes('@keyframes jn-serpent-left-weave'));
  assert.ok(cssSrc.includes('@keyframes jn-serpent-right-weave'));
  assert.ok(cssSrc.includes('@keyframes jn-serpent-energy-flow'));
  assert.ok(cssSrc.includes('@media (max-width: 640px)'));
  assert.ok(cssSrc.includes('prefers-reduced-motion: reduce'));
});
