import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { AccessContext } from '../shared/access';
import {
  buildForwardReturnState,
  extractReturnStack,
  isSafeInternalPath,
  pushReturnEntry,
  resolveReturnFromState,
  sanitizeReturnStackForUser,
  type NavigationReturnEntry,
} from '../shared/navigationReturn';
import { OperationBack } from '../src/features/operation/OperationBack';
import { app } from '../server/app.js';

const officeA = '00000000-0000-4000-8000-000000000101';
const officeB = '00000000-0000-4000-8000-000000000102';
const reqId = '00000000-0000-4000-8000-000000000201';
const userId = '00000000-0000-4000-8000-000000000301';

const staffContext: AccessContext = {
  user_id: userId,
  display_name: 'Admin Teste',
  office_id: officeA,
  office_name: 'Escritório JN',
  role_code: 'admin',
  permissions: [
    'requests.read',
    'charges.read',
    'cash.read',
    'files.read',
    'checklists.read',
    'documents.read',
  ],
};

const clientContext: AccessContext = {
  user_id: userId,
  display_name: 'Cliente Teste',
  office_id: officeA,
  office_name: 'Escritório JN',
  role_code: 'client',
  permissions: [],
};

test('navigationReturn: valida caminhos internos e bloqueia open redirect / cross-portal', () => {
  assert.equal(isSafeInternalPath('/solicitacoes', 'team'), true);
  assert.equal(isSafeInternalPath('/cobrancas', 'team'), true);
  assert.equal(isSafeInternalPath('/caixa', 'team'), true);
  assert.equal(isSafeInternalPath('/minhas-solicitacoes', 'client'), true);
  assert.equal(isSafeInternalPath('/meus-pagamentos', 'client'), true);

  assert.equal(isSafeInternalPath('/solicitacoes', 'client'), false);
  assert.equal(isSafeInternalPath('/caixa', 'client'), false);
  assert.equal(isSafeInternalPath('/minhas-solicitacoes', 'team'), false);

  for (const bad of [
    'https://evil.example/solicitacoes',
    '//evil.example/solicitacoes',
    'javascript:alert(1)',
    '/solicitacoes/../caixa',
    'solicitacoes',
    '',
    '/rota-desconhecida',
  ]) {
    assert.equal(isSafeInternalPath(bad, 'team'), false, `should reject ${bad}`);
  }
});

test('navigationReturn: fluxo Solicitação -> Cobranças -> Caixa volta em pilha exata até a solicitação aberta', () => {
  const chargesState = buildForwardReturnState(
    {
      pathname: '/solicitacoes',
      office_id: officeA,
      request_id: reqId,
      protocol: 'AT-000012',
      open_manual_payment: true,
      label: 'Voltar para AT-000012',
    },
    { office_id: officeA, request_id: reqId },
    { office_id: officeA, request_id: reqId, protocol: 'AT-000012' },
    'team',
  );

  const backFromCharges = resolveReturnFromState(
    chargesState,
    'team',
    [staffContext],
    '/cobrancas',
  );
  assert.ok(backFromCharges);
  assert.equal(backFromCharges.target.pathname, '/solicitacoes');
  assert.equal(backFromCharges.target.label, 'Voltar para AT-000012');
  assert.equal(backFromCharges.location_state.office_id, officeA);
  assert.equal(backFromCharges.location_state.request_id, reqId);
  assert.equal(backFromCharges.location_state.open_manual_payment, true);

  const cashState = buildForwardReturnState(
    {
      pathname: '/cobrancas',
      office_id: officeA,
      request_id: reqId,
      label: 'Voltar para Cobranças',
    },
    { office_id: officeA, tab: 'own' },
    chargesState,
    'team',
  );

  const backFromCash = resolveReturnFromState(
    cashState,
    'team',
    [staffContext],
    '/caixa',
  );
  assert.ok(backFromCash);
  assert.equal(backFromCash.target.pathname, '/cobrancas');
  assert.equal(backFromCash.target.label, 'Voltar para Cobranças');
  assert.equal(backFromCash.location_state.request_id, reqId);

  const secondBack = resolveReturnFromState(
    backFromCash.location_state,
    'team',
    [staffContext],
    '/cobrancas',
  );
  assert.ok(secondBack);
  assert.equal(secondBack.target.pathname, '/solicitacoes');
  assert.equal(secondBack.target.label, 'Voltar para AT-000012');
  assert.equal(secondBack.location_state.request_id, reqId);
});

