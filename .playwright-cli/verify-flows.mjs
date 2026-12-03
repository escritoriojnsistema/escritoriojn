import { chromium } from 'playwright';

const BASE = process.env.VERIFY_BASE_URL || 'http://127.0.0.1:3099';
const officeId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const reqId = '33333333-3333-4333-8333-333333333333';
const chargeId = '44444444-4444-4444-8444-444444444444';
const catId = '55555555-5555-4555-8555-555555555555';

const allPermissions = [
  'foundation.access',
  'settings.access',
  'requests.read',
  'requests.read_all',
  'requests.create',
  'requests.update',
  'requests.level1',
  'requests.level2',
  'charges.read',
  'charges.create',
  'cash.read',
  'cash.open',
  'cash.manage',
  'payments.create',
  'files.read',
  'checklists.read',
  'documents.read',
];

function makeWorkflowState(stage, delivered, paymentCleared, events) {
  const orderMap = { inicio: 1, execucao: 2, revisao: 3, pagamento: 4, entrega: 5 };
  const charge = {
    charge_id: chargeId,
    charge_version: 1,
    status: paymentCleared ? 'paid' : 'open',
    due_cents: 15000,
    paid_cents: paymentCleared ? 15000 : 0,
    balance_cents: paymentCleared ? 0 : 15000,
    items_total_cents: 15000,
    payment_cleared: paymentCleared,
  };
  return {
    request_id: reqId,
    office_id: officeId,
    protocol: 'AT-000012',
    origin: 'portal',
    request_status: delivered ? 'concluido' : stage === 'inicio' ? 'aberto' : 'em_atendimento',
    version: 1 + events.length,
    current_stage: stage,
    stage_order: orderMap[stage],
    delivered,
    cancelled: false,
    preintake: false,
    execution_level: 2,
    category_id: catId,
    category_name: 'Documentos',
    category_access_mode: 'edit',
    has_linked_customer: true,
    delivery_channel: delivered ? 'sistema' : null,
    delivered_at: delivered ? '2026-12-03T15:30:00Z' : null,
    delivered_by_name: delivered ? 'Administrador JN' : null,
    delivery_recipient_name: delivered ? 'Maria Oliveira' : null,
    delivery_note: delivered ? 'Disponibilizado no portal do cliente' : null,
    started_at: stage !== 'inicio' ? '2026-12-03T14:00:00Z' : null,
    executed_at: ['revisao', 'pagamento', 'entrega'].includes(stage) ? '2026-12-03T14:20:00Z' : null,
    reviewed_at: ['pagamento', 'entrega'].includes(stage) ? '2026-12-03T14:35:00Z' : null,
    payment_cleared_at: stage === 'entrega' ? '2026-12-03T15:00:00Z' : null,
    charge,
    authority: {
      role_code: 'admin',
      execution_level: 2,
      category_access_mode: 'edit',
      can_execute_category: true,
      can_start_execution: !delivered && stage === 'inicio',
      can_finish_execution: !delivered && stage === 'execucao',
      can_approve_review: !delivered && stage === 'revisao',
      can_return_review: !delivered && stage === 'revisao',
      can_advance_payment: !delivered && stage === 'pagamento' && paymentCleared,
      can_deliver: !delivered && stage === 'entrega' && paymentCleared,
      allowed_delivery_channels: ['sistema', 'presencial'],
      default_delivery_channel: 'sistema',
      payment_blocker: paymentCleared
        ? null
        : 'Existe saldo em aberto na cobrança (R$ 150,00). Registre ou confirme o pagamento no Caixa/Cobranças antes de liberar a entrega.',
      stage_blocker:
        stage === 'pagamento' && !paymentCleared
          ? 'Existe saldo em aberto na cobrança (R$ 150,00). Registre ou confirme o pagamento no Caixa/Cobranças antes de liberar a entrega.'
          : null,
    },
    events,
    portal: false,
  };
}

