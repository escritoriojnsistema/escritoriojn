import {test,expect,type Page} from '@playwright/test';
import type {CashConfiguration,CashDashboard,CashSession} from '../../shared/cash';
test.skip(!process.env.TEAM_UI_CONTRACT,'Fictitious local UI contract.');
test.beforeEach(async({page})=>{await page.route('**/api/document-commercial/presence',r=>r.fulfill({json:{data:{status:'offline',capacity:1,last_seen:null,session_current:false}}}));await page.route('**/api/document-workflow/cash-queue',r=>r.fulfill({json:{data:{items:[],total:0,page:1,page_size:5}}}));});
const office='11111111-1111-4111-8111-111111111111',user='22222222-2222-4222-8222-222222222222',unit='33333333-3333-4333-8333-333333333333',account='44444444-4444-4444-8444-444444444444',bank='55555555-5555-4555-8555-555555555555';
const config:CashConfiguration={units:[{id:unit,name:'Unidade Fictícia',active:true,version:1}],accounts:[{id:account,unit_id:unit,name:'Espécie Fictícia',type:'cash',active:true,version:1},{id:bank,unit_id:unit,name:'Destino Digital Fictício',type:'digital',active:true,version:1}],payment_methods:[{id:'66666666-6666-4666-8666-666666666666',unit_id:unit,name:'PIX Fictício',type:'pix',destination_account_id:bank,active:true,version:1}],units_total:1,accounts_total:2,payment_methods_total:1,page:1,page_size:50,unit_id:null};
const empty:CashDashboard={sessions:[],total:0,page:1,page_size:3,scope:'own',can_open:true,can_manage:true,can_read_all:true};
const session:CashSession={id:'77777777-7777-4777-8777-777777777777',unit_id:unit,unit_name:'Unidade Fictícia',cash_account_id:account,account_name:'Espécie Fictícia',operator_name:'Pessoa Fictícia',is_self:true,status:'open',opened_at:'2026-10-22T14:00:00Z',opening_cents:10000,numerario_cents:10000,received_cents:0};
async function setup(page:Page,role='owner',dashboard=empty,extraPermissions:string[]=[]){
 const token=`e30.${Buffer.from(JSON.stringify({sub:user,exp:Math.floor(Date.now()/1000)+3600,role:'authenticated',session_id:office})).toString('base64url')}.fixture`;
 await page.addInitScript(({token,user})=>localStorage.setItem('sb-team-ui-auth-token',JSON.stringify({access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:user,aud:'authenticated',email:'fixture@example.test',app_metadata:{},user_metadata:{}}})),{token,user});
 await page.route('https://team-ui.supabase.co/**',r=>r.fulfill({json:{id:user,aud:'authenticated'}}));await page.route('**/api/auth/context',r=>r.fulfill({json:{data:{user:{id:user},contexts:[{office_id:office,user_id:user,office_name:'Escritório Fictício',display_name:'Pessoa Fictícia',role_code:role,permissions:['foundation.access','users.manage','cash.read','cash.open',...extraPermissions,...(role==='owner'?['cash.manage','cash.read_all']:[])]}]}}}));
 await page.route('**/api/notifications/summary',r=>r.fulfill({json:{data:{unread:0}}}));
 await page.route('**/api/cash/dashboard',r=>r.fulfill({json:{data:{...dashboard,scope:r.request().postDataJSON().scope,can_manage:role==='owner',can_read_all:role==='owner'}}}));
 await page.route('**/api/cash/configuration',r=>r.fulfill({json:{data:config}}));
}
for(const role of ['owner','admin','employee'])for(const width of [360,1440])test(`cash14: ${role} abre somente próprio caixa ${width}`,async({page})=>{
 await page.setViewportSize({width,height:width===360?640:900});await setup(page,role);let body:Record<string,unknown>|undefined;
 await page.route('**/api/cash/open',r=>{body=r.request().postDataJSON();return r.fulfill({json:{data:{...empty,sessions:[session],total:1,can_manage:role==='owner',can_read_all:role==='owner'}}});});
 await page.goto('/caixa');await expect(page.getByRole('heading',{name:'Caixa',exact:true})).toBeVisible();await page.getByLabel('Fundo inicial (R$)',{exact:true}).fill('100,00');await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();await expect(page.getByText('Dinheiro em espécie',{exact:true})).toBeVisible();await expect(page.getByText('R$ 100,00',{exact:true}).first()).toBeVisible();await expect(page.getByText(/Carregando|Salvando|Aguarde/)).toHaveCount(0);expect(body).toMatchObject({office_id:office,unit_id:unit,cash_account_id:account,opening_cents:10000});expect(Object.keys(body!)).not.toContain('operator_id');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);if(width===360){expect(await page.getByRole('navigation',{name:'Atalhos do aplicativo'}).getByRole('link').count()).toBeLessThanOrEqual(4);if(process.env.JN_CASH_CAPTURE)await page.screenshot({path:`docs/evidencias/etapa-14/caixa-${role}-${width}.png`,fullPage:true});}if(role!=='owner'){await expect(page.getByRole('tab',{name:'Consolidação'})).toHaveCount(0);await expect(page.getByRole('tab',{name:'Configuração'})).toHaveCount(0);}
});
for(const width of [320,360,768,1440,1920])test(`cash14: largura da Equipe e ausência de cortes ${width}`,async({page})=>{
 await page.setViewportSize({width,height:width<=360?640:900});await setup(page);await page.route('**/api/team/**',r=>r.fulfill({json:{data:{scope:{role_code:'owner',allowed_roles:['employee'],allowed_permissions:['foundation.access'],can_create_owner:false,can_delegate:false},kind:'members',items:[],total:0,page:1,page_size:3,counts:{members:0,invitations:0}}}}));await page.goto('/equipe');const reference=await page.locator('.team-main').boundingBox();await page.goto('/caixa');await expect(page.locator('.cash-main')).toBeVisible();const main=await page.locator('.cash-main').boundingBox();expect(main!.width).toBeCloseTo(reference!.width,0);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);const amount=page.getByLabel('Fundo inicial (R$)',{exact:true});await expect(amount).toBeVisible();if(width<901)expect(await amount.evaluate(e=>getComputedStyle(e).fontSize)).toBe('16px');if(process.env.JN_CASH_CAPTURE&&[320,1440,1920].includes(width))await page.screenshot({path:`docs/evidencias/etapa-14/abertura-${width}.png`,fullPage:true});
});
test('cash14: resposta perdida conserva comando e rascunho no foco; Cancelar descarta local',async({page})=>{
 await setup(page);const bodies:unknown[]=[];await page.route('**/api/cash/open',r=>{bodies.push(r.request().postDataJSON());return r.fulfill(bodies.length===1?{status:503,json:{error:{code:'CASH_UNAVAILABLE'}}}:{json:{data:{...empty,sessions:[session],total:1}}});});await page.goto('/caixa');const amount=page.getByLabel('Fundo inicial (R$)',{exact:true});await amount.fill('100,00');await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();await expect(page.getByRole('alert')).toBeVisible();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(amount).toHaveValue('100,00');await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();expect(bodies[0]).toEqual(bodies[1]);await expect(page.getByText('Dinheiro em espécie',{exact:true})).toBeVisible();
});
test('cash14: cancelar edição não abre caixa e fundos digitais não são opção de espécie',async({page})=>{
 await setup(page);let calls=0;page.on('request',r=>{if(r.url().endsWith('/api/cash/open'))calls++;});await page.goto('/caixa');const amount=page.getByLabel('Fundo inicial (R$)',{exact:true});await amount.fill('100,00');await page.getByRole('button',{name:'Cancelar',exact:true}).click();await expect(amount).toHaveValue('0,00');expect(calls).toBe(0);await expect(page.getByRole('combobox',{name:'Conta em espécie',exact:true}).locator('option')).not.toContainText(['Destino Digital Fictício']);
});
test('cash14: cliente não entra mesmo com capacidades forjadas',async({page})=>{await setup(page,'client');await page.goto('/caixa');await expect(page.getByRole('heading',{name:'Acesso não autorizado'})).toBeVisible();await expect(page.getByRole('button',{name:'Abrir meu caixa'})).toHaveCount(0);});
test('cash14: 403 descarta visão financeira e formulário',async({page})=>{await setup(page);await page.route('**/api/cash/open',r=>r.fulfill({status:403,json:{error:{code:'CASH_FORBIDDEN'}}}));await page.goto('/caixa');await page.getByLabel('Fundo inicial (R$)',{exact:true}).fill('100,00');await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();await expect(page.getByRole('alert')).toBeVisible();await expect(page.getByLabel('Fundo inicial (R$)',{exact:true})).toHaveCount(0);await expect(page.getByText('Pessoa Fictícia',{exact:true})).toHaveCount(0);});
for(const source of ['dashboard','configuration'])test(`cash14: falha de ${source} não desaparece quando a outra leitura termina`,async({page})=>{
 await setup(page);let release!:()=>void;const held=new Promise<void>(r=>release=r),other=source==='dashboard'?'configuration':'dashboard';
 await page.route(`**/api/cash/${source}`,r=>r.fulfill({status:503,json:{error:{code:'CASH_UNAVAILABLE'}}}));await page.route(`**/api/cash/${other}`,async r=>{await held;await r.fulfill({json:{data:other==='dashboard'?empty:config}});});
 await page.goto('/caixa');await expect(page.getByRole('alert')).toBeVisible();release();await expect(page.getByRole('button',{name:'Atualizar caixa',exact:true})).toBeEnabled();await expect(page.getByRole('alert')).toBeVisible();
});
test('cash14: configuração conectada separa espécie e destino PIX, com versão e cancelamento local',async({page})=>{
 await page.setViewportSize({width:360,height:740});await setup(page);let current:CashConfiguration={...config,units:[],accounts:[],payment_methods:[],units_total:0,accounts_total:0,payment_methods_total:0};const bodies:Record<string,any>[]=[];
 await page.route('**/api/cash/configuration',r=>r.fulfill({json:{data:current}}));await page.route('**/api/cash/configure',r=>{const b=r.request().postDataJSON();bodies.push(b);const v=b.configuration;const resource={...v,id:v.id??(v.kind==='unit'?unit:v.kind==='account'?(v.type==='cash'?account:bank):'66666666-6666-4666-8666-666666666666'),version:v.expected_version?v.expected_version+1:1};delete resource.kind;delete resource.expected_version;const key=v.kind==='unit'?'units':v.kind==='account'?'accounts':'payment_methods';current={...current,[key]:[...current[key].filter(x=>x.id!==resource.id),resource]};current={...current,units_total:current.units.length,accounts_total:current.accounts.length,payment_methods_total:current.payment_methods.length};return r.fulfill({json:{data:{resource,configuration:current}}});});
 await page.goto('/caixa');await page.getByRole('tab',{name:'Configuração',exact:true}).click();await page.locator('summary').filter({hasText:/^Unidades · 0$/}).click();await page.getByRole('button',{name:'Adicionar unidade',exact:true}).click();await page.getByLabel('Nome',{exact:true}).fill('Unidade Fictícia');await page.getByRole('button',{name:'Salvar configuração',exact:true}).click();await expect(page.getByRole('heading',{name:'Unidades · 1',exact:true})).toBeVisible();
 await page.locator('summary').filter({hasText:/^Contas de destino · 0$/}).click();for(const [name,type]of [['Espécie Fictícia','cash'],['Destino Digital Fictício','digital']]){await page.getByRole('button',{name:'Adicionar conta',exact:true}).click();await page.getByLabel('Nome',{exact:true}).fill(name);await page.getByRole('combobox',{name:'Tipo',exact:true}).selectOption(type);await page.getByRole('button',{name:'Salvar configuração',exact:true}).click();await expect(page.getByLabel('Nome',{exact:true})).toHaveCount(0);}
 await page.locator('summary').filter({hasText:/^Formas de pagamento · 0$/}).click();await page.getByRole('button',{name:'Adicionar forma',exact:true}).click();await page.getByLabel('Nome',{exact:true}).fill('PIX Fictício');await page.getByRole('combobox',{name:'Conta de destino',exact:true}).selectOption(bank);await expect(page.getByRole('combobox',{name:'Conta de destino',exact:true}).locator(`option[value="${account}"]`)).toHaveCount(0);await page.getByRole('button',{name:'Salvar configuração',exact:true}).click();expect(bodies[3].configuration).toMatchObject({kind:'payment_method',type:'pix',destination_account_id:bank});expect(bodies.every(b=>typeof b.idempotency_key==='string')).toBe(true);
 await page.getByRole('listitem').filter({has:page.getByText('Unidade Fictícia',{exact:true})}).getByRole('button',{name:'Editar',exact:true}).click();await page.getByLabel('Nome',{exact:true}).fill('Unidade Renomeada');await page.getByRole('button',{name:'Salvar configuração',exact:true}).click();expect(bodies[4].configuration).toMatchObject({id:unit,expected_version:1,name:'Unidade Renomeada'});
 await page.getByRole('button',{name:'Adicionar unidade',exact:true}).click();await page.getByLabel('Nome',{exact:true}).fill('Rascunho descartado');await page.getByRole('button',{name:'Cancelar',exact:true}).click();expect(bodies).toHaveLength(5);if(process.env.JN_CASH_CAPTURE){await page.getByRole('tab',{name:'Configuração',exact:true}).focus();await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:'docs/evidencias/etapa-14/configuracao-360.png',fullPage:true});}
});
test('caixa: a abertura carrega automaticamente contas após a primeira página',async({page})=>{
 await setup(page);const late='88888888-8888-4888-8888-888888888888';await page.route('**/api/cash/configuration',r=>{const second=r.request().postDataJSON().page===2;return r.fulfill({json:{data:{...config,units:second?[]:config.units,accounts:second?[{id:late,unit_id:unit,name:'Conta da página seguinte',type:'cash',active:true,version:1}]:config.accounts,accounts_total:51,page:second?2:1}}});});let selected:string|undefined;await page.route('**/api/cash/open',r=>{selected=r.request().postDataJSON().cash_account_id;return r.fulfill({json:{data:{...empty,sessions:[session],total:1}}});});await page.goto('/caixa');await page.getByRole('combobox',{name:'Conta em espécie',exact:true}).selectOption(late);await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();await expect(page.getByText('Dinheiro em espécie',{exact:true})).toBeVisible();expect(selected).toBe(late);
});
test('cash14: comando pendente mantém rótulo, bloqueia repetição e navegação não mostra loader',async({page})=>{
 await setup(page);let release!:()=>void,entered!:()=>void,calls=0;const held=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);await page.route('**/api/cash/open',async r=>{calls++;entered();await held;await r.fulfill({json:{data:{...empty,sessions:[session],total:1}}});});await page.goto('/caixa');await page.getByLabel('Fundo inicial (R$)',{exact:true}).fill('100,00');const button=page.getByRole('button',{name:'Abrir meu caixa',exact:true});await button.click();await started;try{await expect(button).toBeDisabled();await expect(button).toHaveText('Abrir meu caixa');await expect(page.locator('[role="progressbar"],.spinner,.loading-overlay')).toHaveCount(0);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.getByLabel('Fundo inicial (R$)',{exact:true})).toHaveValue('100,00');expect(calls).toBe(1);}finally{release();}await expect(page.getByText('Dinheiro em espécie',{exact:true})).toBeVisible();
});
test('cash14: troca de identidade aborta abertura antiga e não reapresenta valores',async({page})=>{
 await setup(page);let release!:()=>void,entered!:()=>void;const held=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);await page.route('**/api/cash/open',async r=>{entered();await held;await r.fulfill({json:{data:{...empty,sessions:[session],total:1}}}).catch(()=>{});});await page.goto('/caixa');await page.getByLabel('Fundo inicial (R$)',{exact:true}).fill('100,00');await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();await started;
 const next='99999999-9999-4999-8999-999999999999',token=`e30.${Buffer.from(JSON.stringify({sub:next,exp:Math.floor(Date.now()/1000)+3600,role:'authenticated',session_id:next})).toString('base64url')}.fixture`;await page.route('https://team-ui.supabase.co/**',r=>r.fulfill({json:{id:next,aud:'authenticated'}}));await page.route('**/api/auth/context',r=>r.fulfill({json:{data:{user:{id:next},contexts:[{office_id:office,user_id:next,office_name:'Outra Conta Fictícia',display_name:'Outra Pessoa Fictícia',role_code:'employee',permissions:['foundation.access','cash.read']}]}}}));await page.route('**/api/cash/dashboard',r=>r.fulfill({json:{data:{...empty,can_open:false,can_read_all:false,can_manage:false}}}));
 try{await page.evaluate(async token=>{const path='/src/features/auth/browser.ts';const {supabase}=await import(path);await supabase.auth.setSession({access_token:token,refresh_token:'new-fixture'});},token);await expect(page.getByText('Outra Conta Fictícia',{exact:true})).toBeVisible();await expect(page.getByText('Você pode consultar seu caixa. A abertura exige autorização do escritório.')).toBeVisible();}finally{release();}await expect(page.getByLabel('Fundo inicial (R$)',{exact:true})).toHaveCount(0);await expect(page.getByText('R$ 100,00',{exact:true})).toHaveCount(0);await expect(page.getByText('Pessoa Fictícia',{exact:true})).toHaveCount(0);
});
test('cash14: consolidação usa consulta autorizada e separa visualmente autoria',async({page})=>{
 await setup(page);await page.route('**/api/cash/dashboard',r=>{const scope=r.request().postDataJSON().scope;return r.fulfill({json:{data:{...empty,scope,sessions:scope==='all'?[{...session,is_self:false,operator_name:'Operador A Fictício'}]:[],total:scope==='all'?1:0}}});});await page.goto('/caixa');await page.getByRole('tab',{name:'Consolidação',exact:true}).click();await expect(page.getByRole('heading',{name:'Caixas do escritório',exact:true})).toBeVisible();await expect(page.getByText(/Operador A Fictício/)).toBeVisible();await expect(page.getByRole('button',{name:'Abrir meu caixa',exact:true})).toHaveCount(0);await page.getByRole('tab',{name:'Meu caixa',exact:true}).click();await expect(page.getByText(/Operador A Fictício/)).toHaveCount(0);await expect(page.getByLabel('Fundo inicial (R$)',{exact:true})).toBeVisible();
});

