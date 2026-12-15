import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync, execFileSync } from 'node:child_process';
import { createSystemEnvironment } from './environment.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { expect } = require('playwright/test');
expect.setTimeout?.(15000);
const report = {
  kind: 'integrated-electron-system-test',
  startedAt: new Date().toISOString(),
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  mode: 'synthetic-local-rules',
  realProvidersContacted: false,
  cases: [],
  screenshots: [],
  cleanup: null,
};
let system, page, electronApp, adminToken;
const secrets = [];
const run = randomUUID().slice(0, 8);
const mainReference = `E2E-MAIN-${run}`;
let mainId;
const safeError = (error) =>
  secrets
    .reduce(
      (value, secret) => value.replaceAll(secret, '[oculto]'),
      String(error?.message ?? error),
    )
    .slice(0, 2500);
async function step(id, name, work) {
  const started = Date.now();
  try {
    await work();
    report.cases.push({ id, name, status: 'passed', elapsedMs: Date.now() - started });
    console.log(`PASS ${id}: ${name}`);
  } catch (error) {
    report.cases.push({
      id,
      name,
      status: 'failed',
      elapsedMs: Date.now() - started,
      error: safeError(error),
    });
    throw error;
  }
}
async function shot(name, surface = page) {
  const filename = `${name}.png`;
  await surface.screenshot({
    path: path.join(system.artifactsDir, filename),
    ...(surface === page ? { fullPage: true } : {}),
  });
  report.screenshots.push(
    path.relative(root, path.join(system.artifactsDir, filename)).replaceAll('\\', '/'),
  );
}
async function connected() {
  await expect(page.getByRole('status').filter({ hasText: /^Conectado$/ })).toBeVisible({
    timeout: 20000,
  });
}
async function login(role, overlay = false) {
  const surface = overlay ? page.locator('.login-overlay') : page.locator('.login-page');
  await expect(surface).toBeVisible();
  await surface.getByLabel('Usuario', { exact: true }).fill(system.users[role].username);
  await surface.getByLabel('Contraseña', { exact: true }).fill(system.users[role].password);
  await surface.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(surface).toBeHidden({ timeout: 15000 });
  await connected();
}
async function view(name) {
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
}
async function logout() {
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.locator('.login-page')).toBeVisible();
}
const card = (reference) => page.locator('.order-card').filter({ hasText: reference });
const productRow = (name) => page.getByRole('row').filter({ hasText: name });
async function orderByReference(reference) {
  const row = (
    await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference])
  ).rows[0];
  assert.ok(row, 'El pedido debe existir en PostgreSQL.');
  return system.request('GET', `/orders/${row.id}`, undefined, adminToken);
}
async function newOrder(reference, notes, quantity = 1) {
  await view('Atención');
  await page.getByRole('button', { name: '+ Nuevo pedido', exact: true }).click();
  await page.getByLabel('Identificador externo (opcional)', { exact: true }).fill(reference);
  await page
    .locator('.editor-line')
    .nth(0)
    .locator('select')
    .selectOption('10000000-0000-4000-8000-000000000007');
  await page.locator('.editor-line').nth(0).getByRole('spinbutton').fill(String(quantity));
  await page.locator('.editor textarea').fill(notes);
}
async function channelEvent({
  mode = 'simulated',
  text = 'menú',
  customer = `E2E cliente ${randomUUID()}`,
  channel = 'whatsapp',
} = {}) {
  const accepted = await system.request(
    'POST',
    '/channels/simulate',
    {
      channel,
      mode,
      externalEventId: randomUUID(),
      externalCustomerId: customer,
      occurredAt: new Date().toISOString(),
      text,
    },
    adminToken,
  );
  const event = await system.request(
    'POST',
    `/channels/events/${accepted.event.id}/process`,
    {},
    adminToken,
  );
  return event;
}
async function openConversation(customer) {
  await view('Atención');
  await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  const conversation = page.locator('article.conversation').filter({ hasText: customer });
  await expect(conversation).toHaveCount(1, { timeout: 20000 });
  await conversation.getByRole('button', { name: 'Ver mensajes' }).click();
  await expect(page.locator('.message-panel')).toBeVisible();
  const prepared = page
    .locator('.message-group')
    .filter({ has: page.getByText('Respuestas preparadas', { exact: true }) });
  if ((await prepared.getAttribute('open')) === null) await prepared.locator('summary').click();
}

