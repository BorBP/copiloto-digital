import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile,readdir,mkdir,writeFile,cp} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {Pool,loadDemoConfiguration,fixedEnvironment,root} from '../../scripts/demo-lib.mjs';

// Separate database, API port and both Electron profiles. The user's open apps
// and message history are never used or reset by this regression.
const simRoot=path.resolve(root,'../Simulador_WhatsApp');
const req=createRequire(path.join(simRoot,'package.json'));
const desktopReq=createRequire(path.join(root,'apps/desktop/package.json'));
const {_electron:electron}=req('playwright');const {expect}=req('playwright/test');
const artifact=path.join(root,'tmp/progress-simulator-e2e',randomUUID());await mkdir(artifact,{recursive:true});
const config=await loadDemoConfiguration();Object.assign(process.env,fixedEnvironment);
const dbName='copiloto_progress_ui_'+randomUUID().replaceAll('-','');
const maintenance=new Pool({connectionString:config.DATABASE_URL,max:1});
const report={kind:'order-progress-and-emoji-two-window-regression',startedAt:new Date().toISOString(),realProvidersContacted:false,userHistoryModified:false,cases:[],screenshots:[]};
const password=randomBytes(24).toString('hex');let pool,app,sim,desktop,sp,dp,token;
const request=async(route,method='GET',body)=>{
  const r=await fetch(app.listeningOrigin+route,{method,signal:AbortSignal.timeout(15000),headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.ok(r.ok,'Test API '+route+' HTTP '+r.status);return r.status===204?null:r.json();
};
const step=async(name,work)=>{await work();report.cases.push({name,status:'passed'});console.log('PASS '+name);};
const state=()=>sp.evaluate(()=>window.simulator.bootstrap());
const send=async (text,status='completed')=>{
  const before=(await state()).messages.filter(m=>m.direction==='inbound').length;
  await sp.getByLabel('Mensaje',{exact:true}).fill(text);await sp.getByRole('button',{name:'Enviar mensaje',exact:true}).click();
  await expect.poll(async()=>(await state()).messages.filter(m=>m.direction==='inbound').length).toBe(before+1);
  await expect.poll(async()=>(await state()).messages.filter(m=>m.direction==='inbound').at(-1)?.status).toBe(status);
  await expect.poll(async()=>(await state()).busy).toBe(false);
  return (await state()).messages.filter(m=>m.direction==='inbound').at(-1);
};
const card=id=>dp.locator('.order-card').filter({has:dp.locator('strong[title="'+id+'"]')});
const view=async name=>{await dp.getByRole('navigation').getByRole('button',{name,exact:true}).click();await dp.getByRole('button',{name:'Actualizar',exact:true}).click();};
const switchDesktopUser = async username => {
  await dp.getByRole('button',{name:'Cerrar sesión',exact:true}).click();
  await dp.getByLabel('Usuario',{exact:true}).fill(username);
  await dp.getByLabel('Contraseña',{exact:true}).fill(password);
  await dp.getByRole('button',{name:'Iniciar sesión',exact:true}).click();
};
const audibleCues = () => dp.evaluate(() => window.testAlerts);
const notice=async(chatId,pattern)=>{await expect.poll(async()=>(await state()).messages.filter(m=>m.chatId===chatId&&m.direction==='outbound').some(m=>pattern.test(m.text))).toBe(true,{timeout:20000});};
const shot=async(name,page=sp)=>{const file=path.join(artifact,name+'.png');await page.screenshot({path:file});report.screenshots.push(file);};
try{
  await maintenance.query('CREATE DATABASE "'+dbName+'"');const url=new URL(config.DATABASE_URL);url.pathname='/'+dbName;
  pool=new Pool({connectionString:url.href});
  await pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
  for(const file of(await readdir(path.join(root,'db/migrations'))).filter(f=>/^\d+_.*\.sql$/.test(f)).sort()){
    const sql=await readFile(path.join(root,'db/migrations',file),'utf8');await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[file,createHash('sha256').update(sql).digest('hex')]);
  }
  await pool.query(await readFile(path.join(root,'db/seeds/001_demo.sql'),'utf8'));
  const {hashPassword}=await import('../../apps/api/dist/auth.js');
  await pool.query("INSERT INTO users(username,display_name,role,password_hash) VALUES('test_attention','Atención prueba aislada','atencion',$1)",[await hashPassword(password)]);
  await pool.query("INSERT INTO users(username,display_name,role,password_hash) VALUES('test_admin','Administración prueba aislada','admin',$1)",[await hashPassword(password)]);
  await pool.query(
    "INSERT INTO users(username,display_name,role,password_hash) VALUES('test_kitchen','Cocina prueba aislada','cocina',$1)",
    [await hashPassword(password)],
  );
  const {createApp}=await import('../../apps/api/dist/app.js');
  const {readChannelConfig}=await import('../../apps/api/dist/channels/config.js');
  const {readMarketplaceConfig}=await import('../../apps/api/dist/marketplaces/config.js');
  app=createApp({pool,logger:false,channels:{config:readChannelConfig({})},marketplaces:{config:readMarketplaceConfig({})}});
  await app.listen({host:'127.0.0.1',port:0});
  assert.equal((await request('/ready')).database,'connected');
  token=(await request('/auth/login','POST',{username:'test_attention',password})).token;
  const application=path.join(artifact,'copilot-app');await mkdir(application,{recursive:true});
  const vite=path.join(path.dirname(desktopReq.resolve('vite/package.json')),'bin/vite.js');
  const built=spawnSync(process.execPath,[vite,'build','--outDir',path.join(application,'dist')],{cwd:path.join(root,'apps/desktop'),env:{...process.env,VITE_API_URL:app.listeningOrigin},encoding:'utf8',windowsHide:true,timeout:120000});
  assert.equal(built.status,0,'Build isolated test renderer');
  await cp(path.join(root,'apps/desktop/dist-electron'),path.join(application,'dist-electron'),{recursive:true});
  await writeFile(path.join(application,'package.json'),JSON.stringify({type:'module',main:'bootstrap.mjs'}));
  await writeFile(path.join(application,'bootstrap.mjs'),`import {app} from 'electron';app.setPath('userData',${JSON.stringify(path.join(artifact,'copilot-profile'))});await import('./dist-electron/main.js');`);
  const env={...process.env,COPILOTO_API_URL:app.listeningOrigin,SIMULATOR_PROFILE_DIR:path.join(artifact,'simulator-profile'),SIMULATOR_HIDDEN:'0'};delete env.ELECTRON_RUN_AS_NODE;
  sim=await electron.launch({executablePath:req('electron'),args:[simRoot],env});sp=await sim.firstWindow();sp.setDefaultTimeout(20000);
  desktop=await electron.launch({executablePath:desktopReq('electron'),args:[application],env});dp=await desktop.firstWindow();dp.setDefaultTimeout(20000);
  await step('Both desktop applications authenticate against an isolated API',async()=>{
    for(const page of [sp,dp]){await page.getByLabel('Usuario',{exact:true}).fill('test_attention');await page.getByLabel('Contraseña',{exact:true}).fill(password);await page.getByRole('button',{name:'Iniciar sesión',exact:true}).last().click();}
    await expect(sp.getByRole('heading',{name:'Conectar con Copiloto'})).toBeHidden();await expect(dp.locator('.login-page')).toBeHidden();
    await expect(dp.getByRole('status').filter({hasText:'Conectado'})).toBeVisible();
    await dp.evaluate(() => {
      window.testAlerts = [];
      const original = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setValueAtTime = function(value, time) {
        if (value === 660 || value === 294) window.testAlerts.push(value === 660 ? 'order' : 'human');
        return original.call(this, value, time);
      };
    });
  });
  let firstId,secondId;
  await step('Emoji proposal asks for confirmation; yes creates one unconfirmed draft',async()=>{
    const proposal=await send('2 🌭 y 1 🍟 y 3 🥤 para delivery a Calle Ficticia 123. No tengo alergias');assert.equal(proposal.orderId,null);
    await notice('cliente-001',/sí, confirmo/);await shot('01-propuesta-emojis');
    const confirmed=await send('sí, confirmo');firstId=confirmed.orderId;assert.ok(firstId);assert.equal((await request('/orders/'+firstId)).status,'borrador');
    await sp.getByRole('button',{name:'Abrir chat de Diego · Cliente demo',exact:true}).click();secondId=(await send('Quiero 1 completo italiano para retiro. No tengo alergias')).orderId;assert.ok(secondId);
  });
  await step('Attention records payment before Kitchen can prepare and customers enter the queue',async()=>{
    await view('Atención');
    await expect.poll(audibleCues).toContain('order');
    await card(firstId).getByRole('button',{name:/^Confirmar pedido/}).click();
    await expect(card(firstId)).toContainText('Pago pendiente');
    await card(secondId).getByRole('button',{name:/^Confirmar pedido/}).click();
    await notice('cliente-001',/pendiente de pago/);
    assert.equal((await request('/orders/'+firstId)).kitchenPosition,null);
    await switchDesktopUser('test_kitchen');
    await expect(card(firstId).getByRole('button',{name:'Iniciar preparación',exact:true})).toBeDisabled();
    await expect(card(firstId).getByRole('button',{name:'Pagado',exact:true})).toHaveCount(0);
    await shot('14-cocina-espera-pago',dp);
    await switchDesktopUser('test_attention');
    for (const id of [firstId,secondId]) {
      await card(id).getByRole('button',{name:'Pagado',exact:true}).click();
      await expect.poll(async()=> (await request('/orders/'+id)).paymentConfirmation?.confirmedByName).toBe('Atención prueba aislada');
    }
    await notice('cliente-001',/puesto 1/);await notice('cliente-002',/puesto 2/);
    await switchDesktopUser('test_kitchen');
    await expect(card(firstId)).toContainText('Pago confirmado');
    await expect(card(firstId).getByRole('button',{name:'Iniciar preparación',exact:true})).toBeEnabled();
    await shot('15-cocina-pago-confirmado',dp);
    await switchDesktopUser('test_attention');
  });
  await step('Starting preparation advances the next customer automatically',async()=>{
    await view('Cocina');await card(firstId).getByRole('button',{name:'Iniciar preparación',exact:true}).click();await expect(card(firstId)).toContainText('En preparación');
    await notice('cliente-001',/estamos preparando/);await notice('cliente-002',/puesto 1/);
    await expect(card(secondId)).toContainText('Puesto 1 en la fila');
  });
  await step('Ready notification does not claim that delivery has departed',async()=>{
    await card(firstId).getByRole('button',{name:'Marcar listo',exact:true}).click();await expect(card(firstId)).toContainText('Listo');await notice('cliente-001',/espera su salida/);
    assert.equal((await request('/orders/'+firstId)).dispatchedAt,null);
  });
  await step('Attention dispatches delivery; simulator receives the on-the-way message',async()=>{
    await card(firstId).getByRole('button',{name:'Enviar a reparto',exact:true}).click();await expect(card(firstId)).toContainText('En reparto');await notice('cliente-001',/va en camino/);
    assert.ok((await request('/orders/'+firstId)).dispatchedAt);
    await sp.getByRole('button',{name:'Abrir chat de Camila · Cliente demo',exact:true}).click();
    await expect(sp.locator('.message-bubble').filter({hasText:'va en camino'}).last()).toBeInViewport({ratio:1});
    await shot('02-aviso-reparto');await shot('03-tablero-reparto',dp);
  });
  await step('Delivered and pickup-ready messages match their different delivery modes',async()=>{
    await expect(card(firstId)).toContainText('Pago confirmado');
    await expect(card(firstId).getByRole('button',{name:'Pagado',exact:true})).toHaveCount(0);
    await card(firstId).getByRole('button',{name:'Marcar entregado',exact:true}).click();await notice('cliente-001',/marcado como entregado/);
    await card(secondId).getByRole('button',{name:'Iniciar preparación',exact:true}).click();await expect(card(secondId)).toContainText('En preparación');
    await card(secondId).getByRole('button',{name:'Marcar listo',exact:true}).click();await notice('cliente-002',/listo para retirar/);
    await sp.getByRole('button',{name:'Abrir chat de Diego · Cliente demo',exact:true}).click();await shot('04-retiro-listo');
  });
  await step('Polling replays neither drafts nor progress messages',async()=>{
    const before=(await state()).messages.length;for(let i=0;i<3;i++)await sp.evaluate(()=>window.simulator.refresh());
    assert.equal((await state()).messages.length,before);assert.equal(Number((await pool.query('SELECT count(*) FROM orders')).rows[0].count),2);
    const notifications=(await pool.query("SELECT conversation_id,count(*)::integer AS n FROM messages WHERE external_message_id LIKE 'outbound:order-status:%' GROUP BY conversation_id")).rows;
    assert.deepEqual(notifications.map(r=>r.n).sort(),[5,6]);
  });
  await step('Sidebar stays fixed at three window sizes; message sections collapse without losing a reply draft',async()=>{
    await view('Atención');const order=await request('/orders/'+firstId);const runId=(await state()).runId;
    await dp.getByRole('tab',{name:/^Conversaciones/}).click();
    const item=dp.locator('.conversation-list .conversation').filter({hasText:'sim:'+runId+':cliente-001'});
    await item.getByRole('button',{name:'Ver mensajes',exact:true}).click();
    const panel=dp.locator('.message-panel');const groups=panel.locator(':scope > details.message-group');
    await expect(groups).toHaveCount(3);await expect(panel.locator('.message.inbound')).toHaveCount(2);
    const history=groups.nth(0),reply=groups.nth(1),prepared=groups.nth(2);
    await expect(history).toHaveAttribute('open','');await expect(prepared).not.toHaveAttribute('open');
    for(const [width,height] of [[1280,850],[920,650],[1600,900]]){
      await desktop.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setSize(size.width,size.height),{width,height});
      await dp.locator('.attention-chat').evaluate(element=>{element.scrollTop=0;});
      const before=await dp.locator('.sidebar').boundingBox();
      const tabsBefore=await dp.getByRole('tablist').boundingBox();
      const inboxBefore=await dp.locator('.attention-inbox').evaluate(element=>element.scrollTop);
      const geometry=await dp.locator('.attention-chat').evaluate(element=>{element.scrollTop=element.scrollHeight;return {scroll:element.scrollTop,windowScroll:window.scrollY,documentHeight:document.documentElement.scrollHeight,height:innerHeight};});
      assert.ok(geometry.scroll>0);assert.equal(geometry.windowScroll,0);assert.ok(geometry.documentHeight<=geometry.height+1);
      assert.deepEqual(await dp.locator('.sidebar').boundingBox(),before);
      assert.deepEqual(await dp.getByRole('tablist').boundingBox(),tabsBefore);
      assert.equal(await dp.locator('.main-content').evaluate(element=>element.scrollTop),0);
      assert.equal(await dp.locator('.attention-inbox').evaluate(element=>element.scrollTop),inboxBefore);
      await expect(dp.getByRole('tab',{name:/^Conversaciones/})).toBeInViewport({ratio:1});
      await expect(dp.getByRole('button',{name:'Cerrar sesión',exact:true})).toBeInViewport({ratio:1});
    }
    await history.locator('summary').focus();await dp.keyboard.press('Enter');await expect(history).not.toHaveAttribute('open');
    await prepared.locator('summary').click();await expect(prepared).toHaveAttribute('open','');await expect(prepared.locator('.message')).toHaveCount(2);
    await prepared.locator('summary').focus();await dp.keyboard.press('Space');await expect(prepared).not.toHaveAttribute('open');
    await panel.getByRole('button',{name:'Tomar conversación',exact:true}).click();await expect(reply).toHaveAttribute('open','');
    const draft='Respuesta en edición que debe conservarse al plegar la sección.';
    await panel.getByLabel('Respuesta simulada',{exact:true}).fill(draft);await reply.locator('summary').click();await expect(reply).not.toHaveAttribute('open');
    await dp.getByRole('tab',{name:/^Pedidos/}).click();await expect(panel).toBeHidden();await expect(dp.locator('.review-panel')).toBeVisible();
    await dp.getByRole('tab',{name:/^Conversaciones/}).click();await expect(reply).not.toHaveAttribute('open');
    await dp.waitForResponse(response=>response.request().method()==='GET'&&response.url().includes('/conversations/'+order.conversationId+'/messages'),{timeout:12000});
    await expect(reply).not.toHaveAttribute('open');await reply.locator('summary').click();await expect(panel.getByLabel('Respuesta simulada',{exact:true})).toHaveValue(draft);
    await panel.getByRole('button',{name:'Cerrar mensajes',exact:true}).click();await item.getByRole('button',{name:'Ver mensajes',exact:true}).click();
    await expect(panel.getByLabel('Respuesta simulada',{exact:true})).toHaveValue(draft);
    await panel.getByLabel('Respuesta simulada',{exact:true}).fill('');
    await panel.locator('details.message-group[open] > summary').evaluateAll(elements=>elements.forEach(element=>element.click()));
    await panel.scrollIntoViewIfNeeded();await shot('05-secciones-mensajes',dp);
    await panel.getByRole('button',{name:'Cerrar mensajes',exact:true}).click();await expect(panel).toHaveCount(0);
  });
  await step('Attention tabs isolate panels, support keyboard navigation and preserve an unsaved order',async()=>{
    await dp.getByRole('tab',{name:/^Pedidos/}).click();
    await dp.getByRole('button',{name:'+ Nuevo pedido',exact:true}).click();
    const editor=dp.locator('.editor');await editor.getByLabel('Observaciones del pedido',{exact:true}).fill('Borrador conservado al cambiar de pestaña');
    await dp.getByRole('tab',{name:/^Plataformas/}).click();await expect(editor).toBeHidden();await expect(dp.locator('.marketplace-panel')).toBeVisible();
    await dp.getByRole('tab',{name:/^Revisiones/}).click();await expect(dp.locator('.inbox-alerts')).toBeVisible();await expect(dp.locator('.marketplace-panel')).toBeHidden();
    await dp.getByRole('tab',{name:/^Historial/}).click();await expect(dp.locator('.closed-orders')).toBeVisible();
    await dp.getByRole('tab',{name:/^Historial/}).focus();await dp.keyboard.press('Home');await expect(dp.getByRole('tab',{name:/^Pedidos/})).toBeFocused();
    await expect(editor.getByLabel('Observaciones del pedido',{exact:true})).toHaveValue('Borrador conservado al cambiar de pestaña');
    await dp.keyboard.press('ArrowRight');await expect(dp.getByRole('tab',{name:/^Conversaciones/})).toBeFocused();
    await dp.keyboard.press('ArrowLeft');await expect(dp.getByRole('tab',{name:/^Pedidos/})).toBeFocused();
    await editor.getByRole('button',{name:'Cerrar',exact:true}).click();await expect(editor).toHaveCount(0);await shot('09-pestanas-atencion',dp);
  });
  await step('Reported pin order resumes in both windows and waits for a new customer confirmation',async()=>{
    await sp.getByRole('button',{name:'Abrir chat de Valentina · Cliente demo',exact:true}).click();
    const proposal=await send('2 🌭, 2 🍟 y 2🥤 📍retiro. No tengo alergias');assert.equal(proposal.orderId,null);
    assert.equal((await send('solo era para referenciar el pedido a retiro')).orderId,null);
    await view('Atención');const runId=(await state()).runId;
    await dp.getByRole('tab',{name:/^Conversaciones/}).click();
    const item=dp.locator('.conversation-list .conversation').filter({hasText:'sim:'+runId+':cliente-003'});
    await item.getByRole('button',{name:'Ver mensajes',exact:true}).click();const panel=dp.locator('.message-panel');
    await panel.getByRole('button',{name:'Tomar conversación',exact:true}).click();await expect(panel.getByRole('button',{name:'Reactivar conversación',exact:true})).toBeVisible();
    await panel.getByRole('button',{name:'Reactivar conversación',exact:true}).click();
    await notice('cliente-003',/Retomé la atención automática/);
    const event=await request('/channels/events/'+proposal.eventId);
    assert.equal(Number((await pool.query('SELECT count(*) FROM orders WHERE conversation_id=$1',[event.conversationId])).rows[0].count),0);
    await expect(sp.locator('.message-bubble').filter({hasText:'Retomé la atención automática'}).last()).toBeInViewport({ratio:1});await shot('06-retomar-pedido');
    assert.equal((await send('tomaron entonces mi pedido')).orderId,null);
    const yes=await send('sí, confirmo');assert.ok(yes.orderId);const draft=await request('/orders/'+yes.orderId);
    assert.equal(draft.status,'borrador');assert.equal(draft.totalClp,13000);assert.equal(draft.confirmedBy,null);
    assert.equal(Number((await pool.query('SELECT count(*) FROM orders WHERE conversation_id=$1',[event.conversationId])).rows[0].count),1);
  });
  await step('Admin edits sushi catalog, creates and schedules offers, and the chat orders the current promotion',async()=>{
    const {seedSushiCatalog}=await import('../../scripts/demo-sushi-catalog.mjs');await seedSushiCatalog(pool);
    await dp.getByRole('button',{name:'Cerrar sesión',exact:true}).click();await dp.getByLabel('Usuario',{exact:true}).fill('test_admin');await dp.getByLabel('Contraseña',{exact:true}).fill(password);await dp.getByRole('button',{name:'Iniciar sesión',exact:true}).click();await expect(dp.locator('.login-page')).toBeHidden();await view('Catálogo');
    await dp.getByRole('button',{name:'+ Nuevo producto o promoción',exact:true}).click();
    await dp.getByLabel('SKU del producto',{exact:true}).fill('UI-PROMO40');await dp.getByLabel('Nombre del producto',{exact:true}).fill('Promo prueba 40 piezas');
    await dp.getByLabel('Precio final CLP',{exact:true}).fill('16900');await dp.getByLabel('Piezas por unidad o promoción',{exact:true}).fill('40');
    await dp.getByLabel('Composición y descripción',{exact:true}).fill('20 piezas de salmón y 20 de pollo furai.');await dp.getByLabel('Es una promoción a precio fijo',{exact:true}).check();
    await dp.getByRole('button',{name:'Crear producto',exact:true}).click();await expect(dp.locator('.catalog-editor')).toHaveCount(0);
    let products=await request('/products');const created=products.find(p=>p.sku==='UI-PROMO40');assert.ok(created?.isPromotion);
    const promo=products.find(p=>p.sku==='DEMO-PROMO-30');assert.ok(promo);const row=dp.locator('[data-product-id="'+promo.id+'"]');
    await row.getByRole('button',{name:'Editar: '+promo.name,exact:true}).click();await dp.getByLabel('Precio final CLP',{exact:true}).fill('12900');
    await dp.getByLabel('Alérgenos declarados del producto',{exact:true}).fill('pescado, leche');
    await dp.getByLabel('Composición y descripción',{exact:true}).fill('10 piezas de salmón, 10 de pollo furai y 10 vegetarianas. Composición revisada.');
    await dp.getByRole('button',{name:'Guardar producto',exact:true}).click();await expect(dp.locator('.catalog-editor')).toHaveCount(0);await expect(row).toContainText('$12.900');
    await row.getByRole('button',{name:'Archivar: '+promo.name,exact:true}).click();await expect(row).toHaveCount(0);
    await dp.getByLabel('Mostrar catálogo',{exact:true}).selectOption('archived');await expect(row).toContainText('Archivado');await row.getByRole('button',{name:'Restaurar: '+promo.name,exact:true}).click();await expect(row).toHaveCount(0);
    await dp.getByLabel('Mostrar catálogo',{exact:true}).selectOption('promotions');await expect(row).toBeVisible();
    const newRow=dp.locator('[data-product-id="'+created.id+'"]');await newRow.getByRole('button',{name:'Editar: '+created.name,exact:true}).click();
    const times=await dp.evaluate(()=>{const local=n=>{const d=new Date(Date.now()+n*3600000);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,16);};return{start:local(1),end:local(2)};});
    await dp.getByLabel('Inicio de promoción',{exact:true}).fill(times.start);await dp.getByLabel('Término de promoción',{exact:true}).fill(times.end);await dp.getByRole('button',{name:'Guardar producto',exact:true}).click();await expect(dp.locator('.catalog-editor')).toHaveCount(0);await expect(newRow).toContainText('Programada');await shot('07-catalogo-sushi',dp);
    await sp.getByRole('button',{name:'Abrir chat de Valentina · Cliente demo',exact:true}).click();await send('qué promociones tienen');
    await notice('cliente-003',/Promo clásica 30 piezas[\s\S]*12\.900 CLP/);
    const orderMessage=await send('quiero 1 promo de 30 piezas para retiro. No tengo alergias');assert.ok(orderMessage.orderId);const order=await request('/orders/'+orderMessage.orderId);
    assert.equal(order.totalClp,12900);assert.match(order.items[0].description,/Composición revisada/);assert.equal(order.status,'borrador');
    await expect(sp.locator('.message-bubble').filter({hasText:'12.900 CLP'}).last()).toBeInViewport({ratio:1});await shot('08-pedido-promocion');
  });
  await step('Allergy question excludes affected sushi and staff must acknowledge before kitchen',async()=>{
    const first=await send('quiero 1 roll de salmón y 1 roll vegetariano para retiro');assert.equal(first.orderId,null);
    await notice('cliente-003',/alergia o intolerancia/);
    const allergy=await send('soy alérgico al pescado');assert.equal(allergy.orderId,null);
    await notice('cliente-003',/Excluí del pedido: Roll de salmón/);await shot('10-alergia-propuesta');
    const accepted=await send('sí, confirmo');assert.ok(accepted.orderId);const order=await request('/orders/'+accepted.orderId);
    assert.equal(order.items.length,1);assert.match(order.items[0].productName,/vegetariano/);assert.equal(order.totalClp,4900);assert.deepEqual(order.allergy.allergens,['pescado']);
    await view('Atención');await dp.getByRole('tab',{name:/^Pedidos/}).click();const reviewed=card(order.id);
    await expect(reviewed.locator('.allergy-alert')).toContainText('pescado');await expect(reviewed.getByRole('button',{name:/^Confirmar pedido/})).toBeDisabled();
    await reviewed.getByRole('checkbox',{name:/Revisé con cocina la alergia/}).check();await reviewed.scrollIntoViewIfNeeded();await shot('11-alergia-atencion',dp);
    await reviewed.getByRole('button',{name:/^Confirmar pedido/}).click();await expect(reviewed).toContainText('Pago pendiente');
    await view('Cocina');await expect(card(order.id).locator('.allergy-alert')).toContainText('pescado');assert.equal((await request('/orders/'+order.id)).status,'confirmado');
  });
  await step('A complete without tomato is answered automatically and its instruction reaches kitchen',async()=>{
    // Restore only the isolated fixture for this exact reported example. The
    // user's sushi catalog and archived products remain unchanged.
    const completo=(await request('/products')).find(p=>p.sku==='DEMO-COMPLETO');assert.ok(completo);
    await pool.query('UPDATE products SET active=true,available=true,version=version+1 WHERE id=$1',[completo.id]);
    const first=await send('quiero un completo sin tomate para retiro');assert.equal(first.orderId,null);await notice('cliente-003',/Completo italiano — Sin tomate/);
    const negative=await send('no tengo alergias');assert.equal(negative.orderId,null);await notice('cliente-003',/Confirmas los productos y sus indicaciones/);await shot('12-sin-tomate-propuesta');
    const accepted=await send('sí, confirmo');assert.ok(accepted.orderId);const order=await request('/orders/'+accepted.orderId);assert.equal(order.totalClp,2800);assert.equal(order.items.length,1);assert.equal(order.items[0].notes,'Sin tomate');assert.equal(order.allergy,null);
    await view('Atención');await dp.getByRole('tab',{name:/^Pedidos/}).click();await expect(card(order.id)).toContainText('Sin tomate');await card(order.id).getByRole('button',{name:/^Confirmar pedido/}).click();await expect(card(order.id)).toContainText('Pago pendiente');
    await view('Cocina');await expect(card(order.id)).toContainText('Sin tomate');await card(order.id).scrollIntoViewIfNeeded();await shot('13-sin-tomate-cocina',dp);
  });
  await step('An incoming human request has its own tone without replay on refresh', async () => {
    const before = (await audibleCues()).filter(cue=>cue==='human').length;
    await send('Quiero hablar con una persona', 'human_required');
    await expect.poll(async()=> (await audibleCues()).filter(cue=>cue==='human').length).toBe(before + 1);
    await view('Atención');
    await expect.poll(async()=> (await audibleCues()).filter(cue=>cue==='human').length).toBe(before + 1);
  });
  report.status='passed';
}catch(error){report.status='failed';report.error=String(error.message).replaceAll(password,'[oculto]').replaceAll(token??'never-a-token','[oculto]').slice(0,1500);console.error(report.error);if(dp)await shot('failure-copilot',dp).catch(()=>{});process.exitCode=1;
}finally{
  // These windows use isolated temporary profiles. Destroy only our fixtures
  // so an intentionally unsaved test editor cannot block cleanup on failure.
  if(sim)await sim.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(window=>window.destroy())).catch(()=>{});
  if(desktop)await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(window=>window.destroy())).catch(()=>{});
  if(sim)await sim.close().catch(()=>{});if(desktop)await desktop.close().catch(()=>{});
  if(app)await app.close();if(pool)await pool.end();
  assert.match(dbName,/^copiloto_progress_ui_[a-f0-9]{32}$/);await maintenance.query('DROP DATABASE IF EXISTS "'+dbName+'"');await maintenance.end();
  report.completedAt=new Date().toISOString();await writeFile(path.join(artifact,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('Reporte: '+path.join(artifact,'report.json'));
}