async function setupSession(page, role, stateBox) {
  const isClient = role === 'client';
  const token = `e30.${Buffer.from(
    JSON.stringify({
      sub: userId,
      exp: Math.floor(Date.now() / 1000) + 3600,
      role: 'authenticated',
      session_id: officeId,
    }),
  ).toString('base64url')}.fixture`;

  await page.addInitScript(
    ({ token, userId, isClient }) => {
      localStorage.setItem(
        'sb-team-ui-auth-token',
        JSON.stringify({
          access_token: token,
          refresh_token: 'fixture',
          token_type: 'bearer',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: {
            id: userId,
            aud: 'authenticated',
            email: isClient ? 'cliente@example.test' : 'admin@example.test',
            app_metadata: {},
            user_metadata: {},
          },
        }),
      );
      localStorage.setItem(
        'jn-auth-portal',
        JSON.stringify({ portal: isClient ? 'client' : 'team', revision: 1 }),
      );
    },
    { token, userId, isClient },
  );

  await page.route('https://team-ui.supabase.co/**', r =>
    r.fulfill({ json: { id: userId, aud: 'authenticated' } }),
  );
  await page.route('**/api/auth/context', r =>
    r.fulfill({
      json: {
        data: {
          user: { id: userId },
          contexts: [
            {
              office_id: officeId,
              user_id: userId,
              office_name: 'Escritório JN',
              display_name: isClient ? 'Maria Oliveira' : 'Administrador JN',
              role_code: role,
              permissions: isClient ? [] : allPermissions,
            },
          ],
        },
      },
    }),
  );
  await page.route('**/api/auth/activity', r =>
    r.fulfill({
      json: {
        data: {
          user_id: userId,
          session_id: officeId,
          idle_minutes: 30,
          server_time: new Date().toISOString(),
          expires_at: new Date(Date.now() + 1800000).toISOString(),
        },
      },
    }),
  );
  await page.route('**/api/notifications/summary', r =>
    r.fulfill({ json: { data: { unread: 0 } } }),
  );
  await page.route('**/api/document-commercial/presence', r =>
    r.fulfill({
      json: {
        data: {
          status: 'available',
          capacity: 5,
          last_seen: new Date().toISOString(),
          session_current: true,
        },
      },
    }),
  );
  await page.route('**/api/document-commercial/request-booked', r =>
    r.fulfill({ json: { data: { booked: false } } }),
  );
  await page.route('**/api/request-archives/deletion-eligibility', r =>
    r.fulfill({
      json: {
        data: {
          eligible: false,
          can_delete: false,
          can_archive: false,
          reasons: [],
          has_charges: true,
        },
      },
    }),
  );

  await page.route('**/api/requests/search', r =>
    r.fulfill({
      json: {
        data: {
          portal: isClient,
          items: [
            {
              id: reqId,
              protocol: 'AT-000012',
              title: 'Certidão e Contrato Rural',
              status: stateBox.delivered ? 'concluido' : stateBox.stage === 'inicio' ? 'aberto' : 'em_atendimento',
              public_status: stateBox.delivered ? 'concluido' : 'em_andamento',
              origin: 'portal',
              priority: 'normal',
              customer_name: 'Maria Oliveira',
              assignee_name: 'Administrador JN',
              category_name: 'Documentos',
              created_at: '2026-12-03T13:00:00Z',
              updated_at: '2026-12-03T14:00:00Z',
            },
          ],
          page: 1,
          page_size: 5,
          total: 1,
        },
      },
    }),
  );

  await page.route(`**/api/requests/${reqId}/detail`, r => {
    if (isClient) {
      return r.fulfill({
        json: {
          data: {
            portal: true,
            id: reqId,
            protocol: 'AT-000012',
            title: 'Certidão e Contrato Rural',
            public_status: stateBox.delivered ? 'concluido' : 'em_andamento',
            message: 'Preciso da certidão atualizada para registro.',
            services: ['Certidão atualizada'],
            assignee_name: 'Administrador JN',
            category_name: 'Documentos',
            category_parent_name: null,
            created_at: '2026-12-03T13:00:00Z',
            updated_at: '2026-12-03T14:00:00Z',
          },
        },
      });
    }
    return r.fulfill({
      json: {
        data: {
          portal: false,
          id: reqId,
          protocol: 'AT-000012',
          title: 'Certidão e Contrato Rural',
          status: stateBox.delivered ? 'concluido' : stateBox.stage === 'inicio' ? 'aberto' : 'em_atendimento',
          public_status: stateBox.delivered ? 'concluido' : 'em_andamento',
          origin: 'portal',
          priority: 'normal',
          priority_reason: null,
          version: 1 + stateBox.events.length,
          customer_id: '66666666-6666-4666-8666-666666666666',
          customer_name: 'Maria Oliveira',
          assignee_id: userId,
          assignee_name: 'Administrador JN',
          created_by_name: 'Maria Oliveira',
          category_id: catId,
          category_name: 'Documentos',
          category_parent_name: null,
          execution_level: 2,
          category_access_mode: 'edit',
          message: 'Preciso da certidão atualizada para registro.',
          items: [
            {
              id: '77777777-7777-4777-8777-777777777777',
              snapshot: {
                version: 1,
                quantity: 1,
                unit_price_cents: 15000,
                total_cents: 15000,
                adjustment: { kind: 'none', value: 0, reason: '' },
                definition: { name: 'Certidão atualizada', unit: 'unidade', fields: [] },
              },
              fields: {},
              participant_ids: [],
              checklist: [],
            },
          ],
          history: [],
          history_total: 0,
          can_update: true,
          can_cancel: true,
          can_transfer: true,
          can_reclaim: false,
          following_only: false,
          preintake: false,
          created_at: '2026-12-03T13:00:00Z',
          updated_at: '2026-12-03T14:00:00Z',
        },
      },
    });
  });

  await page.route(`**/api/requests/${reqId}/workflow/state`, r => {
    const wf = makeWorkflowState(
      stateBox.stage,
      stateBox.delivered,
      stateBox.paymentCleared,
      stateBox.events,
    );
    if (isClient) {
      wf.portal = true;
      wf.authority = {
        ...wf.authority,
        role_code: 'client',
        can_execute_category: false,
        can_start_execution: false,
        can_finish_execution: false,
        can_approve_review: false,
        can_return_review: false,
        can_advance_payment: false,
        can_deliver: false,
        stage_blocker: null,
      };
      wf.events = [];
    }
    return r.fulfill({ json: { data: wf } });
  });

  await page.route(`**/api/requests/${reqId}/workflow/transition`, async r => {
    const body = r.request().postDataJSON();
    const action = body.transition.action;
    const from = stateBox.stage;
    if (action === 'start_execution') stateBox.stage = 'execucao';
    else if (action === 'submit_review') stateBox.stage = 'revisao';
    else if (action === 'approve_review') stateBox.stage = 'pagamento';
    else if (action === 'return_to_execution') stateBox.stage = 'execucao';
    else if (action === 'confirm_payment_gate') stateBox.stage = 'entrega';
    else if (action === 'confirm_delivery') {
      stateBox.stage = 'entrega';
      stateBox.delivered = true;
    }
    stateBox.events = [
      {
        id: `88888888-8888-4888-8888-${String(stateBox.events.length + 1).padStart(12, '0')}`,
        action,
        from_stage: from,
        to_stage: stateBox.stage,
        actor_id: userId,
        actor_name: 'Administrador JN',
        actor_role: 'admin',
        note: body.transition.note || '',
        delivery_channel: body.transition.delivery_channel || null,
        recipient_name: body.transition.recipient_name || null,
        created_at: new Date().toISOString(),
      },
      ...stateBox.events,
    ];
    return r.fulfill({
      json: {
        data: makeWorkflowState(
          stateBox.stage,
          stateBox.delivered,
          stateBox.paymentCleared,
          stateBox.events,
        ),
      },
    });
  });

  await page.route('**/api/charges/search', r =>
    r.fulfill({
      json: {
        data: {
          items: [
            {
              id: chargeId,
              request_id: reqId,
              protocol: 'AT-000012',
              title: 'Certidão e Contrato Rural',
              customer_name: 'Maria Oliveira',
              status: stateBox.paymentCleared ? 'paid' : 'open',
              due_cents: 15000,
              allocated_cents: stateBox.paymentCleared ? 15000 : 0,
              balance_cents: stateBox.paymentCleared ? 0 : 15000,
              version: 1,
            },
          ],
          total: 1,
          page: 1,
          page_size: 5,
        },
      },
    }),
  );

  await page.route('**/api/charges/view', r =>
    r.fulfill({
      json: {
        data: {
          request_id: reqId,
          protocol: 'AT-000012',
          title: 'Certidão e Contrato Rural',
          customer_name: 'Maria Oliveira',
          request_status: 'em_atendimento',
          origin: 'portal',
          items_total_cents: 15000,
          items: [
            {
              request_item_id: '77777777-7777-4777-8777-777777777777',
              name: 'Certidão atualizada',
              quantity: 1,
              unit_price_cents: 15000,
              total_cents: 15000,
              adjustment: { kind: 'none', value: 0, reason: '' },
            },
          ],
          charge: {
            id: chargeId,
            request_id: reqId,
            version: 1,
            status: stateBox.paymentCleared ? 'paga' : 'aberta',
            original_cents: 15000,
            due_cents: 15000,
            allocated_cents: stateBox.paymentCleared ? 15000 : 0,
            balance_cents: stateBox.paymentCleared ? 0 : 15000,
            due_date: '2026-12-10',
            created_at: '2026-12-03T13:00:00Z',
            updated_at: '2026-12-03T14:00:00Z',
            can_adjust: true,
            can_cancel: true,
            installments: [],
            history: [],
            history_total: 0,
          },
          can_create: false,
          can_receive: true,
          can_refund: false,
          can_adjust: true,
          can_cancel: true,
        },
      },
    }),
  );

  await page.route(`**/api/charges/${reqId}/detail`, r =>
    r.fulfill({
      json: {
        data: {
          request_id: reqId,
          protocol: 'AT-000012',
          title: 'Certidão e Contrato Rural',
          customer_name: 'Maria Oliveira',
          request_status: 'em_atendimento',
          origin: 'portal',
          items_total_cents: 15000,
          items: [
            {
              request_item_id: '77777777-7777-4777-8777-777777777777',
              name: 'Certidão atualizada',
              quantity: 1,
              unit_price_cents: 15000,
              total_cents: 15000,
              adjustment: { kind: 'none', value: 0, reason: '' },
            },
          ],
          charge: {
            id: chargeId,
            request_id: reqId,
            version: 1,
            status: stateBox.paymentCleared ? 'paga' : 'aberta',
            original_cents: 15000,
            due_cents: 15000,
            allocated_cents: stateBox.paymentCleared ? 15000 : 0,
            balance_cents: stateBox.paymentCleared ? 0 : 15000,
            due_date: '2026-12-10',
            created_at: '2026-12-03T13:00:00Z',
            updated_at: '2026-12-03T14:00:00Z',
            can_adjust: true,
            can_cancel: true,
            installments: [],
            history: [],
            history_total: 0,
          },
          can_create: false,
          can_receive: true,
          can_refund: false,
          can_adjust: true,
          can_cancel: true,
        },
      },
    }),
  );

  await page.route('**/api/cash/dashboard', r =>
    r.fulfill({
      json: {
        data: {
          office_id: officeId,
          can_open: true,
          can_manage: true,
          can_read_all: true,
          own_open_session: null,
          open_sessions: [],
          recent_sessions: [],
          total: 0,
          page: 1,
          page_size: 5,
        },
      },
    }),
  );

  await page.route('**/api/cash/configuration', r =>
    r.fulfill({
      json: {
        data: {
          accounts: [],
          methods: [],
          accounts_total: 0,
          methods_total: 0,
          page: 1,
          page_size: 5,
        },
      },
    }),
  );

  await page.route('**/api/portal-returns/state', r =>
    r.fulfill({ json: { data: { visible: false, can_act: false, items: [] } } }),
  );
  await page.route('**/api/editorial-review/request-status', r =>
    r.fulfill({ json: { data: { visible: false } } }),
  );
}