test('navigationReturn: remove destinos sem permissão ou escritório revogado da pilha', () => {
  const stack: NavigationReturnEntry[] = [
    {
      pathname: '/solicitacoes',
      office_id: officeA,
      request_id: reqId,
      label: 'Voltar para AT-000012',
    },
    {
      pathname: '/cobrancas',
      office_id: officeB,
      request_id: reqId,
      label: 'Outro escritório',
    },
    { pathname: '/caixa', office_id: officeA, label: 'Voltar ao Caixa' },
  ];

  const limitedContext: AccessContext = {
    ...staffContext,
    permissions: ['requests.read'],
  };
  const sanitized = sanitizeReturnStackForUser(stack, 'team', [limitedContext]);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].pathname, '/solicitacoes');

  const resolved = resolveReturnFromState(
    { return_stack: stack },
    'team',
    [limitedContext],
    '/anexos',
  );
  assert.ok(resolved);
  assert.equal(resolved.target.pathname, '/solicitacoes');
  assert.equal(resolved.location_state.request_id, reqId);
});

test('navigationReturn: evita ciclos, limita profundidade e compatibilidade com legacy return_to', () => {
  let stack: NavigationReturnEntry[] = [];
  for (let i = 0; i < 12; i++) {
    stack = pushReturnEntry(
      stack,
      {
        pathname: i % 2 === 0 ? '/solicitacoes' : '/cobrancas',
        office_id: officeA,
        request_id: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`,
        label: `Item ${i}`,
      },
      'team',
    );
  }
  assert.ok(stack.length <= 8);

  const cycled = pushReturnEntry(
    [
      {
        pathname: '/solicitacoes',
        office_id: officeA,
        request_id: reqId,
        label: 'A',
      },
      {
        pathname: '/cobrancas',
        office_id: officeA,
        request_id: reqId,
        label: 'B',
      },
    ],
    {
      pathname: '/solicitacoes',
      office_id: officeA,
      request_id: reqId,
      label: 'A',
    },
    'team',
  );
  assert.equal(cycled.length, 1);

  const legacy = extractReturnStack(
    {
      return_to: {
        pathname: '/solicitacoes',
        office_id: officeA,
        request_id: reqId,
        label: 'Voltar para AT-000012',
      },
    },
    'team',
  );
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].pathname, '/solicitacoes');
});

test('OperationBack: renderiza data-return-origin quando returnTarget é informado', () => {
  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(OperationBack, {
        pathname: '/cobrancas',
        client: false,
        busy: false,
        contexts: [staffContext],
        returnTarget: {
          target: {
            pathname: '/solicitacoes',
            label: 'Voltar para AT-000012',
            office_id: officeA,
            request_id: reqId,
          },
          remaining_stack: [],
          location_state: {
            office_id: officeA,
            request_id: reqId,
            restored_from_return: true,
          },
        },
      }),
    ),
  );
  assert.match(html, /data-return-origin="true"/);
  assert.match(html, /Voltar para AT-000012/);
  assert.match(html, /href="\/solicitacoes"/);
});

test('API POST /api/requests/navigation-return valida e sanitiza pilha no backend contra my_access_context', async () => {
  const provider = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/auth/v1/user') {
      res.end(
        JSON.stringify({
          id: userId,
          aud: 'authenticated',
          email: 'admin@example.test',
        }),
      );
      return;
    }
    if (req.url?.endsWith('my_access_context')) {
      res.end(JSON.stringify([staffContext, clientContext]));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ message: 'not found' }));
  });
  await new Promise<void>(r => provider.listen(0, '127.0.0.1', r));
  const previous = [
    process.env.VITE_SUPABASE_URL,
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  ];
  process.env.VITE_SUPABASE_URL = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(r => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/requests/navigation-return`;

  try {
    const unauth = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ portal: 'team', return_stack: [] }),
    });
    assert.equal(unauth.status, 401);

    const invalid = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ portal: 'other', return_stack: [] }),
    });
    assert.equal(invalid.status, 422);

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        portal: 'team',
        current_pathname: '/cobrancas',
        return_stack: [
          {
            pathname: '/solicitacoes',
            office_id: officeA,
            request_id: reqId,
            protocol: 'AT-000012',
            label: 'Voltar para AT-000012',
          },
          {
            pathname: 'https://evil.example/phish',
            office_id: officeA,
            label: 'Evil',
          },
          {
            pathname: '/caixa',
            office_id: officeB,
            label: 'Outro escritório',
          },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.data.resolved.target.pathname, '/solicitacoes');
    assert.equal(payload.data.resolved.target.label, 'Voltar para AT-000012');
    assert.equal(payload.data.resolved.location_state.request_id, reqId);
    assert.equal(payload.data.return_stack.length, 1);
  } finally {
    for (const [i, k] of [
      'VITE_SUPABASE_URL',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
    ].entries()) {
      if (previous[i] === undefined) delete process.env[k];
      else process.env[k] = previous[i];
    }
    server.closeAllConnections();
    server.close();
    provider.closeAllConnections();
    provider.close();
  }
});