test('retorno do caixa distingue reset da abertura e fechamento do editor de configuração',async({page})=>{
 await setup(page);await page.goto('/caixa');const back=page.getByRole('main').getByRole('link',{name:'Voltar ao início',exact:true,includeHidden:true});
 await expect(back).toBeVisible();await page.getByRole('button',{name:'Cancelar',exact:true}).click();await expect(back).toBeVisible();
 await page.getByRole('tab',{name:'Configuração',exact:true}).click();await page.locator('summary').filter({hasText:/^Unidades · 1$/}).click();await page.getByRole('button',{name:'Adicionar unidade',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Adicionar unidade',exact:true})).toBeVisible();await expect(back).toHaveCount(1);await expect(back).toBeHidden();await page.getByRole('button',{name:'Cancelar',exact:true}).click();await expect(back).toBeVisible();
});


test('caixa: sugere unidade pronta e encaminha a unidade sem espécie para configuração',async({page})=>{
 await setup(page);
 const other='99999999-9999-4999-8999-999999999999';
 await page.route('**/api/cash/configuration',route=>{
  const filter=route.request().postDataJSON().unit_id;
  const unitWithoutCash={id:other,name:'Unidade sem espécie',active:true,version:1};
  return route.fulfill({json:{data:{...config,unit_id:filter,units:filter?[unitWithoutCash]:[unitWithoutCash,...config.units],accounts:filter?[]:config.accounts,units_total:filter?1:2}}});
 });
 await page.goto('/caixa');
 await expect(page.getByRole('combobox',{name:'Unidade',exact:true})).toHaveValue(unit);
 await page.getByRole('combobox',{name:'Unidade',exact:true}).selectOption(other);
 await expect(page.getByRole('combobox',{name:'Conta em espécie',exact:true})).toHaveValue('');
 await expect(page.getByRole('button',{name:'Abrir meu caixa',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Configurar financeiro',exact:true}).click();
 await page.getByRole('button',{name:'Adicionar conta',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'Unidade do cadastro',exact:true})).toHaveValue(other);
 await expect(page.getByRole('combobox',{name:'Tipo',exact:true})).toHaveValue('cash');
});

test('caixa: boleto manual lista exclusivamente contas bancárias da unidade',async({page})=>{
 await setup(page);
 const boletoBank='99999999-9999-4999-8999-999999999999';
 await page.route('**/api/cash/configuration',route=>route.fulfill({json:{data:{...config,accounts_total:3,
  accounts:[...config.accounts,{id:boletoBank,unit_id:unit,name:'Banco para boleto',active:true,version:1,type:'bank'}]}}}));
 let body;
 await page.route('**/api/cash/configure',route=>{
  body=route.request().postDataJSON();
  return route.fulfill({json:{data:{configuration:config}}});
 });
 await page.goto('/caixa');
 await page.getByRole('tab',{name:'Configuração',exact:true}).click();
 await page.getByRole('button',{name:'Adicionar forma',exact:true}).click();
 await page.getByLabel('Nome',{exact:true}).fill('Boleto da unidade');
 await page.getByRole('combobox',{name:'Tipo',exact:true}).selectOption({label:'Boleto manual'});
 const destinations=page.getByRole('combobox',{name:'Conta de destino',exact:true});
 await expect(destinations.locator('option')).toHaveCount(2);
 await destinations.selectOption(boletoBank);
 await page.getByRole('button',{name:'Salvar configuração',exact:true}).click();
 await expect(page.getByLabel('Nome',{exact:true})).toHaveCount(0);
 expect(body).toMatchObject({configuration:{kind:'payment_method',type:'boleto',destination_account_id:boletoBank}});
});

test('caixa: abre unidade com Pix e sem conta em espécie',async({page})=>{
 await setup(page);
 await page.route('**/api/cash/configuration',route=>route.fulfill({json:{data:{
  ...config,accounts:config.accounts.filter(item=>item.type!=='cash'),accounts_total:1,
 }}}));
 await page.route('**/api/cash/open',route=>route.fulfill({json:{data:{...empty,total:1,sessions:[
  {...session,cash_account_id:null,account_name:'Caixa sem espécie',opening_cents:0,numerario_cents:0},
 ]}}}));
 await page.goto('/caixa');
 await expect(page.getByRole('combobox',{name:'Conta em espécie',exact:true})).toHaveValue('digital');
 await expect(page.getByLabel('Fundo inicial (R$)',{exact:true})).toHaveCount(0);
 const opening=page.waitForRequest(request=>request.url().endsWith('/api/cash/open'));
 await page.getByRole('button',{name:'Abrir meu caixa',exact:true}).click();
 expect((await opening).postDataJSON()).toMatchObject({office_id:office,unit_id:unit,cash_account_id:null,opening_cents:0});
 await expect(page.getByText('Seu caixa sem espécie foi aberto.',{exact:true})).toBeVisible();
});


test('Pix escolhe a unidade Pix apesar de outro caixa aberto e boleto abre o cadastro correto',async({page})=>{
 const pixUnit='99999999-9999-4999-8999-999999999999';
 await setup(page,'owner',{...empty,total:1,sessions:[session]},['requests.read','charges.read']);
 await page.route('**/api/cash/configuration',route=>route.fulfill({json:{data:{...config,units_total:2,
  units:[...config.units,{id:pixUnit,name:'Unidade Pix',active:true,version:1}],
  accounts:config.accounts.map(item=>item.type==='digital'?{...item,unit_id:pixUnit}:item),
  payment_methods:config.payment_methods.map(item=>({...item,unit_id:pixUnit})),
 }}}));
 await page.route('**/api/cash/open',route=>route.fulfill({json:{data:{...empty,total:2,sessions:[session,
  {...session,id:'99999999-9999-4999-8999-999999999998',unit_id:pixUnit,unit_name:'Unidade Pix',cash_account_id:null,
   account_name:'Caixa sem espécie',opening_cents:0,numerario_cents:0},
 ]}}}));
 await page.route('**/api/cash/statement',route=>route.fulfill({json:{data:{
  session:{id:'99999999-9999-4999-8999-999999999998',unit_id:pixUnit,unit_name:'Unidade Pix',operator_name:'Pessoa Fictícia',
   is_self:true,status:'open',version:1,opened_at:'2026-10-22T14:00:00Z',closed_at:null,cash_account_id:null,opening_cents:0,
   cash_cents:0,received_cents:0,refunded_cents:0,digital_cents:0,can_operate:true,can_refund:false},
  entries:[],total:0,page:1,page_size:5,can_receive:true,payments:{items:[],total:0,page:1},
 }}}));
 await page.route('**/api/cash/eligible-charges',route=>route.fulfill({json:{data:{items:[],total:0,page:1,page_size:5}}}));
 await page.goto('/caixa');
 await page.getByRole('button',{name:'Boleto manual',exact:true}).click();
 await page.getByRole('button',{name:'Configurar Boleto manual',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'Tipo',exact:true})).toHaveValue('boleto');
 await page.getByRole('tab',{name:'Meu caixa',exact:true}).click();
 await page.getByRole('button',{name:'Pix manual',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'Unidade',exact:true})).toHaveValue(pixUnit);
 const request=page.waitForRequest(request=>request.url().endsWith('/api/cash/open'));
 await page.getByRole('button',{name:'Abrir caixa para Pix manual',exact:true}).click();
 expect((await request).postDataJSON()).toMatchObject({unit_id:pixUnit,cash_account_id:null,opening_cents:0});
 await expect(page.getByRole('combobox',{name:'Forma de pagamento',exact:true})).toHaveValue(config.payment_methods[0].id);
});