async function assertNoOverflow(page, label, maxWidth) {
  const metrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  if (metrics.scrollWidth > maxWidth + 1) {
    throw new Error(
      `Horizontal overflow on ${label}: scrollWidth=${metrics.scrollWidth} > ${maxWidth}`,
    );
  }
}

async function run() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  const errors = [];
  try {
    // 1. DESKTOP FULL SEQUENTIAL WORKFLOW + CROSS-SCREEN RETURN NAVIGATION
    const ctxDesktop = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctxDesktop.newPage();
    page.on('pageerror', e => errors.push(`desktop pageerror: ${e.message}`));
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('WebSocket')) {
        errors.push(`desktop console.error: ${m.text()}`);
      }
    });

    const stateBox = {
      stage: 'inicio',
      delivered: false,
      paymentCleared: false,
      events: [],
    };
    await setupSession(page, 'admin', stateBox);

    await page.goto(`${BASE}/solicitacoes`);
    await page.getByRole('button', { name: 'Ver solicitação AT-000012' }).click();
    await page.locator('[data-workflow-stage="inicio"]').waitFor({ timeout: 10000 });
    await assertNoOverflow(page, 'desktop-stage1', 1440);
    await page.screenshot({ path: '.playwright-cli/verify-desktop-stage1.png' });

    // Advance Stage 1 -> Stage 2
    await page.getByRole('button', { name: 'Iniciar execução' }).click();
    await page.locator('[data-workflow-stage="execucao"]').waitFor({ timeout: 10000 });

    // Advance Stage 2 -> Stage 3
    await page.getByRole('button', { name: 'Concluir execução e enviar para revisão' }).click();
    await page.locator('[data-workflow-stage="revisao"]').waitFor({ timeout: 10000 });

    // Advance Stage 3 -> Stage 4 (Pagamento)
    await page.getByRole('button', { name: 'Aprovar revisão e ir para pagamento' }).click();
    await page.locator('[data-workflow-stage="pagamento"]').waitFor({ timeout: 10000 });
    await assertNoOverflow(page, 'desktop-stage4-payment', 1440);
    await page.screenshot({ path: '.playwright-cli/verify-desktop-stage4-payment.png' });

    // Verify payment gate button is NOT actionable while unpaid
    const payGateBtn = page.getByRole('button', { name: 'Confirmar pagamento e liberar entrega' });
    if ((await payGateBtn.count()) > 0 && !(await payGateBtn.isDisabled())) {
      throw new Error('Payment gate button should not be enabled while balance_cents > 0');
    }

    // CLICK "Ir para Cobranças" from Stage 4 -> MUST land on /cobrancas with visible "Voltar para AT-000012"
    await page.locator('.workflow-stepper').getByRole('link', { name: 'Ir para Cobranças' }).click();
    await page.waitForURL(/\/cobrancas$/, { timeout: 10000 });
    const originBack = page.locator('a[data-return-origin="true"]');
    await originBack.waitFor({ state: 'visible', timeout: 10000 });
    const backText = (await originBack.innerText()).trim();
    if (!backText.includes('AT-000012')) {
      throw new Error(`Expected return origin button to mention AT-000012, got: ${backText}`);
    }
    await assertNoOverflow(page, 'desktop-charges-back', 1440);
    await page.screenshot({ path: '.playwright-cli/verify-desktop-charges-back.png' });

    // CLICK "Voltar para AT-000012" -> MUST return to /solicitacoes WITH AT-000012 OPEN (NOT /caixa!)
    await originBack.click();
    await page.waitForURL(/\/solicitacoes$/, { timeout: 10000 });
    await page.locator('[data-workflow-stage="pagamento"]').waitFor({ timeout: 10000 });
    const protoText = await page.locator('.requests-detail-protocol').innerText();
    if (protoText.trim() !== 'AT-000012') {
      throw new Error(`Expected AT-000012 to stay open after return, got: ${protoText}`);
    }

    // Now settle payment and unlock Stage 5 (Entrega)
    stateBox.paymentCleared = true;
    await page.getByRole('button', { name: 'Atualizar etapas do fluxo' }).click();
    await page.getByRole('button', { name: 'Confirmar pagamento e liberar entrega' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Confirmar pagamento e liberar entrega' }).click();
    await page.locator('[data-workflow-stage="entrega"]').waitFor({ timeout: 10000 });
    await assertNoOverflow(page, 'desktop-stage5-delivery', 1440);
    await page.screenshot({ path: '.playwright-cli/verify-desktop-stage5-delivery.png' });

    // Confirm delivery (default channel 'sistema' for portal origin)
    await page.locator('.workflow-confirm-check input[type="checkbox"]').check();
    await page.getByRole('button', { name: 'Confirmar entrega e concluir solicitação' }).click();
    await page.locator('[data-workflow-delivered="true"]').waitFor({ timeout: 10000 });
    await page.screenshot({ path: '.playwright-cli/verify-desktop-delivered.png' });
    await ctxDesktop.close();

    // 2. MOBILE (390x844) STAFF FLOW + CROSS-SCREEN RETURN NAVIGATION
    const ctxMobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const mPage = await ctxMobile.newPage();
    mPage.on('pageerror', e => errors.push(`mobile pageerror: ${e.message}`));
    mPage.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('WebSocket')) {
        errors.push(`mobile console.error: ${m.text()}`);
      }
    });
    const mState = {
      stage: 'pagamento',
      delivered: false,
      paymentCleared: false,
      events: [],
    };
    await setupSession(mPage, 'admin', mState);
    await mPage.goto(`${BASE}/solicitacoes`);
    await mPage.getByRole('button', { name: 'Ver solicitação AT-000012' }).click();
    await mPage.locator('[data-workflow-stage="pagamento"]').waitFor({ timeout: 10000 });
    await assertNoOverflow(mPage, 'mobile-workflow', 390);
    await mPage.screenshot({ path: '.playwright-cli/verify-mobile-workflow.png' });

    // Go to Cobranças on mobile and verify touch target >= 44px and return to AT-000012
    await mPage.locator('.workflow-stepper').getByRole('link', { name: 'Ir para Cobranças' }).click();
    await mPage.waitForURL(/\/cobrancas$/, { timeout: 10000 });
    const mBack = mPage.locator('a[data-return-origin="true"]');
    await mBack.waitFor({ state: 'visible', timeout: 10000 });
    const box = await mBack.boundingBox();
    if (!box || box.height < 43) {
      throw new Error(`Mobile back button touch target too small: ${JSON.stringify(box)}`);
    }
    await assertNoOverflow(mPage, 'mobile-charges-back', 390);
    await mPage.screenshot({ path: '.playwright-cli/verify-mobile-charges-back.png' });

    await mBack.click();
    await mPage.waitForURL(/\/solicitacoes$/, { timeout: 10000 });
    await mPage.locator('[data-workflow-stage="pagamento"]').waitFor({ timeout: 10000 });
    await ctxMobile.close();

    // 3. MOBILE (390x844) CLIENT PORTAL READ-ONLY 5-STAGE VIEW
    const ctxPortal = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const pPage = await ctxPortal.newPage();
    pPage.on('pageerror', e => errors.push(`portal pageerror: ${e.message}`));
    const pState = {
      stage: 'revisao',
      delivered: false,
      paymentCleared: false,
      events: [],
    };
    await setupSession(pPage, 'client', pState);
    await pPage.goto(`${BASE}/minhas-solicitacoes`);
    await pPage.getByRole('button', { name: 'Ver solicitação AT-000012' }).click();
    await pPage.locator('[data-workflow-stage="revisao"]').waitFor({ timeout: 10000 });
    await assertNoOverflow(pPage, 'mobile-portal', 390);
    // Ensure client portal does NOT expose internal staff buttons
    const staffBtnCount = await pPage.getByRole('button', { name: /Aprovar revisão|Iniciar execução/ }).count();
    if (staffBtnCount > 0) {
      throw new Error('Client portal leaked internal staff workflow buttons!');
    }
    await pPage.screenshot({ path: '.playwright-cli/verify-mobile-portal.png' });
    await ctxPortal.close();

    if (errors.length > 0) {
      throw new Error(`Console/page errors detected:\n${errors.join('\n')}`);
    }
    console.log('ALL_BROWSER_VERIFICATIONS_PASSED');
  } finally {
    await browser.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