test('navigationReturn: Solicitação -> Caixa (Cobranças) -> troca de aba no Caixa volta direto à solicitação sem ficar preso', () => {
  const toCashCharges = buildForwardReturnState(
    {
      pathname: '/solicitacoes',
      office_id: officeA,
      request_id: reqId,
      protocol: 'AT-000012',
      scope: 'assigned',
      status: 'em_atendimento',
      query: 'AT-000012',
      open_manual_payment: true,
      label: 'Voltar para AT-000012',
    },
    {
      office_id: officeA,
      tab: 'charges',
      request_id: reqId,
      protocol: 'AT-000012',
      open_manual_payment: true,
    },
    { office_id: officeA, request_id: reqId },
    'team',
    '/caixa',
  );

  // Switching tab inside /caixa with targetPathname === '/caixa' MUST NOT push /caixa onto return_stack
  const switchedTabInCash = buildForwardReturnState(
    {
      pathname: '/caixa',
      office_id: officeA,
      tab: 'charges',
      label: 'Voltar para Caixa',
    },
    {
      office_id: officeA,
      tab: 'own',
      request_id: reqId,
    },
    toCashCharges,
    'team',
    '/caixa',
  );

  const backFromCash = resolveReturnFromState(
    switchedTabInCash,
    'team',
    [staffContext],
    '/caixa',
  );
  assert.ok(backFromCash);
  assert.equal(backFromCash.target.pathname, '/solicitacoes');
  assert.equal(backFromCash.target.label, 'Voltar para AT-000012');
  assert.equal(backFromCash.location_state.office_id, officeA);
  assert.equal(backFromCash.location_state.request_id, reqId);
  assert.equal(backFromCash.location_state.protocol, 'AT-000012');
  assert.equal(backFromCash.location_state.scope, 'assigned');
  assert.equal(backFromCash.location_state.status, 'em_atendimento');
  assert.equal(backFromCash.location_state.query, 'AT-000012');
  assert.equal(backFromCash.location_state.open_manual_payment, true);
  assert.equal(backFromCash.remaining_stack.length, 0);
});

test('navigationReturn: Segurança e Backup (aba limpeza) -> Arquivados volta para a aba exata', () => {
  const ownerContext: AccessContext = {
    ...staffContext,
    role_code: 'owner',
    permissions: [
      ...staffContext.permissions,
      'settings.access',
      'governance.archive',
    ],
  };

  const toArchives = buildForwardReturnState(
    {
      pathname: '/configuracoes/seguranca-backup',
      office_id: officeA,
      tab: 'cleanup',
      label: 'Voltar para Segurança e Backup',
    },
    { office_id: officeA, tab: 'security' },
    { office_id: officeA, tab: 'cleanup' },
    'team',
    '/configuracoes/arquivados',
  );

  const backFromArchives = resolveReturnFromState(
    toArchives,
    'team',
    [ownerContext],
    '/configuracoes/arquivados',
  );
  assert.ok(backFromArchives);
  assert.equal(
    backFromArchives.target.pathname,
    '/configuracoes/seguranca-backup',
  );
  assert.equal(backFromArchives.location_state.tab, 'cleanup');
  assert.equal(backFromArchives.location_state.office_id, officeA);
});

