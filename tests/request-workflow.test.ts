import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import {
  allowedDeliveryChannelsForOrigin,
  defaultDeliveryChannelForOrigin,
  deriveInitialWorkflowStage,
  evaluateWorkflowAuthority,
  isValidWorkflowTransition,
  validWorkflowTransitionInput,
  type RequestWorkflowChargeSummary,
  type RequestWorkflowState,
} from '../shared/requestWorkflow';
import { auditActionLabel } from '../shared/governance';
import { app } from '../server/app.js';

const officeId = '00000000-0000-4000-8000-000000000101';
const requestId = '00000000-0000-4000-8000-000000000201';
const userId = '00000000-0000-4000-8000-000000000301';
const idemKey = '00000000-0000-4000-8000-000000000401';

const openCharge: RequestWorkflowChargeSummary = {
  charge_id: '00000000-0000-4000-8000-000000000601',
  charge_version: 1,
  status: 'open',
  due_cents: 15000,
  paid_cents: 0,
  balance_cents: 15000,
  items_total_cents: 15000,
  payment_cleared: false,
};

const paidCharge: RequestWorkflowChargeSummary = {
  ...openCharge,
  status: 'paid',
  paid_cents: 15000,
  balance_cents: 0,
  payment_cleared: true,
};

test('requestWorkflow: sequência estrita 5 etapas (inicio -> execucao -> revisao -> pagamento -> entrega)', () => {
  assert.equal(
    isValidWorkflowTransition('inicio', false, false, 'start_execution'),
    true,
  );
  assert.equal(
    isValidWorkflowTransition('execucao', false, false, 'submit_review'),
    true,
  );
  assert.equal(
    isValidWorkflowTransition('revisao', false, false, 'approve_review'),
    true,
  );
  assert.equal(
    isValidWorkflowTransition('revisao', false, false, 'return_to_execution'),
    true,
  );
  assert.equal(
    isValidWorkflowTransition('pagamento', false, false, 'confirm_payment_gate'),
    true,
  );
  assert.equal(
    isValidWorkflowTransition('entrega', false, false, 'confirm_delivery'),
    true,
  );

  // Out-of-order jumps MUST be rejected
  assert.equal(
    isValidWorkflowTransition('inicio', false, false, 'submit_review'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('inicio', false, false, 'approve_review'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('inicio', false, false, 'confirm_payment_gate'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('inicio', false, false, 'confirm_delivery'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('execucao', false, false, 'approve_review'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('execucao', false, false, 'confirm_delivery'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('revisao', false, false, 'confirm_delivery'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('pagamento', false, false, 'confirm_delivery'),
    false,
  );

  // Delivered or cancelled cannot transition
  assert.equal(
    isValidWorkflowTransition('entrega', true, false, 'confirm_delivery'),
    false,
  );
  assert.equal(
    isValidWorkflowTransition('inicio', false, true, 'start_execution'),
    false,
  );
});

test('requestWorkflow: valida inputs de transição (devolução exige nota >= 5 chars; entrega exige confirmação)', () => {
  assert.equal(
    validWorkflowTransitionInput({
      expected_version: 1,
      action: 'start_execution',
    }),
    true,
  );
  assert.equal(
    validWorkflowTransitionInput({
      expected_version: 2,
      action: 'return_to_execution',
      note: 'abc',
    }),
    false,
  );
  assert.equal(
    validWorkflowTransitionInput({
      expected_version: 2,
      action: 'return_to_execution',
      note: 'Falta assinatura do requerente',
    }),
    true,
  );
  assert.equal(
    validWorkflowTransitionInput({
      expected_version: 4,
      action: 'confirm_delivery',
      delivery_channel: 'sistema',
      confirm_recipient: false,
    }),
    false,
  );
  assert.equal(
    validWorkflowTransitionInput({
      expected_version: 4,
      action: 'confirm_delivery',
      delivery_channel: 'sistema',
      confirm_recipient: true,
      recipient_name: 'Maria Silva',
    }),
    true,
  );
});

test('requestWorkflow: respeita hierarquia (owner/admin/employee), nível da categoria, acesso por categoria e pré-atendimento', () => {
  // Employee without level1 permission cannot execute level 1 category
  const empNoLevel = evaluateWorkflowAuthority({
    role_code: 'employee',
    permissions: ['requests.read', 'requests.update'],
    execution_level: 1,
    category_access_mode: null,
    can_update: true,
    preintake: false,
    origin: 'portal',
    has_linked_customer: true,
    current_stage: 'inicio',
    delivered: false,
    cancelled: false,
    charge: openCharge,
  });
  assert.equal(empNoLevel.can_start_execution, false);
  assert.ok(empNoLevel.stage_blocker);

  // Owner CAN execute level 1 category
  const ownerLvl1 = evaluateWorkflowAuthority({
    role_code: 'owner',
    permissions: ['requests.read', 'requests.update'],
    execution_level: 1,
    category_access_mode: null,
    can_update: true,
    preintake: false,
    origin: 'portal',
    has_linked_customer: true,
    current_stage: 'inicio',
    delivered: false,
    cancelled: false,
    charge: openCharge,
  });
  assert.equal(ownerLvl1.can_start_execution, true);
  assert.equal(ownerLvl1.stage_blocker, null);

  // Employee with category_access_mode='read' blocked from execution
  const readOnlyEmp = evaluateWorkflowAuthority({
    role_code: 'employee',
    permissions: ['requests.read', 'requests.update', 'requests.level1'],
    execution_level: 1,
    category_access_mode: 'read',
    can_update: true,
    preintake: false,
    origin: 'presencial',
    has_linked_customer: false,
    current_stage: 'execucao',
    delivered: false,
    cancelled: false,
    charge: openCharge,
  });
  assert.equal(readOnlyEmp.can_finish_execution, false);
  assert.ok(readOnlyEmp.stage_blocker);

  // Preintake locks execution even for owner until handoff
  const preintakeLock = evaluateWorkflowAuthority({
    role_code: 'owner',
    permissions: ['requests.read', 'requests.update'],
    execution_level: 1,
    category_access_mode: 'edit',
    can_update: true,
    preintake: true,
    origin: 'presencial',
    has_linked_customer: false,
    current_stage: 'inicio',
    delivered: false,
    cancelled: false,
    charge: openCharge,
  });
  assert.equal(preintakeLock.can_start_execution, false);
  assert.match(preintakeLock.stage_blocker ?? '', /pré-atendimento/i);

  // Payment gate blocks advancement while charge balance > 0
  const unpaidGate = evaluateWorkflowAuthority({
    role_code: 'admin',
    permissions: ['requests.read', 'requests.update', 'cash.read', 'charges.read'],
    execution_level: 2,
    category_access_mode: 'edit',
    can_update: true,
    preintake: false,
    origin: 'portal',
    has_linked_customer: true,
    current_stage: 'pagamento',
    delivered: false,
    cancelled: false,
    charge: openCharge,
  });
  assert.equal(unpaidGate.can_advance_payment, false);
  assert.match(unpaidGate.stage_blocker ?? '', /Caixa|saldo|cobrança/i);

  // Payment gate unlocks once payment_cleared === true
  const paidGate = evaluateWorkflowAuthority({
    role_code: 'admin',
    permissions: ['requests.read', 'requests.update', 'cash.read', 'charges.read'],
    execution_level: 2,
    category_access_mode: 'edit',
    can_update: true,
    preintake: false,
    origin: 'portal',
    has_linked_customer: true,
    current_stage: 'pagamento',
    delivered: false,
    cancelled: false,
    charge: paidCharge,
  });
  assert.equal(paidGate.can_advance_payment, true);
  assert.equal(paidGate.stage_blocker, null);
});

test('requestWorkflow: canais de entrega respeitam a origem (digital, retirada presencial e presencial imediata)', () => {
  assert.deepEqual(allowedDeliveryChannelsForOrigin('portal', true), [
    'sistema',
    'retirada_presencial',
  ]);
  assert.equal(defaultDeliveryChannelForOrigin('portal'), 'sistema');

  assert.deepEqual(allowedDeliveryChannelsForOrigin('presencial', false), [
    'presencial_imediata',
    'retirada_presencial',
  ]);
  assert.deepEqual(allowedDeliveryChannelsForOrigin('presencial', true), [
    'presencial_imediata',
    'retirada_presencial',
    'sistema',
  ]);
  assert.equal(
    defaultDeliveryChannelForOrigin('presencial'),
    'presencial_imediata',
  );

  assert.deepEqual(allowedDeliveryChannelsForOrigin('whatsapp', true), [
    'retirada_presencial',
    'sistema',
    'presencial_imediata',
    'whatsapp',
  ]);
  assert.equal(
    defaultDeliveryChannelForOrigin('whatsapp'),
    'retirada_presencial',
  );
});

test('SQL migrations 20261203120000 e 20261203150000 cumprem contratos de segurança, 3 cenários de entrega e auditoria', () => {
  const sql = readFileSync(
    'supabase/migrations/20261203120000_request_sequential_workflow.sql',
    'utf8',
  );
  assert.match(sql, /CREATE TABLE (?:IF NOT EXISTS )?private\.request_workflow_steps/);
  assert.match(sql, /CREATE TABLE (?:IF NOT EXISTS )?private\.request_workflow_events/);
  assert.match(
    sql,
    /CREATE TABLE (?:IF NOT EXISTS )?private\.request_workflow_commands/,
  );
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(
    sql,
    /REVOKE ALL ON (?:TABLE )?private\.request_workflow_steps FROM PUBLIC, anon, authenticated, service_role/,
  );
  assert.match(
    sql,
    /CREATE (?:OR REPLACE )?FUNCTION public\.request_workflow_state[\s\S]+SECURITY INVOKER[\s\S]+SET search_path = ''/,
  );
  assert.match(
    sql,
    /CREATE (?:OR REPLACE )?FUNCTION public\.request_workflow_transition[\s\S]+SECURITY INVOKER[\s\S]+SET search_path = ''/,
  );
  assert.match(sql, /NOTIFY pgrst, 'reload schema'/);

  const sql2 = readFileSync(
    'supabase/migrations/20261203150000_request_workflow_delivery_and_enforcement.sql',
    'utf8',
  );
  assert.match(sql2, /retirada_presencial/);
  assert.match(sql2, /presencial_imediata/);
  assert.match(sql2, /SECURITY DEFINER[\s\S]+SET search_path = ''/);
  assert.match(sql2, /NOTIFY pgrst, 'reload schema'/);

  for (const action of [
    'requests.workflow_started',
    'requests.workflow_executed',
    'requests.workflow_reviewed',
    'requests.workflow_returned',
    'requests.workflow_payment_cleared',
    'requests.workflow_delivered',
  ]) {
    const label = auditActionLabel(action);
    assert.ok(
      label !== action && label.length > 0,
      `Missing Portuguese audit label for ${action}`,
    );
  }
});

test('API /api/requests/:id/workflow/state e /workflow/transition validam entrada e mapeiam erros com segurança', async () => {
  let mode: 'ok' | 'payment_pending' | 'forbidden' = 'ok';
  const baseState: RequestWorkflowState = {
    request_id: requestId,
    office_id: officeId,
    protocol: 'AT-000012',
    origin: 'portal',
    request_status: 'em_atendimento',
    version: 2,
    current_stage: 'execucao',
    stage_order: 2,
    delivered: false,
    cancelled: false,
    preintake: false,
    execution_level: 2,
    category_id: '00000000-0000-4000-8000-000000000701',
    category_name: 'Documentos',
    category_access_mode: 'edit',
    has_linked_customer: true,
    delivery_channel: null,
    delivered_at: null,
    delivered_by_name: null,
    delivery_recipient_name: null,
    delivery_note: null,
    started_at: '2026-12-03T10:00:00Z',
    executed_at: null,
    reviewed_at: null,
    payment_cleared_at: null,
    charge: openCharge,
    authority: {
      role_code: 'admin',
      execution_level: 2,
      category_access_mode: 'edit',
      can_execute_category: true,
      can_start_execution: false,
      can_finish_execution: true,
      can_approve_review: false,
      can_return_review: false,
      can_advance_payment: false,
      can_deliver: false,
      allowed_delivery_channels: ['sistema', 'presencial'],
      default_delivery_channel: 'sistema',
      payment_blocker: 'Saldo em aberto',
      stage_blocker: null,
    },
    events: [
      {
        id: '00000000-0000-4000-8000-000000000501',
        action: 'start_execution',
        from_stage: 'inicio',
        to_stage: 'execucao',
        actor_id: userId,
        actor_name: 'Admin Teste',
        actor_role: 'admin',
        note: 'Iniciado',
        delivery_channel: null,
        recipient_name: null,
        created_at: '2026-12-03T10:00:00Z',
      },
    ],
    portal: false,
  };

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
    if (mode === 'payment_pending') {
      res.statusCode = 409;
      res.end(
        JSON.stringify({ code: 'PT409', message: 'WORKFLOW_PAYMENT_PENDING' }),
      );
      return;
    }
    if (mode === 'forbidden') {
      res.statusCode = 403;
      res.end(
        JSON.stringify({
          code: 'PT403',
          message: 'WORKFLOW_FORBIDDEN',
        }),
      );
      return;
    }
    if (req.url?.endsWith('request_workflow_state')) {
      res.end(JSON.stringify(baseState));
      return;
    }
    if (req.url?.endsWith('request_workflow_transition')) {
      res.end(
        JSON.stringify({
          ...baseState,
          version: 3,
          current_stage: 'revisao',
          stage_order: 3,
        }),
      );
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
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/requests`;
  const headers = {
    Authorization: 'Bearer test-token',
    'Content-Type': 'application/json',
  };

  try {
    assert.equal(
      (
        await fetch(`${base}/${requestId}/workflow/state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ office_id: officeId }),
        })
      ).status,
      401,
    );

    const st = await fetch(`${base}/${requestId}/workflow/state`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ office_id: officeId }),
    });
    assert.equal(st.status, 200);
    const stJson = await st.json();
    assert.equal(stJson.data.current_stage, 'execucao');
    assert.equal(stJson.data.charge.balance_cents, 15000);

    const badReason = await fetch(`${base}/${requestId}/workflow/transition`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        office_id: officeId,
        idempotency_key: idemKey,
        transition: {
          expected_version: 2,
          action: 'return_to_execution',
          note: 'oi',
        },
      }),
    });
    assert.equal(badReason.status, 422);

    const ok = await fetch(`${base}/${requestId}/workflow/transition`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        office_id: officeId,
        idempotency_key: idemKey,
        transition: {
          expected_version: 2,
          action: 'submit_review',
          note: 'Concluído',
        },
      }),
    });
    assert.equal(ok.status, 200);
    const okJson = await ok.json();
    assert.equal(okJson.data.current_stage, 'revisao');

    mode = 'payment_pending';
    const pending = await fetch(`${base}/${requestId}/workflow/transition`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        office_id: officeId,
        idempotency_key: idemKey,
        transition: {
          expected_version: 3,
          action: 'confirm_payment_gate',
        },
      }),
    });
    assert.equal(pending.status, 409);
    const pendingJson = await pending.json();
    assert.equal(pendingJson.error.code, 'WORKFLOW_PAYMENT_PENDING');

    mode = 'forbidden';
    const forb = await fetch(`${base}/${requestId}/workflow/transition`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        office_id: officeId,
        idempotency_key: idemKey,
        transition: {
          expected_version: 3,
          action: 'approve_review',
        },
      }),
    });
    assert.equal(forb.status, 403);
    const forbJson = await forb.json();
    assert.equal(forbJson.error.code, 'WORKFLOW_FORBIDDEN');

    const bypass = await fetch(`${base}/${requestId}/actions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        office_id: officeId,
        expected_version: 3,
        mutation: {
          kind: 'status',
          status: 'concluido',
          reason: 'Tentativa de pular etapas do fluxo',
        },
      }),
    });
    assert.equal(bypass.status, 409);
    const bypassJson = await bypass.json();
    assert.equal(bypassJson.error.code, 'WORKFLOW_INVALID_TRANSITION');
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

test('requestWorkflow: aguardando_responsavel inicia na Etapa 1 (Início) e migration bloqueia atalhos fora de ordem', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');

  assert.deepEqual(deriveInitialWorkflowStage('aguardando_responsavel'), {
    stage: 'inicio',
    delivered: false,
    cancelled: false,
  });

  const sql = readFileSync(
    join(
      process.cwd(),
      'supabase/migrations/20261203180000_request_workflow_strict_enforcement.sql',
    ),
    'utf8',
  );
  assert.match(sql, /''aberto'',\s*''aguardando_responsavel''/);
  assert.match(sql, /WORKFLOW_INVALID_TRANSITION/);
  assert.match(sql, /Atendimento rapido concluido/);
  assert.match(sql, /NOTIFY pgrst, 'reload schema';/);
});