try {
  system = await createSystemEnvironment();
  page = system.page;
  electronApp = system.electronApp;
  for (const user of Object.values(system.users)) secrets.push(user.password);
  const admin = await system.request('POST', '/auth/login', {
    username: system.users.admin.username,
    password: system.users.admin.password,
  });
  adminToken = admin.token;
  secrets.push(adminToken);
  page.setDefaultTimeout(15000);

  await step(
    'S01',
    'Electron real carga el renderer con sandbox, CSP y API/PostgreSQL conectados',
    async () => {
      await login('atencion');
      const preferences = await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(),
      );
      assert.equal(preferences.contextIsolation, true);
      assert.equal(preferences.nodeIntegration, false);
      assert.equal(preferences.sandbox, true);
      assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
      assert.ok(
        await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'),
      );
      await shot('01-atencion');
    },
  );
  await step(
    'S02',
    'Crear dos líneas, guardar borrador y editar cantidades recalcula en servidor',
    async () => {
      await newOrder(mainReference, `Pedido principal ${run}`, 2);
      await page.locator('.editor-line').nth(0).getByRole('textbox').fill('Sin tomate');
      await page.getByRole('button', { name: '+ Agregar producto', exact: true }).click();
      await page
        .locator('.editor-line')
        .nth(1)
        .locator('select')
        .selectOption('10000000-0000-4000-8000-000000000006');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(card(mainReference)).toContainText('6.600');
      let saved = await orderByReference(mainReference);
      mainId = saved.id;
      assert.equal(saved.status, 'borrador');
      assert.equal(saved.totalClp, 6600);
      assert.equal(saved.confirmedBy, null);
      await view('Cocina');
      await expect(card(mainReference)).toHaveCount(0);
      await view('Atención');
      await card(mainReference).getByRole('button', { name: 'Editar borrador' }).click();
      await page
        .locator('.editor-line')
        .filter({
          has: page.locator('option:checked').filter({ hasText: 'Completo italiano (demo)' }),
        })
        .getByRole('spinbutton')
        .fill('3');
      await page.getByRole('button', { name: 'Guardar cambios y recalcular', exact: true }).click();
      await expect(card(mainReference)).toContainText('9.400');
      saved = await orderByReference(mainReference);
      assert.equal(saved.totalClp, 9400);
      await shot('02-borrador');
    },
  );
  await step(
    'S03',
    'Agotado en catálogo bloquea confirmación en interfaz y se recupera',
    async () => {
      await view('Catálogo');
      await productRow('Completo italiano (demo)').getByRole('button').click();
      await expect(productRow('Completo italiano (demo)')).toContainText('Agotado');
      await view('Atención');
      await expect(
        card(mainReference).getByRole('button', { name: /Confirmar pedido/ }),
      ).toBeDisabled();
      assert.equal((await orderByReference(mainReference)).status, 'borrador');
      await view('Catálogo');
      await productRow('Completo italiano (demo)').getByRole('button').click();
      await expect(productRow('Completo italiano (demo)')).toContainText('Disponible');
      await view('Atención');
      await expect(
        card(mainReference).getByRole('button', { name: /Confirmar pedido/ }),
      ).toBeEnabled();
    },
  );
  await step('S04', 'Precio modificado exige revisar y recalcular antes de confirmar', async () => {
    const product = (await system.request('GET', '/products', undefined, adminToken)).find(
      (p) => p.sku === 'DEMO-COMPLETO',
    );
    await system.request(
      'PATCH',
      `/products/${product.id}`,
      { priceClp: 3000, expectedVersion: product.version },
      adminToken,
    );
    await card(mainReference)
      .getByRole('button', { name: /Confirmar pedido/ })
      .click();
    await expect(page.getByRole('alert')).toContainText('Cambió un precio');
    assert.equal((await orderByReference(mainReference)).status, 'borrador');
    await card(mainReference).getByRole('button', { name: 'Editar borrador' }).click();
    await page.getByRole('button', { name: 'Guardar cambios y recalcular' }).click();
    await expect(card(mainReference)).toContainText('10.000');
    await card(mainReference)
      .getByRole('button', { name: /Confirmar pedido/ })
      .click();
    await expect(card(mainReference)).toHaveCount(0);
    assert.equal((await orderByReference(mainReference)).confirmedBy, system.users.atencion.id);
  });
  await step(
    'S05',
    'Cocina recibe solo confirmados, prepara y marca listo sin permiso de entrega',
    async () => {
      await logout();
      await login('cocina');
      await expect(
        page.getByRole('navigation').getByRole('button', { name: 'Atención', exact: true }),
      ).toHaveCount(0);
      await expect(card(mainReference)).toContainText('Confirmado');
      await card(mainReference).getByRole('button', { name: 'Iniciar preparación' }).click();
      await expect(card(mainReference)).toContainText('En preparación');
      await card(mainReference).getByRole('button', { name: 'Marcar listo' }).click();
      await expect(card(mainReference)).toContainText('Listo');
      await expect(
        card(mainReference).getByRole('button', { name: 'Marcar entregado' }),
      ).toHaveCount(0);
      await shot('03-cocina-listo');
    },
  );
  await step('S06', 'Atención entrega con historial y precios persistidos', async () => {
    await logout();
    await login('atencion');
    await view('Cocina');
    await card(mainReference).getByRole('button', { name: 'Marcar entregado' }).click();
    await expect(card(mainReference)).toContainText('Entregado');
    const saved = await orderByReference(mainReference);
    assert.equal(saved.status, 'entregado');
    assert.equal(saved.totalClp, 10000);
    const history = await system.request('GET', `/orders/${mainId}/history`, undefined, adminToken);
    assert.deepEqual(
      history.map((row) => row.toStatus),
      ['borrador', 'confirmado', 'preparando', 'listo', 'entregado'],
    );
    await shot('04-entregado');
  });
  await step(
    'S07',
    'Sesión expirada conserva el formulario al reautenticar al mismo usuario',
    async () => {
      await newOrder(`E2E-SESSION-${run}`, `Notas sin guardar ${run}`);
      await system.pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [
        system.users.atencion.id,
      ]);
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Tu sesión expiró' })).toBeVisible();
      await login('atencion', true);
      await expect(page.locator('.editor textarea')).toHaveValue(`Notas sin guardar ${run}`);
      await page.locator('.editor').getByRole('button', { name: 'Cerrar', exact: true }).click();
    },
  );
  await step(
    'S08',
    'Respuesta perdida después del commit se reintenta sin duplicar la comanda',
    async () => {
      const reference = `E2E-RETRY-${run}`;
      let lose = true;
      const intercept = async (route) => {
        if (route.request().method() === 'POST' && lose) {
          lose = false;
          await route.fetch();
          await route.abort('failed');
        } else await route.continue();
      };
      await page.route(system.apiUrl + '/orders', intercept);
      await newOrder(reference, 'Guardado con respuesta perdida');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(
        page.getByText('Hay una operación sin resolver.', { exact: true }),
      ).toBeVisible();
      assert.equal(
        (await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference]))
          .rowCount,
        1,
      );
      await page.getByRole('button', { name: 'Reintentar operación', exact: true }).click();
      await expect(card(reference)).toHaveCount(1);
      assert.equal(
        (await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference]))
          .rowCount,
        1,
      );
      await page.unroute(system.apiUrl + '/orders', intercept);
    },
  );
  await step(
    'S09',
    'Caída real de API conserva notas y permite guardar tras reinicio',
    async () => {
      const reference = `E2E-OFFLINE-${run}`;
      await newOrder(reference, 'Texto conservado durante desconexión');
      await system.stopApi();
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: /Sin conexión/ })).toBeVisible({
        timeout: 20000,
      });
      await expect(page.getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
      await expect(page.locator('.editor textarea')).toHaveValue(
        'Texto conservado durante desconexión',
      );
      await system.restartApi();
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      await connected();
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(card(reference)).toHaveCount(1);
      assert.equal((await orderByReference(mainReference)).status, 'entregado');
    },
  );
  await step(
    'S10',
    'CLI de los tres canales genera borradores visibles sin conexión externa',
    async () => {
      for (const filename of [
        'whatsapp-message.json',
        'pedidosya-order.json',
        'uber-eats-order.json',
      ]) {
        const result = spawnSync(
          process.execPath,
          [
            path.join(root, 'apps/api/scripts/simulate-channel.mjs'),
            path.join(root, 'tests/channels', filename),
            '--dispatch-simulation',
          ],
          {
            cwd: root,
            env: {
              ...process.env,
              COPILOTO_API_URL: system.apiUrl,
              COPILOTO_USERNAME: system.users.admin.username,
              COPILOTO_PASSWORD: system.users.admin.password,
            },
            windowsHide: true,
            encoding: 'utf8',
            timeout: 30000,
          },
        );
        assert.equal(result.status, 0, 'El CLI debe completar la simulación.');
        const event = JSON.parse(result.stdout);
        assert.equal(event.status, 'completed');
        assert.ok(event.orderId);
        const saved = await system.request(
          'GET',
          `/orders/${event.orderId}`,
          undefined,
          adminToken,
        );
        assert.equal(saved.status, 'borrador');
        assert.equal(saved.confirmedBy, null);
      }
      await view('Atención');
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      await page.locator('.toolbar select').selectOption('whatsapp');
      await expect(page.locator('.review-grid .order-card')).toHaveCount(1, { timeout: 20000 });
      await page.locator('.toolbar select').selectOption('all');
    },
  );
  await step(
    'S11',
    'Sugerencia manual se copia exactamente en Electron sin registrar envío',
    async () => {
      const customer = `E2E persona ${run}`;
      const event = await channelEvent({
        mode: 'manual',
        text: 'Quiero hablar con una persona',
        customer,
      });
      assert.equal(event.status, 'human_required');
      await system.request(
        'POST',
        `/conversations/${event.conversationId}/messages`,
        {
          externalMessageId: randomUUID(),
          direction: 'inbound',
          body: '<img src=x onerror="window.e2eInjected=true">Texto literal de prueba',
        },
        adminToken,
      );
      const output = (
        await system.request(
          'GET',
          `/conversations/${event.conversationId}/outbound`,
          undefined,
          adminToken,
        )
      )[0];
      await openConversation(customer);
      await expect(page.locator('.message-panel')).toContainText('Sugerencia · no enviada');
      await expect(
        page.locator('.message.inbound').filter({ hasText: 'Texto literal de prueba' }),
      ).toContainText('<img');
      assert.equal(await page.locator('.message-panel img').count(), 0);
      assert.equal(await page.evaluate(() => window.e2eInjected), undefined);
      const previous = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
      try {
        await page.getByRole('button', { name: 'Copiar respuesta', exact: true }).click();
        await expect(page.getByText(/Respuesta copiada\./)).toBeVisible();
        assert.equal(
          await electronApp.evaluate(({ clipboard }) => clipboard.readText()),
          output.body,
        );
      } finally {
        await electronApp.evaluate(({ clipboard }, text) => clipboard.writeText(text), previous);
      }
      assert.equal(
        (
          await system.pool.query(
            "SELECT id FROM messages WHERE conversation_id=$1 AND direction='outbound'",
            [event.conversationId],
          )
        ).rowCount,
        0,
      );
      await shot('05-sugerencia-manual');
      await page.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
    },
  );
  await step(
    'S12',
    'Tomar conversación cancela respuesta pendiente y reactivar no la resucita',
    async () => {
      const customer = `E2E toma ${run}`;
      const event = await channelEvent({ customer });
      await openConversation(customer);
      await expect(
        page.getByRole('button', { name: 'Ejecutar simulación', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Tomar conversación', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Reactivar conversación', exact: true }),
      ).toBeVisible();
      await expect(page.locator('.message-panel')).toContainText('Respuesta cancelada', {
        timeout: 15000,
      });
      await page.getByRole('button', { name: 'Reactivar conversación', exact: true }).click();
      assert.equal(
        (
          await system.request(
            'GET',
            `/conversations/${event.conversationId}/outbound`,
            undefined,
            adminToken,
          )
        )[0].status,
        'cancelled',
      );
      await page.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
    },
  );
  await step(
    'S13',
    'Pausa global bloquea automatización y simulación posterior registra una sola salida',
    async () => {
      await view('Catálogo');
      await page.getByRole('button', { name: 'Pausar asistente', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Reactivar asistente', exact: true }),
      ).toBeVisible();
      const blocked = await channelEvent();
      assert.equal(blocked.reason, 'ASSISTANT_PAUSED');
      assert.equal(
        (
          await system.request(
            'GET',
            `/conversations/${blocked.conversationId}/outbound`,
            undefined,
            adminToken,
          )
        ).length,
        0,
      );
      await page.getByRole('button', { name: 'Reactivar asistente', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Pausar asistente', exact: true }),
      ).toBeVisible();
      const customer = `E2E simulación ${run}`;
      const event = await channelEvent({ customer });
      await openConversation(customer);
      await page.getByRole('button', { name: 'Ejecutar simulación', exact: true }).click();
      await expect(page.locator('.message-panel')).toContainText(
        'Simulación completada · sin envío al proveedor',
        { timeout: 15000 },
      );
      await expect(
        page.getByRole('button', { name: 'Ejecutar simulación', exact: true }),
      ).toHaveCount(0);
      assert.equal(
        (
          await system.pool.query(
            "SELECT id FROM messages WHERE conversation_id=$1 AND direction='outbound'",
            [event.conversationId],
          )
        ).rowCount,
        1,
      );
      await shot('06-simulacion');
      await page.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
    },
  );
  await step(
    'S14',
    'Reiniciar API y Electron conserva pedidos guardados y exige nuevo login',
    async () => {
      await system.restartApi();
      ({ page, electronApp } = await system.restartDesktop());
      page.setDefaultTimeout(15000);
      await expect(page.getByRole('heading', { name: 'Todo listo para atender' })).toBeVisible();
      await login('atencion');
      await view('Cocina');
      await expect(card(mainReference)).toContainText('Entregado');
      assert.equal((await orderByReference(mainReference)).totalClp, 10000);
      await shot('07-reinicio-persistente');
    },
  );
  await step(
    'S15',
    'Delivery exige dirección antes de guardar y conserva el dato en PostgreSQL',
    async () => {
      const reference = `E2E-DELIVERY-${run}`;
      await newOrder(reference, 'Entrega ficticia de prueba');
      await page.locator('.editor').getByLabel('Entrega', { exact: true }).selectOption('delivery');
      const address = page.getByLabel('Dirección', { exact: true });
      await expect(address).toBeVisible();
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      assert.equal(await address.evaluate((input) => input.validity.valueMissing), true);
      assert.equal(
        (await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference]))
          .rowCount,
        0,
      );
      await address.fill('Dirección ficticia E2E 123');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(card(reference)).toHaveCount(1);
      const saved = await orderByReference(reference);
      assert.equal(saved.deliveryMode, 'delivery');
      assert.equal(saved.deliveryAddress, 'Dirección ficticia E2E 123');
    },
  );
  await step(
    'S16',
    'Otro usuario no hereda el formulario sin guardar de la sesión expirada',
    async () => {
      const reference = `E2E-PRIVATE-${run}`;
      const notes = `Formulario privado ficticio ${run}`;
      await newOrder(reference, notes);
      await system.pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [
        system.users.atencion.id,
      ]);
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Tu sesión expiró' })).toBeVisible();
      await login('cocina', true);
      await expect(page.locator('.editor')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(notes);
      assert.equal(
        (await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference]))
          .rowCount,
        0,
      );
      await logout();
      await login('atencion');
    },
  );
  await step(
    'S17',
    'Atención rechaza y cancela con motivo e historial; cocina no recibe estas acciones',
    async () => {
      const rejectedReference = `E2E-REJECT-${run}`;
      await newOrder(rejectedReference, 'Borrador sintético para rechazo');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(card(rejectedReference)).toHaveCount(1);
      await card(rejectedReference)
        .getByRole('button', { name: 'Rechazar pedido', exact: true })
        .click();
      let modal = page.getByRole('dialog');
      await modal.getByLabel('Motivo', { exact: true }).fill('   ');
      await modal.getByRole('button', { name: 'Confirmar rechazo', exact: true }).click();
      await expect(modal.getByRole('alert')).toContainText('Indica un motivo');
      const rejectionReason = `Sin disponibilidad ficticia ${run}`;
      await modal.getByLabel('Motivo', { exact: true }).fill(rejectionReason);
      await modal.getByRole('button', { name: 'Confirmar rechazo', exact: true }).click();
      await expect(modal).toHaveCount(0);
      await expect(card(rejectedReference)).toContainText('Rechazado');
      await card(rejectedReference)
        .getByRole('button', { name: 'Ver historial', exact: true })
        .click();
      await expect(page.getByRole('dialog')).toContainText(rejectionReason);
      await page.getByRole('button', { name: 'Cerrar historial', exact: true }).click();
      const cancelledReference = `E2E-CANCEL-${run}`;
      await newOrder(cancelledReference, 'Pedido sintético para cancelación');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await card(cancelledReference)
        .getByRole('button', { name: /Confirmar pedido/ })
        .click();
      await view('Cocina');
      await card(cancelledReference)
        .getByRole('button', { name: 'Cancelar pedido', exact: true })
        .click();
      modal = page.getByRole('dialog');
      await modal
        .getByLabel('Motivo', { exact: true })
        .fill('Cliente solicita cancelación ficticia');
      await modal.getByRole('button', { name: 'Confirmar cancelación', exact: true }).click();
      await expect(modal).toHaveCount(0);
      await expect(card(cancelledReference)).toContainText('Cancelado');
      for (const reference of [rejectedReference, cancelledReference]) {
        const saved = await orderByReference(reference);
        const history = await system.request(
          'GET',
          `/orders/${saved.id}/history`,
          undefined,
          adminToken,
        );
        assert.equal(history.at(-1).actorId, system.users.atencion.id);
        assert.ok(history.at(-1).reason);
      }
      await logout();
      await login('cocina');
      await expect(page.getByRole('button', { name: 'Cancelar pedido', exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByRole('button', { name: 'Rechazar pedido', exact: true })).toHaveCount(
        0,
      );
      await logout();
      await login('atencion');
    },
  );
  await step(
    'S18',
    'Cierre protege una operación incierta y reinicio conserva la misma solicitud sólo para su usuario',
    async () => {
      const reference = `E2E-RESTART-RETRY-${run}`;
      let lose = true;
      await page.route(system.apiUrl + '/orders', async (route) => {
        if (route.request().method() === 'POST' && lose) {
          lose = false;
          await route.fetch();
          await route.abort('failed');
        } else await route.continue();
      });
      await newOrder(reference, 'Commit seguido de cierre forzado de prueba');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(
        page.getByText('Hay una operación sin resolver.', { exact: true }),
      ).toBeVisible();
      const journalSafe = await page.evaluate(() => {
        const records = Object.keys(localStorage)
          .filter((key) => key.startsWith('copiloto.pending.v1:'))
          .map((key) => localStorage.getItem(key));
        return (
          records.length === 1 &&
          records.every((value) => !/"(?:token|password|authorization)"/i.test(value))
        );
      });
      assert.equal(journalSafe, true);
      const closeProtected = await electronApp.evaluate(({ BrowserWindow, dialog }) => {
        dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
        const window = BrowserWindow.getAllWindows()[0];
        window.close();
        return !window.isDestroyed();
      });
      assert.equal(closeProtected, true);
      assert.equal(
        (await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference]))
          .rowCount,
        1,
      );
      // Force only this test-owned window to simulate an OS/process interruption;
      // normal closure above was denied. Its persistent profile is reused.
      const closed = page.waitForEvent('close');
      await electronApp.evaluate(({ BrowserWindow }) => {
        setTimeout(() => BrowserWindow.getAllWindows()[0]?.destroy(), 50);
      });
      await closed;
      ({ page, electronApp } = await system.restartDesktop());
      page.setDefaultTimeout(15000);
      await login('cocina');
      await expect(page.getByText('Hay una operación sin resolver.', { exact: true })).toHaveCount(
        0,
      );
      await logout();
      await login('atencion');
      await expect(
        page.getByText('Hay una operación sin resolver.', { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: '+ Nuevo pedido', exact: true }),
      ).toBeDisabled();
      await page.getByRole('button', { name: 'Reintentar operación', exact: true }).click();
      await expect(page.getByText('Hay una operación sin resolver.', { exact: true })).toHaveCount(
        0,
      );
      await expect(card(reference)).toHaveCount(1);
      assert.equal(
        (await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [reference]))
          .rowCount,
        1,
      );
      await shot('08-reinicio-operacion-recuperada');
    },
  );
  await step(
    'S19',
    'El escritorio muestra un evento fallido y permite derivarlo a revisión sin repetir generación',
    async () => {
      const customer = `E2E incidencia ${run}`;
      const saved = await system.request(
        'POST',
        '/channels/simulate',
        {
          channel: 'whatsapp',
          mode: 'simulated',
          externalEventId: randomUUID(),
          externalCustomerId: customer,
          occurredAt: new Date().toISOString(),
          text: 'Consulta sintética pendiente',
        },
        adminToken,
      );
      await system.pool.query(
        "UPDATE channel_events SET status='failed',reason='E2E_PROCESSING_FAILURE' WHERE id=$1",
        [saved.event.id],
      );
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      const incident = page
        .locator('.inbox-alerts article')
        .filter({ hasText: 'E2E_PROCESSING_FAILURE' });
      await expect(incident).toHaveCount(1);
      await incident.getByRole('button', { name: 'Derivar a revisión', exact: true }).click();
      await expect(
        incident.getByRole('button', { name: 'Derivar a revisión', exact: true }),
      ).toHaveCount(0);
      const event = await system.request(
        'GET',
        `/channels/events/${saved.event.id}`,
        undefined,
        adminToken,
      );
      assert.equal(event.status, 'human_required');
      assert.equal(
        (await system.pool.query('SELECT id FROM llm_runs WHERE event_id=$1', [event.id])).rowCount,
        0,
      );
      await shot('09-incidencia-visible');
    },
  );
  await step(
    'S20',
    'Fixture de marketplace conserva importe externo y exige revisión humana antes de cocina',
    async () => {
      // This is a synthetic domain fixture inserted through the real service and
      // PostgreSQL. It does not contact PedidosYa or establish a real integration.
      const { MarketplaceService } = await import(
        new URL('../../apps/api/dist/marketplaces/service.js', import.meta.url)
      );
      const reference = `E2E-MARKET-${run}`;
      const storeId = `E2E-STORE-${run}`;
      const externalProductId = `E2E-SKU-${run}`;
      const product = (
        await system.pool.query(
          'SELECT id,name,price_clp FROM products WHERE price_clp=1000 AND available=true ORDER BY id LIMIT 1',
        )
      ).rows[0];
      assert.ok(product, 'La semilla sintética debe ofrecer un producto disponible de 1000 CLP.');
      await system.request(
        'POST',
        '/marketplaces/mappings',
        {
          channel: 'pedidosya',
          environment: 'sandbox',
          storeId,
          externalProductId,
          kind: 'product',
          productId: product.id,
          asNote: false,
        },
        adminToken,
      );
      let providerCalls = 0;
      const service = new MarketplaceService(system.pool, {
        workerEnabled: false,
        transport: {
          fetchOrder: async () => {
            providerCalls++;
            throw new Error('The synthetic fixture must not fetch a provider.');
          },
          command: async () => {
            providerCalls++;
            throw new Error('The synthetic fixture must not send to a provider.');
          },
        },
      });
      const occurredAt = new Date().toISOString();
      const order = {
        channel: 'pedidosya',
        storeId,
        externalOrderId: reference,
        externalStatus: 'ACCEPTED',
        acceptanceStatus: 'accepted',
        occurredAt,
        currency: 'CLP',
        moneyScale: 1,
        items: [
          {
            externalProductId,
            name: 'Agua sintética de plataforma',
            quantity: 2,
            unitAmount: 1300,
            lineAmount: 2600,
            notes: '',
            modifiers: [],
          },
        ],
        subtotalAmount: 2600,
        discountAmount: 100,
        charges: [],
        totalAmount: 2500,
        deliveryMode: 'retiro',
        notes: 'Fixture E2E; no conexión real de proveedor',
      };
      const accepted = await service.ingest({
        channel: 'pedidosya',
        environment: 'sandbox',
        storeId,
        externalEventId: randomUUID(),
        externalOrderId: reference,
        occurredAt,
        kind: 'order',
        order,
      });
      await service.process(accepted.event.id);
      const market = (
        await system.pool.query(
          'SELECT id,order_id,snapshot,status FROM marketplace_orders WHERE external_order_id=$1 AND store_id=$2',
          [reference, storeId],
        )
      ).rows[0];
      assert.ok(market.order_id);
      assert.equal(market.status, 'imported');
      const internal = await system.request(
        'GET',
        `/orders/${market.order_id}`,
        undefined,
        adminToken,
      );
      assert.equal(internal.totalClp, 2000);
      assert.equal(internal.status, 'pendiente_revision');
      assert.equal(internal.marketplace.totalAmount, 2500);
      assert.equal(internal.marketplace.financialMismatch, true);
      await view('Atención');
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      const platformCard = page
        .locator('.marketplace-panel .order-card')
        .filter({ hasText: reference });
      await expect(platformCard).toHaveCount(1);
      await expect(platformCard).toContainText('sandbox');
      await expect(platformCard).toContainText(
        new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' }).format(2500),
      );
      const internalCard = page
        .locator('.review-panel .order-card')
        .filter({ hasText: internal.externalOrderId });
      await expect(internalCard).toHaveCount(1);
      await expect(internalCard).toContainText('El importe externo difiere del catálogo local');
      const confirm = internalCard.getByRole('button', { name: /Confirmar pedido/ });
      await expect(confirm).toBeDisabled();
      let confirmRequests = 0;
      const observe = (request) => {
        if (
          request.method() === 'POST' &&
          request.url() === system.apiUrl + `/orders/${market.order_id}/confirm`
        )
          confirmRequests++;
      };
      page.on('request', observe);
      try {
        await confirm.evaluate((button) => button.click());
        assert.equal(confirmRequests, 0);
        assert.equal(
          (await system.request('GET', `/orders/${market.order_id}`, undefined, adminToken)).status,
          'pendiente_revision',
        );
        await internalCard
          .getByRole('checkbox', {
            name: 'Revisé los productos y el importe original de la plataforma',
            exact: true,
          })
          .check();
        await expect(confirm).toBeEnabled();
        await confirm.click();
        await expect(internalCard).toHaveCount(0);
        assert.equal(confirmRequests, 1);
      } finally {
        page.off('request', observe);
      }
      await view('Cocina');
      await expect(card(internal.externalOrderId)).toContainText('Confirmado');
      const saved = await system.request(
        'GET',
        `/orders/${market.order_id}`,
        undefined,
        adminToken,
      );
      assert.equal(saved.confirmedBy, system.users.atencion.id);
      assert.equal(saved.totalClp, 2000);
      assert.equal(saved.marketplace.totalAmount, 2500);
      assert.equal(providerCalls, 0);
      await shot('10-marketplace-revision-humana');
    },
  );
  await step(
    'S21',
    'Pedido conserva su conversación de origen y atención evalúa una respuesta útil registrada',
    async () => {
      const customer = `E2E trazabilidad ${run}`;
      const conversation = await system.request(
        'POST',
        '/conversations',
        { channel: 'manual', externalCustomerId: customer },
        adminToken,
      );
      const inbound = await system.request(
        'POST',
        `/conversations/${conversation.id}/messages`,
        {
          externalMessageId: randomUUID(),
          direction: 'inbound',
          body: `¿Cuánto cuesta el completo? Consulta sintética ${run}`,
        },
        adminToken,
      );
      const outbound = await system.request(
        'POST',
        `/conversations/${conversation.id}/messages`,
        {
          externalMessageId: randomUUID(),
          direction: 'outbound',
          body: `El completo cuesta 3000 CLP según catálogo de prueba ${run}.`,
        },
        adminToken,
      );
      await openConversation(customer);
      const reference = `E2E-TRACE-${run}`;
      await newOrder(reference, 'Pedido sintético vinculado con la consulta del cliente');
      const editor = page.locator('.editor');
      const origin = editor.getByLabel('Conversación de origen (opcional)', { exact: true });
      await origin.selectOption(conversation.id);
      await editor.getByLabel('Canal', { exact: true }).selectOption('whatsapp');
      await expect(origin).toHaveValue('');
      await expect(origin.locator(`option[value="${conversation.id}"]`)).toHaveCount(0);
      await editor.getByLabel('Canal', { exact: true }).selectOption('manual');
      await origin.selectOption(conversation.id);
      await editor.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(card(reference)).toHaveCount(1);
      let saved = await orderByReference(reference);
      assert.equal(saved.conversationId, conversation.id);
      assert.equal(saved.channel, 'manual');
      await card(reference).getByRole('button', { name: 'Editar borrador', exact: true }).click();
      await expect(editor.getByLabel('Canal', { exact: true })).toBeDisabled();
      await expect(origin).toBeDisabled();
      await expect(origin).toHaveValue(conversation.id);
      await editor
        .getByLabel('Observaciones del pedido', { exact: true })
        .fill('Revisión conserva el vínculo original');
      await editor
        .getByRole('button', { name: 'Guardar cambios y recalcular', exact: true })
        .click();
      await expect(editor).toHaveCount(0);
      saved = await orderByReference(reference);
      assert.equal(saved.conversationId, conversation.id);
      assert.equal(saved.channel, 'manual');
      await openConversation(customer);
      const query = page
        .locator('.message-panel .message.inbound')
        .filter({ hasText: inbound.body });
      await expect(
        query.getByRole('button', { name: 'Marcar respuesta útil', exact: true }),
      ).toBeDisabled();
      await query.getByRole('combobox').selectOption(outbound.id);
      await query.getByRole('button', { name: 'Marcar respuesta útil', exact: true }).click();
      await expect(query).toContainText('Respuesta útil evaluada');
      await expect(
        query.getByRole('button', { name: 'Marcar respuesta útil', exact: true }),
      ).toHaveCount(0);
      const assessed = (
        await system.request(
          'GET',
          `/conversations/${conversation.id}/messages`,
          undefined,
          adminToken,
        )
      ).find((message) => message.id === inbound.id);
      assert.equal(assessed.firstUsefulResponseAt, outbound.receivedAt);
      assert.equal(assessed.usefulResponse.messageId, outbound.id);
      assert.equal(assessed.usefulResponse.markedBy, system.users.atencion.id);
      assert.ok(assessed.usefulResponse.markedAt);
      await shot('11-trazabilidad-respuesta-util');
    },
  );
  await step(
    'S22',
    'Métricas separa simulaciones, exporta sin convertir datos ausentes en cero y restringe cocina',
    async () => {
      await view('Métricas');
      const metrics = page.locator('.metrics-panel');
      await expect(metrics.getByRole('table').first()).toBeVisible();
      const current = await system.request(
        'GET',
        '/metrics?scope=operational',
        undefined,
        adminToken,
      );
      assert.ok(current.usefulResponse.samples >= 1);
      await expect(
        metrics
          .getByRole('row')
          .filter({
            has: page.getByRole('rowheader', { name: 'Consultas evaluadas', exact: true }),
          })
          .getByRole('cell')
          .first(),
      ).toHaveText(String(current.usefulResponse.samples));
      await expect(metrics).toContainText('Alcance aplicado: Operación, excluye simulaciones');
      await metrics.getByLabel('Alcance de los datos', { exact: true }).selectOption('simulated');
      await metrics.getByRole('button', { name: 'Consultar métricas', exact: true }).click();
      await expect(metrics).toContainText('Alcance aplicado: Sólo simulaciones');
      await metrics.getByLabel('Alcance de los datos', { exact: true }).selectOption('operational');
      await metrics.getByLabel('Desde (hora local)', { exact: true }).fill('2099-01-01T00:00');
      await metrics
        .getByLabel('Hasta (exclusivo, hora local)', { exact: true })
        .fill('2099-01-02T00:00');
      await metrics.getByRole('button', { name: 'Consultar métricas', exact: true }).click();
      const median = metrics.getByRole('row').filter({
        has: page.getByRole('rowheader', { name: 'Mediana de respuesta útil', exact: true }),
      });
      await expect(median.getByRole('cell').first()).toHaveText('Sin medir');
      await expect(
        metrics
          .getByRole('row')
          .filter({
            has: page.getByRole('rowheader', { name: 'Consultas entrantes', exact: true }),
          })
          .getByRole('cell')
          .first(),
      ).toHaveText('0');
      await expect(metrics).toContainText('Alcance aplicado: Operación, excluye simulaciones');
      // Choose a test-owned destination in Electron before clicking the real CSV
      // export, so the native save dialog cannot block the unattended campaign.
      const csvPath = path.join(system.artifactsDir, 'metrics-empty-period.csv');
      await electronApp.evaluate(({ session }, destination) => {
        globalThis.__copilotoMetricsDownload = null;
        session.defaultSession.once('will-download', (_event, item) => {
          item.setSavePath(destination);
          item.once('done', (_event, state) => {
            globalThis.__copilotoMetricsDownload = { state, path: item.getSavePath() };
          });
        });
      }, csvPath);
      await metrics.getByRole('button', { name: 'Exportar métricas CSV', exact: true }).click();
      await expect
        .poll(() => electronApp.evaluate(() => globalThis.__copilotoMetricsDownload?.state), {
          timeout: 15000,
        })
        .toBe('completed');
      const csv = await readFile(csvPath, 'utf8');
      assert.ok(csv.startsWith('\ufeff'));
      assert.ok(csv.includes('"Mediana respuesta útil";"Sin medir"'));
      assert.ok(csv.includes('"Consultas entrantes";"0"'));
      assert.ok(csv.includes('"Alcance de datos";"operational"'));
      assert.ok(csv.includes('"Límite exclusivo"'));
      assert.equal(csv.includes(`E2E trazabilidad ${run}`), false);
      await shot('12-metricas-cobertura-periodo', metrics);
      await logout();
      await login('cocina');
      await expect(
        page.getByRole('navigation').getByRole('button', { name: 'Métricas', exact: true }),
      ).toHaveCount(0);
      await expect(page.locator('.metrics-panel')).toHaveCount(0);
      await logout();
      await login('atencion');
    },
  );
  await step(
    'S23',
    'Sólo administración concilia una operación incierta con evidencia y sin reenviarla',
    async () => {
      // Model an interrupted acknowledgement on the S20 synthetic sandbox order.
      // No provider transport is invoked to prepare or reconcile this fixture.
      const parent = (
        await system.pool.query(
          'SELECT id FROM marketplace_orders WHERE external_order_id=$1 AND store_id=$2',
          [`E2E-MARKET-${run}`, `E2E-STORE-${run}`],
        )
      ).rows[0];
      assert.ok(parent);
      const command = (
        await system.pool.query(
          `INSERT INTO marketplace_commands(marketplace_order_id,actor_id,idempotency_key,request_hash,action,status,attempts,last_error)
      VALUES($1,$2,$3,$4,'accept','uncertain',1,'DISPATCH_INTERRUPTED') RETURNING id`,
          [parent.id, system.users.admin.id, randomUUID(), 'a'.repeat(64)],
        )
      ).rows[0];
      await system.pool.query(
        "UPDATE marketplace_orders SET acceptance_status='uncertain',review_reason='COMMAND_RECONCILIATION_REQUIRED' WHERE id=$1",
        [parent.id],
      );
      await view('Cocina');
      await view('Atención');
      const platformCard = page
        .locator('.marketplace-panel .order-card')
        .filter({ hasText: `E2E-MARKET-${run}` });
      await expect(platformCard).toContainText('uncertain');
      const commandsRequest = page.waitForRequest(
        (request) =>
          request.method() === 'GET' &&
          request.url() === system.apiUrl + `/marketplaces/orders/${parent.id}/commands`,
      );
      await platformCard
        .getByRole('button', { name: 'Ver operaciones externas', exact: true })
        .click();
      await expect(platformCard.locator('.external-commands')).toContainText(
        'DISPATCH_INTERRUPTED',
      );
      await expect(
        platformCard.getByRole('button', { name: 'Conciliar resultado verificado', exact: true }),
      ).toHaveCount(0);
      // Reuse the current renderer session for the direct permission check rather
      // than creating an extra login in this deliberately accelerated campaign.
      const attentionToken = (await (await commandsRequest).headerValue('authorization'))?.replace(
        /^Bearer /,
        '',
      );
      assert.ok(attentionToken);
      secrets.push(attentionToken);
      const evidence = `Comprobante sintético de aceptación E2E ${run}; sin contacto con proveedor.`;
      const body = {
        acceptanceStatus: 'accepted',
        actionApplied: true,
        evidence,
        expectedAttempt: 1,
      };
      await assert.rejects(
        system.request(
          'POST',
          `/marketplaces/commands/${command.id}/reconcile`,
          body,
          attentionToken,
        ),
        (error) => error.status === 403,
      );
      assert.equal(
        (
          await system.pool.query('SELECT status FROM marketplace_commands WHERE id=$1', [
            command.id,
          ])
        ).rows[0].status,
        'uncertain',
      );
      await logout();
      await login('admin');
      await expect(platformCard).toHaveCount(1);
      await platformCard
        .getByRole('button', { name: 'Ver operaciones externas', exact: true })
        .click();
      await platformCard
        .getByRole('button', { name: 'Conciliar resultado verificado', exact: true })
        .click();
      const modal = page.getByRole('dialog', { name: 'Conciliar operación externa', exact: true });
      await expect(modal).toContainText('no vuelve a enviar la operación');
      await expect(
        modal.getByRole('button', { name: 'Guardar conciliación', exact: true }),
      ).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeDisabled();
      await modal
        .getByLabel('Estado verificado en plataforma', { exact: true })
        .selectOption('pending');
      await modal
        .getByLabel('¿La acción se aplicó en el proveedor?', { exact: true })
        .selectOption('true');
      await modal.getByLabel('Evidencia de la verificación', { exact: true }).fill(evidence);
      await modal
        .getByRole('checkbox', {
          name: 'Verifiqué el estado en el proveedor y la evidencia indicada',
          exact: true,
        })
        .check();
      let dispatchRequests = 0,
        reconcileRequests = 0;
      const reconciliationBodies = [];
      const reconcileUrl = system.apiUrl + `/marketplaces/commands/${command.id}/reconcile`;
      const observe = (request) => {
        if (
          request.method() === 'POST' &&
          request.url().endsWith(`/marketplaces/commands/${command.id}/dispatch`)
        )
          dispatchRequests++;
        if (request.method() === 'POST' && request.url() === reconcileUrl) {
          reconcileRequests++;
          reconciliationBodies.push(request.postDataJSON());
        }
      };
      let loseAcknowledgement = true;
      await page.route(reconcileUrl, async (route) => {
        if (loseAcknowledgement) {
          loseAcknowledgement = false;
          await route.fetch();
          await route.abort('failed');
        } else await route.continue();
      });
      page.on('request', observe);
      try {
        await modal.getByRole('button', { name: 'Guardar conciliación', exact: true }).click();
        await expect(modal.getByRole('alert')).toContainText(
          'requiere que el pedido figure aceptado',
        );
        assert.equal(reconcileRequests, 0);
        await modal
          .getByLabel('Estado verificado en plataforma', { exact: true })
          .selectOption('accepted');
        await shot('13-conciliacion-verificada-formulario', modal);
        await modal.getByRole('button', { name: 'Guardar conciliación', exact: true }).click();
        await expect(
          modal.getByRole('button', { name: 'Reintentar conciliación', exact: true }),
        ).toBeEnabled();
        assert.equal(
          (
            await system.pool.query('SELECT status FROM marketplace_commands WHERE id=$1', [
              command.id,
            ])
          ).rows[0].status,
          'sent',
        );
        assert.equal(
          (
            await system.pool.query(
              "SELECT id FROM marketplace_audit WHERE marketplace_order_id=$1 AND action='staff_reconciled'",
              [parent.id],
            )
          ).rowCount,
          1,
        );
        await modal.getByRole('button', { name: 'Reintentar conciliación', exact: true }).click();
        await expect(modal).toHaveCount(0);
        await expect(platformCard.locator('.external-commands')).toContainText('accept · sent');
        await expect(
          platformCard.getByRole('button', { name: 'Conciliar resultado verificado', exact: true }),
        ).toHaveCount(0);
        assert.equal(reconcileRequests, 2);
        assert.equal(dispatchRequests, 0);
        assert.deepEqual(reconciliationBodies, [body, body]);
      } finally {
        page.off('request', observe);
        await page.unroute(reconcileUrl);
      }
      const saved = (
        await system.pool.query(
          'SELECT status,attempts,last_error FROM marketplace_commands WHERE id=$1',
          [command.id],
        )
      ).rows[0];
      assert.deepEqual(saved, { status: 'sent', attempts: 1, last_error: 'STAFF_RECONCILED' });
      assert.equal(
        (
          await system.pool.query('SELECT acceptance_status FROM marketplace_orders WHERE id=$1', [
            parent.id,
          ])
        ).rows[0].acceptance_status,
        'accepted',
      );
      const audit = (
        await system.pool.query(
          "SELECT actor_id,detail FROM marketplace_audit WHERE marketplace_order_id=$1 AND action='staff_reconciled'",
          [parent.id],
        )
      ).rows;
      assert.deepEqual(audit, [{ actor_id: system.users.admin.id, detail: evidence }]);
      await view('Cocina');
      await view('Atención');
      await platformCard
        .getByRole('button', { name: 'Ver operaciones externas', exact: true })
        .click();
      await expect(platformCard.locator('.external-commands')).toContainText(
        'Resultado conciliado por administración.',
      );
      await shot('14-conciliacion-persistida', platformCard);
    },
  );
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.failure = safeError(error);
  if (system && page && !page.isClosed()) {
    try {
      await shot('failure');
    } catch {
      /* Ignora fallo al capturar pantalla de error. */
    }
  }
  console.error('Falló la prueba integrada: ' + safeError(error));
  if (!system && error.artifactsDir) {
    report.cleanup = error.cleanup;
    await writeFile(
      path.join(error.artifactsDir, 'system-report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
    console.log(
      'Reporte: ' + path.relative(root, path.join(error.artifactsDir, 'system-report.json')),
    );
  }
  process.exitCode = 1;
} finally {
  if (system) {
    report.cleanup = await system.close();
    if (
      !report.cleanup.databaseDropped ||
      report.cleanup.failures.length ||
      !report.cleanup.electronClosed ||
      !report.cleanup.apiStopped ||
      !report.cleanup.poolClosed ||
      !report.cleanup.adminClosed
    ) {
      report.status = 'failed';
      process.exitCode = 1;
    }
    report.completedAt = new Date().toISOString();
    const output = path.join(system.artifactsDir, 'system-report.json');
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        status: report.status,
        passed: report.cases.filter((c) => c.status === 'passed').length,
        failed: report.cases.filter((c) => c.status === 'failed').length,
        report: path.relative(root, output),
        cleanup: report.cleanup,
      }),
    );
  }
}
