import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, readdir, mkdir, writeFile, cp } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Pool, loadDemoConfiguration, fixedEnvironment, root } from '../../scripts/demo-lib.mjs';

// Separate database, API port and both Electron profiles. The user's open apps
// and message history are never used or reset by this regression.
// Resuelve el simulador hermano aceptando ambos nombres de carpeta o SIMULATOR_ROOT.
const simCandidates = [
  process.env.SIMULATOR_ROOT,
  path.resolve(root, '../simulador-whatsapp-copiloto'),
  path.resolve(root, '../Simulador_WhatsApp'),
].filter(Boolean);
const simRoot =
  simCandidates.find((candidate) => existsSync(path.join(candidate, 'package.json'))) ??
  path.resolve(root, '../simulador-whatsapp-copiloto');
const req = createRequire(path.join(simRoot, 'package.json'));
const desktopReq = createRequire(path.join(root, 'apps/desktop/package.json'));
const { _electron: electron } = req('playwright');
const { expect } = req('playwright/test');
const artifact = path.join(root, 'tmp/progress-simulator-e2e', randomUUID());
await mkdir(artifact, { recursive: true });
const config = await loadDemoConfiguration();
Object.assign(process.env, fixedEnvironment);
const dbName = 'copiloto_progress_ui_' + randomUUID().replaceAll('-', '');
const maintenance = new Pool({ connectionString: config.DATABASE_URL, max: 1 });
const report = {
  kind: 'order-progress-and-emoji-two-window-regression',
  startedAt: new Date().toISOString(),
  realProvidersContacted: false,
  userHistoryModified: false,
  cases: [],
  screenshots: [],
};
const password = randomBytes(24).toString('hex');
let pool, app, sim, desktop, sp, dp, token;
const request = async (route, method = 'GET', body) => {
  const r = await fetch(app.listeningOrigin + route, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.ok(r.ok, 'Test API ' + route + ' HTTP ' + r.status);
  return r.status === 204 ? null : r.json();
};
const step = async (name, work) => {
  await work();
  report.cases.push({ name, status: 'passed' });
  console.log('PASS ' + name);
};
const state = () => sp.evaluate(() => window.simulator.bootstrap());
const send = async (text) => {
  const before = (await state()).messages.filter((m) => m.direction === 'inbound').length;
  await sp.getByLabel('Mensaje', { exact: true }).fill(text);
  await sp.getByRole('button', { name: 'Enviar mensaje', exact: true }).click();
  await expect
    .poll(async () => (await state()).messages.filter((m) => m.direction === 'inbound').length)
    .toBe(before + 1);
  await expect
    .poll(
      async () => (await state()).messages.filter((m) => m.direction === 'inbound').at(-1)?.status,
    )
    .toBe('completed');
  await expect.poll(async () => (await state()).busy).toBe(false);
  return (await state()).messages.filter((m) => m.direction === 'inbound').at(-1);
};
const card = (id) =>
  dp.locator('.order-card').filter({ has: dp.locator('strong[title="' + id + '"]') });
const view = async (name) => {
  await dp.getByRole('navigation').getByRole('button', { name, exact: true }).click();
  await dp.getByRole('button', { name: 'Actualizar', exact: true }).click();
};
const notice = async (chatId, pattern) => {
  await expect
    .poll(async () =>
      (await state()).messages
        .filter((m) => m.chatId === chatId && m.direction === 'outbound')
        .some((m) => pattern.test(m.text)),
    )
    .toBe(true, { timeout: 20000 });
};
const shot = async (name, page = sp) => {
  const file = path.join(artifact, name + '.png');
  await page.screenshot({ path: file });
  report.screenshots.push(file);
};
try {
  await maintenance.query('CREATE DATABASE "' + dbName + '"');
  const url = new URL(config.DATABASE_URL);
  url.pathname = '/' + dbName;
  pool = new Pool({ connectionString: url.href });
  await pool.query(
    'CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())',
  );
  for (const file of (await readdir(path.join(root, 'db/migrations')))
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort()) {
    const sql = await readFile(path.join(root, 'db/migrations', file), 'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)', [
      file,
      createHash('sha256').update(sql).digest('hex'),
    ]);
  }
  await pool.query(await readFile(path.join(root, 'db/seeds/001_demo.sql'), 'utf8'));
  const { hashPassword } = await import('../../apps/api/dist/auth.js');
  await pool.query(
    "INSERT INTO users(username,display_name,role,password_hash) VALUES('test_attention','Atención prueba aislada','atencion',$1)",
    [await hashPassword(password)],
  );
  const { createApp } = await import('../../apps/api/dist/app.js');
  const { readChannelConfig } = await import('../../apps/api/dist/channels/config.js');
  const { readMarketplaceConfig } = await import('../../apps/api/dist/marketplaces/config.js');
  app = createApp({
    pool,
    logger: false,
    channels: { config: readChannelConfig({}) },
    marketplaces: { config: readMarketplaceConfig({}) },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  assert.equal((await request('/ready')).database, 'connected');
  token = (await request('/auth/login', 'POST', { username: 'test_attention', password })).token;
  const application = path.join(artifact, 'copilot-app');
  await mkdir(application, { recursive: true });
  const vite = path.join(path.dirname(desktopReq.resolve('vite/package.json')), 'bin/vite.js');
  const built = spawnSync(
    process.execPath,
    [vite, 'build', '--outDir', path.join(application, 'dist')],
    {
      cwd: path.join(root, 'apps/desktop'),
      env: { ...process.env, VITE_API_URL: app.listeningOrigin },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120000,
    },
  );
  assert.equal(built.status, 0, 'Build isolated test renderer');
  await cp(path.join(root, 'apps/desktop/dist-electron'), path.join(application, 'dist-electron'), {
    recursive: true,
  });
  await writeFile(
    path.join(application, 'package.json'),
    JSON.stringify({ type: 'module', main: 'bootstrap.mjs' }),
  );
  await writeFile(
    path.join(application, 'bootstrap.mjs'),
    `import {app} from 'electron';app.setPath('userData',${JSON.stringify(path.join(artifact, 'copilot-profile'))});await import('./dist-electron/main.js');`,
  );
  const env = {
    ...process.env,
    COPILOTO_API_URL: app.listeningOrigin,
    SIMULATOR_PROFILE_DIR: path.join(artifact, 'simulator-profile'),
    SIMULATOR_HIDDEN: '0',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  sim = await electron.launch({ executablePath: req('electron'), args: [simRoot], env });
  sp = await sim.firstWindow();
  sp.setDefaultTimeout(20000);
  desktop = await electron.launch({
    executablePath: desktopReq('electron'),
    args: [application],
    env,
  });
  dp = await desktop.firstWindow();
  dp.setDefaultTimeout(20000);
  await step('Both desktop applications authenticate against an isolated API', async () => {
    for (const page of [sp, dp]) {
      await page.getByLabel('Usuario', { exact: true }).fill('test_attention');
      await page.getByLabel('Contraseña', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).last().click();
    }
    await expect(sp.getByRole('heading', { name: 'Conectar con Copiloto' })).toBeHidden();
    await expect(dp.locator('.login-page')).toBeHidden();
  });
  let firstId, secondId;
  await step(
    'Emoji proposal asks for confirmation; yes creates one unconfirmed draft',
    async () => {
      const proposal = await send('2 🌭 y 1 🍟 y 3 🥤 para delivery a Calle Ficticia 123');
      assert.equal(proposal.orderId, null);
      await notice('cliente-001', /sí, confirmo/);
      await shot('01-propuesta-emojis');
      const confirmed = await send('sí, confirmo');
      firstId = confirmed.orderId;
      assert.ok(firstId);
      assert.equal((await request('/orders/' + firstId)).status, 'borrador');
      await sp
        .getByRole('button', { name: 'Abrir chat de Diego · Cliente demo', exact: true })
        .click();
      secondId = (await send('Quiero 1 completo italiano para retiro')).orderId;
      assert.ok(secondId);
    },
  );
  await step('Human confirmation sends waiting positions to the matching chats', async () => {
    await view('Atención');
    await card(firstId)
      .getByRole('button', { name: /^Confirmar pedido/ })
      .click();
    await expect(card(firstId)).toHaveCount(0);
    await card(secondId)
      .getByRole('button', { name: /^Confirmar pedido/ })
      .click();
    await expect(card(secondId)).toHaveCount(0);
    await notice('cliente-001', /puesto 1/);
    await notice('cliente-002', /puesto 2/);
  });
  await step('Starting preparation advances the next customer automatically', async () => {
    await view('Cocina');
    await card(firstId).getByRole('button', { name: 'Iniciar preparación', exact: true }).click();
    await expect(card(firstId)).toContainText('En preparación');
    await notice('cliente-001', /estamos preparando/);
    await notice('cliente-002', /puesto 1/);
    await expect(card(secondId)).toContainText('Puesto 1 en la fila');
  });
  await step('Ready notification does not claim that delivery has departed', async () => {
    await card(firstId).getByRole('button', { name: 'Marcar listo', exact: true }).click();
    await expect(card(firstId)).toContainText('Listo');
    await notice('cliente-001', /espera su salida/);
    assert.equal((await request('/orders/' + firstId)).dispatchedAt, null);
  });
  await step(
    'Attention dispatches delivery; simulator receives the on-the-way message',
    async () => {
      await card(firstId).getByRole('button', { name: 'Enviar a reparto', exact: true }).click();
      await expect(card(firstId)).toContainText('En reparto');
      await notice('cliente-001', /va en camino/);
      assert.ok((await request('/orders/' + firstId)).dispatchedAt);
      await sp
        .getByRole('button', { name: 'Abrir chat de Camila · Cliente demo', exact: true })
        .click();
      await expect(
        sp.locator('.message-bubble').filter({ hasText: 'va en camino' }).last(),
      ).toBeInViewport({ ratio: 1 });
      await shot('02-aviso-reparto');
      await shot('03-tablero-reparto', dp);
    },
  );
  await step(
    'Delivered and pickup-ready messages match their different delivery modes',
    async () => {
      await card(firstId).getByRole('button', { name: 'Marcar entregado', exact: true }).click();
      await notice('cliente-001', /marcado como entregado/);
      await card(secondId)
        .getByRole('button', { name: 'Iniciar preparación', exact: true })
        .click();
      await expect(card(secondId)).toContainText('En preparación');
      await card(secondId).getByRole('button', { name: 'Marcar listo', exact: true }).click();
      await notice('cliente-002', /listo para retirar/);
      await sp
        .getByRole('button', { name: 'Abrir chat de Diego · Cliente demo', exact: true })
        .click();
      await shot('04-retiro-listo');
    },
  );
  await step('Polling replays neither drafts nor progress messages', async () => {
    const before = (await state()).messages.length;
    for (let i = 0; i < 3; i++) await sp.evaluate(() => window.simulator.refresh());
    assert.equal((await state()).messages.length, before);
    assert.equal(Number((await pool.query('SELECT count(*) FROM orders')).rows[0].count), 2);
    const notifications = (
      await pool.query(
        "SELECT conversation_id,count(*)::integer AS n FROM messages WHERE external_message_id LIKE 'outbound:order-status:%' GROUP BY conversation_id",
      )
    ).rows;
    assert.deepEqual(notifications.map((r) => r.n).sort(), [4, 5]);
  });
  await step(
    'Sidebar stays fixed at three window sizes; message sections collapse without losing a reply draft',
    async () => {
      await view('Atención');
      const order = await request('/orders/' + firstId);
      const runId = (await state()).runId;
      const item = dp
        .locator('.conversation-list .conversation')
        .filter({ hasText: 'sim:' + runId + ':cliente-001' });
      await item.getByRole('button', { name: 'Ver mensajes', exact: true }).click();
      const panel = dp.locator('.message-panel');
      const groups = panel.locator(':scope > details.message-group');
      await expect(groups).toHaveCount(3);
      await expect(panel.locator('.message.inbound')).toHaveCount(2);
      const history = groups.nth(0),
        reply = groups.nth(1),
        prepared = groups.nth(2);
      await expect(history).toHaveAttribute('open', '');
      await expect(prepared).not.toHaveAttribute('open');
      for (const [width, height] of [
        [1280, 850],
        [920, 650],
        [1600, 900],
      ]) {
        await desktop.evaluate(
          ({ BrowserWindow }, size) =>
            BrowserWindow.getAllWindows()[0].setSize(size.width, size.height),
          { width, height },
        );
        await dp.locator('.main-content').evaluate((element) => {
          element.scrollTop = 0;
        });
        const before = await dp.locator('.sidebar').boundingBox();
        const geometry = await dp.locator('.main-content').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          return {
            scroll: element.scrollTop,
            windowScroll: window.scrollY,
            documentHeight: document.documentElement.scrollHeight,
            height: innerHeight,
          };
        });
        assert.ok(geometry.scroll > 0);
        assert.equal(geometry.windowScroll, 0);
        assert.ok(geometry.documentHeight <= geometry.height + 1);
        assert.deepEqual(await dp.locator('.sidebar').boundingBox(), before);
        await expect(dp.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeInViewport(
          { ratio: 1 },
        );
      }
      await history.locator('summary').focus();
      await dp.keyboard.press('Enter');
      await expect(history).not.toHaveAttribute('open');
      await prepared.locator('summary').click();
      await expect(prepared).toHaveAttribute('open', '');
      await expect(prepared.locator('.message')).toHaveCount(2);
      await prepared.locator('summary').focus();
      await dp.keyboard.press('Space');
      await expect(prepared).not.toHaveAttribute('open');
      await panel.getByRole('button', { name: 'Tomar conversación', exact: true }).click();
      await expect(reply).toHaveAttribute('open', '');
      const draft = 'Respuesta en edición que debe conservarse al plegar la sección.';
      await panel.getByLabel('Respuesta simulada', { exact: true }).fill(draft);
      await reply.locator('summary').click();
      await expect(reply).not.toHaveAttribute('open');
      await dp.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          response.url().includes('/conversations/' + order.conversationId + '/messages'),
        { timeout: 12000 },
      );
      await expect(reply).not.toHaveAttribute('open');
      await reply.locator('summary').click();
      await expect(panel.getByLabel('Respuesta simulada', { exact: true })).toHaveValue(draft);
      await panel.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
      await item.getByRole('button', { name: 'Ver mensajes', exact: true }).click();
      await expect(panel.getByLabel('Respuesta simulada', { exact: true })).toHaveValue(draft);
      await panel.getByLabel('Respuesta simulada', { exact: true }).fill('');
      await panel
        .locator('details.message-group[open] > summary')
        .evaluateAll((elements) => elements.forEach((element) => element.click()));
      await panel.scrollIntoViewIfNeeded();
      await shot('05-secciones-mensajes', dp);
      await panel.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
      await expect(panel).toHaveCount(0);
    },
  );
  await step(
    'Reported pin order resumes in both windows and waits for a new customer confirmation',
    async () => {
      await sp
        .getByRole('button', { name: 'Abrir chat de Valentina · Cliente demo', exact: true })
        .click();
      const proposal = await send('2 🌭, 2 🍟 y 2🥤 📍retiro');
      assert.equal(proposal.orderId, null);
      assert.equal((await send('solo era para referenciar el pedido a retiro')).orderId, null);
      await view('Atención');
      const runId = (await state()).runId;
      const item = dp
        .locator('.conversation-list .conversation')
        .filter({ hasText: 'sim:' + runId + ':cliente-003' });
      await item.getByRole('button', { name: 'Ver mensajes', exact: true }).click();
      const panel = dp.locator('.message-panel');
      await panel.getByRole('button', { name: 'Tomar conversación', exact: true }).click();
      await expect(
        panel.getByRole('button', { name: 'Reactivar conversación', exact: true }),
      ).toBeVisible();
      await panel.getByRole('button', { name: 'Reactivar conversación', exact: true }).click();
      await notice('cliente-003', /Retomé la atención automática/);
      const event = await request('/channels/events/' + proposal.eventId);
      assert.equal(
        Number(
          (
            await pool.query('SELECT count(*) FROM orders WHERE conversation_id=$1', [
              event.conversationId,
            ])
          ).rows[0].count,
        ),
        0,
      );
      await expect(
        sp.locator('.message-bubble').filter({ hasText: 'Retomé la atención automática' }).last(),
      ).toBeInViewport({ ratio: 1 });
      await shot('06-retomar-pedido');
      assert.equal((await send('tomaron entonces mi pedido')).orderId, null);
      const yes = await send('sí, confirmo');
      assert.ok(yes.orderId);
      const draft = await request('/orders/' + yes.orderId);
      assert.equal(draft.status, 'borrador');
      assert.equal(draft.totalClp, 13000);
      assert.equal(draft.confirmedBy, null);
      assert.equal(
        Number(
          (
            await pool.query('SELECT count(*) FROM orders WHERE conversation_id=$1', [
              event.conversationId,
            ])
          ).rows[0].count,
        ),
        1,
      );
    },
  );
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = String(error.message)
    .replaceAll(password, '[oculto]')
    .replaceAll(token ?? 'never-a-token', '[oculto]')
    .slice(0, 1500);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  if (sim) await sim.close().catch(() => {});
  if (desktop) await desktop.close().catch(() => {});
  if (app) await app.close();
  if (pool) await pool.end();
  assert.match(dbName, /^copiloto_progress_ui_[a-f0-9]{32}$/);
  await maintenance.query('DROP DATABASE IF EXISTS "' + dbName + '"');
  await maintenance.end();
  report.completedAt = new Date().toISOString();
  await writeFile(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Reporte: ' + path.join(artifact, 'report.json'));
}