test('navigationReturn: Extrato do Caixa -> Solicitação preserva session_id no retorno', () => {
  const sessionId = '44444444-4444-4444-8444-444444444444';
  const toRequest = buildForwardReturnState(
    {
      pathname: '/caixa',
      office_id: officeA,
      session_id: sessionId,
      tab: 'own',
      label: 'Voltar ao extrato do caixa',
    },
    { office_id: officeA, request_id: reqId },
    { office_id: officeA, tab: 'own', session_id: sessionId },
    'team',
    '/solicitacoes',
  );

  const backToStatement = resolveReturnFromState(
    toRequest,
    'team',
    [staffContext],
    '/solicitacoes',
  );
  assert.ok(backToStatement);
  assert.equal(backToStatement.target.pathname, '/caixa');
  assert.equal(backToStatement.location_state.session_id, sessionId);
  assert.equal(backToStatement.location_state.tab, 'own');
});

test('navigationHistory: troca de aba com replace no Caixa preserva return_stack por history.idx e Voltar desempilha sem loop', async () => {
  const store = new Map<string, string>();
  const historyState = { idx: 2, usr: {} as Record<string, unknown> };
  const fakeWindow = {
    history: {
      length: 5,
      get state() {
        return historyState;
      },
    },
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = fakeWindow;

  try {
    const navHistory = await import('../src/features/operation/navigationHistory.ts');
    navHistory.clearCrossNavigationTrail();

    // 1. User is on /solicitacoes (idx=2) with request open and clicks "Ir para cobrança no Caixa"
    const originEntry = navHistory.buildReturnEntryFromMeta('/solicitacoes', {
      office_id: officeA,
      request_id: reqId,
      protocol: 'AT-000012',
      scope: 'mine',
      open_manual_payment: true,
      label: 'Voltar para AT-000012',
    });
    const forwardToCash = navHistory.createForwardReturnState(
      '/solicitacoes',
      { office_id: officeA, request_id: reqId },
      originEntry,
      { office_id: officeA, tab: 'charges', request_id: reqId },
      'team',
      '/caixa',
    );
    navHistory.recordCrossNavigationHop(
      'req-key-1',
      '/solicitacoes',
      '/caixa',
      originEntry,
    );

    // 2. Router advances to /caixa (idx=3) and remembers stack
    historyState.idx = 3;
    historyState.usr = forwardToCash;
    navHistory.rememberReturnStackForKey('cash-key-1', forwardToCash, 'team');

    // 3. User switches tab inside /caixa via replace (NEW location.key, SAME history idx=3, even if state loses return_stack)
    historyState.usr = { office_id: officeA, tab: 'own' };
    const resolved = navHistory.resolveEffectiveReturnTarget(
      'cash-key-after-replace',
      { office_id: officeA, tab: 'own' },
      'team',
      [staffContext],
      '/caixa',
    );
    assert.ok(resolved, 'must still resolve origin request after tab switch replace');
    assert.equal(resolved.target.pathname, '/solicitacoes');
    assert.equal(resolved.location_state.request_id, reqId);
    assert.equal(resolved.location_state.protocol, 'AT-000012');

    // 4. User clicks Voltar -> pops history via navigate(-1) and queues pending overlay
    const calls: unknown[][] = [];
    const mockNavigate = ((...args: unknown[]) => {
      calls.push(args);
    }) as unknown as Parameters<typeof navHistory.navigateToReturnTarget>[0];

    navHistory.navigateToReturnTarget(mockNavigate, '/caixa', resolved);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [-1]);

    const patch = navHistory.consumePendingReturnPatch('/solicitacoes');
    assert.ok(patch);
    assert.equal(patch.request_id, reqId);
    assert.equal(patch.restored_from_return, true);
    assert.equal(navHistory.consumePendingReturnPatch('/solicitacoes'), null);

    // 5. Fallback when no recorded hop exists uses replace: true (zero Back ping-pong trap)
    navHistory.navigateToReturnTarget(mockNavigate, '/caixa', resolved);
    assert.equal(calls.length, 2);
    assert.equal(calls[1][0], '/solicitacoes');
    assert.equal((calls[1][1] as { replace?: boolean }).replace, true);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});


