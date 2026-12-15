import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createSystemEnvironment } from './environment.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { expect } = require('playwright/test');
const args = process.argv.slice(2);
if (args.some((value) => value !== '--quick') || args.length > 1)
  throw new Error('La demo sólo admite --quick para verificar el guion sin su duración final.');
const quick = args.includes('--quick');
const scale = quick ? 0.025 : 1;
const report = {
  kind: 'synthetic-electron-demonstration',
  startedAt: new Date().toISOString(),
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim(),
  sourceHadUncommittedChanges: !!execFileSync('git', ['status', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim(),
  mode: quick ? 'quick-script-check' : 'full-demonstration',
  realProvidersContacted: false,
  realLlmInvoked: false,
  restaurantPilotVerified: false,
  cleanWindowsInstallationVerified: false,
  captionsOnlyOverlay: true,
  chapters: [],
  screenshots: [],
  video: null,
  cleanup: null,
};
let system, page, electronApp, token, recording, recordingStart;
const secrets = [];
const run = randomUUID().slice(0, 8);
const reference = 'DEMO-' + run;
const relative = (value) => path.relative(root, value).replaceAll('\\', '/');
const safeError = (error) =>
  secrets
    .reduce(
      (value, secret) => value.replaceAll(secret, '[oculto]'),
      String(error?.message ?? error),
    )
    .slice(0, 1800);
const card = (ref) => page.locator('.order-card').filter({ hasText: ref });
async function caption(title, description) {
  await page.evaluate(
    ({ title, description }) => {
      let panel = document.getElementById('synthetic-demo-caption');
      if (!panel) {
        panel = document.createElement('aside');
        panel.id = 'synthetic-demo-caption';
        Object.assign(panel.style, {
          position: 'fixed',
          inset: '0 0 auto 0',
          zIndex: '2147483647',
          background: '#102a43',
          color: 'white',
          padding: '12px 24px',
          font: '16px/1.35 Segoe UI, sans-serif',
          boxSizing: 'border-box',
          borderBottom: '4px solid #f9c74f',
          pointerEvents: 'none',
        });
        document.body.prepend(panel);
        document.body.style.paddingTop = '100px';
        document.documentElement.style.scrollPaddingTop = '120px';
      }
      panel.replaceChildren();
      const marker = document.createElement('div');
      marker.textContent =
        'DEMOSTRACIÓN SINTÉTICA · Base y usuarios aislados · Sin conexión a proveedores';
      Object.assign(marker.style, {
        color: '#f9c74f',
        fontSize: '13px',
        fontWeight: '700',
        letterSpacing: '.3px',
      });
      const heading = document.createElement('strong');
      heading.textContent = title;
      heading.style.display = 'block';
      heading.style.fontSize = '20px';
      const text = document.createElement('div');
      text.textContent = description;
      panel.append(marker, heading, text);
    },
    { title, description },
  );
}
async function pause(seconds) {
  await delay(seconds * 1000 * scale);
}
async function shot(name) {
  const file = path.join(system.artifactsDir, 'demo-' + name + '.png');
  await page.screenshot({ path: file, fullPage: false });
  report.screenshots.push(relative(file));
}
async function chapter(id, title, description, untilSecond, work) {
  const startedMs = Date.now() - recordingStart;
  await caption(title, description);
  await work();
  await shot(id);
  const remaining = untilSecond * 1000 * scale - (Date.now() - recordingStart);
  // Individual sleeps stay below 30 seconds so external orchestration can report progress.
  for (let wait = remaining; wait > 0; wait -= 30000) await delay(Math.min(wait, 30000));
  report.chapters.push({
    id,
    title,
    startedMs,
    completedMs: Date.now() - recordingStart,
    status: 'passed',
  });
  console.log('DEMO ' + id + ': ' + title);
}
async function connected() {
  await expect(page.getByRole('status').filter({ hasText: /^Conectado$/ })).toBeVisible({
    timeout: 20000,
  });
}
async function login(role) {
  await page
    .locator('.login-page')
    .getByLabel('Usuario', { exact: true })
    .fill(system.users[role].username);
  await page
    .locator('.login-page')
    .getByLabel('Contraseña', { exact: true })
    .fill(system.users[role].password);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(page.locator('.login-page')).toBeHidden();
  await connected();
}
async function view(name) {
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
}
async function logout() {
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.locator('.login-page')).toBeVisible();
}
async function storedOrder(ref) {
  const rows = await system.pool.query('SELECT id FROM orders WHERE external_order_id=$1', [ref]);
  assert.equal(rows.rowCount, 1);
  return system.request('GET', '/orders/' + rows.rows[0].id, undefined, token);
}
async function event(text, customer) {
  const accepted = await system.request(
    'POST',
    '/channels/simulate',
    {
      channel: 'whatsapp',
      mode: 'simulated',
      externalEventId: randomUUID(),
      externalCustomerId: customer,
      occurredAt: new Date().toISOString(),
      text,
    },
    token,
  );
  return system.request('POST', '/channels/events/' + accepted.event.id + '/process', {}, token);
}
async function conversation(customer) {
  await view('Atención');
  await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  const item = page.locator('article.conversation').filter({ hasText: customer });
  await expect(item).toHaveCount(1);
  await item.getByRole('button', { name: 'Ver mensajes' }).click();
  await expect(page.locator('.message-panel')).toBeVisible();
  const prepared = page
    .locator('.message-group')
    .filter({ has: page.getByText('Respuestas preparadas', { exact: true }) });
  if ((await prepared.getAttribute('open')) === null) await prepared.locator('summary').click();
}

try {
  system = await createSystemEnvironment({ recordVideo: true, hidden: true });
  ({ page, electronApp } = system);
  recording = page.video();
  assert.ok(
    recording,
    'Playwright debe ofrecer un archivo de video para la ventana real de Electron.',
  );
  recordingStart = Date.now();
  page.setDefaultTimeout(15000);
  for (const user of Object.values(system.users)) secrets.push(user.password);
  // A blocked external browser request fails the demo, rather than becoming provider evidence.
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== system.apiUrl) {
      report.externalRequestBlocked = true;
      await route.abort('blockedbyclient');
    } else await route.continue();
  });
  const auth = await system.request('POST', '/auth/login', {
    username: system.users.admin.username,
    password: system.users.admin.password,
  });
  token = auth.token;
  secrets.push(token);
  report.rendererSha256 = createHash('sha256')
    .update(await readFile(path.join(system.artifactsDir, 'app/dist/index.html')))
    .digest('hex');

  await chapter(
    '01',
    'Un escritorio, tres roles',
    'Atención revisa; cocina prepara; administración configura y concilia. Esta grabación no acredita operación real.',
    20,
    async () => {
      await pause(3);
      await login('atencion');
      await expect(page.getByRole('navigation')).toContainText('Atención');
    },
  );
  await chapter(
    '02',
    'Guardar y revisar el borrador',
    'Dos líneas de catálogo; importes calculados por el servidor. Un borrador todavía no aparece en cocina.',
    55,
    async () => {
      await view('Atención');
      await page.getByRole('button', { name: '+ Nuevo pedido', exact: true }).click();
      await page.getByLabel('Identificador externo (opcional)', { exact: true }).fill(reference);
      await page
        .locator('.editor-line')
        .nth(0)
        .locator('select')
        .selectOption('10000000-0000-4000-8000-000000000007');
      await page.locator('.editor-line').nth(0).getByRole('spinbutton').fill('2');
      await page.locator('.editor textarea').fill('Pedido de demostración: datos ficticios.');
      await pause(4);
      await page.getByRole('button', { name: '+ Agregar producto', exact: true }).click();
      await page
        .locator('.editor-line')
        .nth(1)
        .locator('select')
        .selectOption('10000000-0000-4000-8000-000000000006');
      await page.getByRole('button', { name: 'Guardar borrador', exact: true }).click();
      await expect(card(reference)).toContainText('6.600');
      assert.equal((await storedOrder(reference)).status, 'borrador');
      await pause(5);
      await view('Cocina');
      await expect(card(reference)).toHaveCount(0);
      await pause(3);
      await view('Atención');
    },
  );
  await chapter(
    '03',
    'Catálogo agotado bloquea la confirmación',
    'La disponibilidad se aplica antes de enviar la comanda. Reponer el producto habilita la revisión nuevamente.',
    80,
    async () => {
      await view('Catálogo');
      const product = page.getByRole('row').filter({ hasText: 'Completo italiano (demo)' });
      await product.getByRole('button').click();
      await expect(product).toContainText('Agotado');
      await pause(4);
      await view('Atención');
      await expect(
        card(reference).getByRole('button', { name: /Confirmar pedido/ }),
      ).toBeDisabled();
      await pause(5);
      await view('Catálogo');
      await product.getByRole('button').click();
      await expect(product).toContainText('Disponible');
      await view('Atención');
    },
  );
  await chapter(
    '04',
    'Confirmación humana para cocina',
    'El personal revisa el pedido y confirma. No se acepta una venta externa ni se cobra al cliente en este paso.',
    105,
    async () => {
      await expect(card(reference).getByRole('button', { name: /Confirmar pedido/ })).toBeEnabled();
      await pause(5);
      await card(reference)
        .getByRole('button', { name: /Confirmar pedido/ })
        .click();
      await expect(card(reference)).toHaveCount(0);
      assert.equal((await storedOrder(reference)).confirmedBy, system.users.atencion.id);
      await logout();
      await login('cocina');
      await expect(card(reference)).toContainText('Confirmado');
    },
  );
  await chapter(
    '05',
    'Cocina prepara y marca listo',
    'Cocina no tiene Atención ni entrega. Confirmado → En preparación → Listo conserva responsables e historial.',
    145,
    async () => {
      await expect(
        page.getByRole('navigation').getByRole('button', { name: 'Atención', exact: true }),
      ).toHaveCount(0);
      await pause(7);
      await card(reference)
        .getByRole('button', { name: 'Iniciar preparación', exact: true })
        .click();
      await expect(card(reference)).toContainText('En preparación');
      await pause(9);
      await card(reference).getByRole('button', { name: 'Marcar listo', exact: true }).click();
      await expect(card(reference)).toContainText('Listo');
      await expect(card(reference).getByRole('button', { name: 'Marcar entregado' })).toHaveCount(
        0,
      );
    },
  );
  await chapter(
    '06',
    'Atención entrega y consulta historial',
    'Entrega interna registrada por atención. Este estado no certifica un callback comercial de una plataforma.',
    165,
    async () => {
      await logout();
      await login('atencion');
      await view('Cocina');
      await card(reference).getByRole('button', { name: 'Marcar entregado', exact: true }).click();
      await expect(card(reference)).toContainText('Entregado');
      await pause(3);
      await card(reference).getByRole('button', { name: 'Ver historial', exact: true }).click();
      await expect(page.getByRole('dialog')).toContainText('Entregado');
      await pause(4);
      await page.getByRole('button', { name: 'Cerrar historial', exact: true }).click();
      const order = await storedOrder(reference);
      assert.equal(order.status, 'entregado');
    },
  );
  await chapter(
    '07',
    'WhatsApp simulado y toma humana',
    'Evento de laboratorio, reglas locales y salida simulada. Tomar conversación cancela la automatización pendiente.',
    210,
    async () => {
      const customer = 'DEMO WhatsApp simulado ' + run;
      const generated = await event('menú', customer);
      assert.equal(generated.status, 'completed');
      await conversation(customer);
      await pause(5);
      await page.getByRole('button', { name: 'Ejecutar simulación', exact: true }).click();
      await expect(page.locator('.message-panel')).toContainText(
        'Simulación completada · sin envío al proveedor',
      );
      await pause(6);
      const messages = await system.request(
        'GET',
        '/conversations/' + generated.conversationId + '/messages',
        undefined,
        token,
      );
      const reply = messages.find((message) => message.direction === 'outbound');
      assert.ok(reply);
      const query = page.locator('.message-panel .message.inbound').first();
      await query.getByRole('combobox').selectOption(reply.id);
      await query.getByRole('button', { name: 'Marcar respuesta útil', exact: true }).click();
      await expect(query).toContainText('Respuesta útil evaluada');
      await page.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
      const human = 'DEMO toma humana ' + run;
      const pending = await event('menú', human);
      await conversation(human);
      await page.getByRole('button', { name: 'Tomar conversación', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Reactivar conversación', exact: true }),
      ).toBeVisible();
      await pause(7);
      assert.equal(
        (
          await system.request(
            'GET',
            '/conversations/' + pending.conversationId + '/outbound',
            undefined,
            token,
          )
        )[0].status,
        'cancelled',
      );
      await page.getByRole('button', { name: 'Cerrar mensajes', exact: true }).click();
    },
  );
  await chapter(
    '08',
    'Marketplace: importe externo y revisión',
    'Fixture PedidosYa ya aceptado; no hubo conexión real. 2.500 CLP originales frente a 2.000 CLP locales requieren revisión explícita.',
    265,
    async () => {
      const { MarketplaceService } = await import(
        new URL('../../apps/api/dist/marketplaces/service.js', import.meta.url)
      );
      const { readMarketplaceConfig } = await import(
        new URL('../../apps/api/dist/marketplaces/providers.js', import.meta.url)
      );
      const externalRef = 'DEMO-MARKET-' + run;
      const storeId = 'DEMO-STORE-' + run;
      const sku = 'DEMO-SKU-' + run;
      const product = (
        await system.pool.query(
          'SELECT id FROM products WHERE price_clp=1000 AND available=true ORDER BY id LIMIT 1',
        )
      ).rows[0];
      assert.ok(product);
      await system.request(
        'POST',
        '/marketplaces/mappings',
        {
          channel: 'pedidosya',
          environment: 'sandbox',
          storeId,
          externalProductId: sku,
          kind: 'product',
          productId: product.id,
          asNote: false,
        },
        token,
      );
      let providerCalls = 0;
      const service = new MarketplaceService(system.pool, {
        workerEnabled: false,
        config: readMarketplaceConfig({}),
        transport: {
          fetchOrder: async () => {
            providerCalls++;
            throw new Error('No provider fetch permitted in synthetic demo.');
          },
          command: async () => {
            providerCalls++;
            throw new Error('No commercial command permitted in synthetic demo.');
          },
        },
      });
      const occurredAt = new Date().toISOString();
      const order = {
        channel: 'pedidosya',
        storeId,
        externalOrderId: externalRef,
        externalStatus: 'ACCEPTED',
        acceptanceStatus: 'accepted',
        occurredAt,
        currency: 'CLP',
        moneyScale: 1,
        items: [
          {
            externalProductId: sku,
            name: 'Agua ficticia de plataforma',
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
        notes: 'DEMO: fixture sintético, sin conexión a PedidosYa',
      };
      const intake = await service.ingest({
        channel: 'pedidosya',
        environment: 'sandbox',
        storeId,
        externalOrderId: externalRef,
        externalEventId: randomUUID(),
        occurredAt,
        kind: 'order',
        order,
      });
      await service.process(intake.event.id);
      const imported = (
        await system.pool.query('SELECT order_id FROM marketplace_orders WHERE store_id=$1', [
          storeId,
        ])
      ).rows[0];
      assert.ok(imported.order_id);
      await view('Atención');
      await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
      const platform = page
        .locator('.marketplace-panel .order-card')
        .filter({ hasText: externalRef });
      await expect(platform).toContainText('sandbox');
      await platform.scrollIntoViewIfNeeded();
      await pause(8);
      const internal = await system.request(
        'GET',
        '/orders/' + imported.order_id,
        undefined,
        token,
      );
      const review = page
        .locator('.review-panel .order-card')
        .filter({ hasText: internal.externalOrderId });
      await review.scrollIntoViewIfNeeded();
      await expect(review).toContainText('El importe externo difiere del catálogo local');
      await expect(review.getByRole('button', { name: /Confirmar pedido/ })).toBeDisabled();
      await pause(8);
      await review
        .getByRole('checkbox', {
          name: 'Revisé los productos y el importe original de la plataforma',
          exact: true,
        })
        .check();
      await review.getByRole('button', { name: /Confirmar pedido/ }).click();
      await expect(review).toHaveCount(0);
      assert.equal(providerCalls, 0);
    },
  );
  await chapter(
    '09',
    'Métricas con cobertura y exportación CSV',
    'Consultar simulaciones separadas de la operación. Sin medir se conserva como ausencia de evidencia, nunca como un resultado cero.',
    325,
    async () => {
      await logout();
      await login('admin');
      await view('Métricas');
      const metrics = page.locator('.metrics-panel');
      await expect(metrics.getByRole('table').first()).toBeVisible();
      await metrics.getByLabel('Alcance de los datos', { exact: true }).selectOption('simulated');
      await metrics.getByRole('button', { name: 'Consultar métricas', exact: true }).click();
      await expect(metrics).toContainText('Alcance aplicado: Sólo simulaciones');
      await pause(8);
      await metrics.getByLabel('Desde (hora local)', { exact: true }).fill('2099-01-01T00:00');
      await metrics
        .getByLabel('Hasta (exclusivo, hora local)', { exact: true })
        .fill('2099-01-02T00:00');
      await metrics.getByRole('button', { name: 'Consultar métricas', exact: true }).click();
      await expect(metrics).toContainText('Sin medir');
      await pause(7);
      const output = path.join(system.artifactsDir, 'demo-metrics.csv');
      await electronApp.evaluate(({ session }, destination) => {
        globalThis.__demoDownload = null;
        session.defaultSession.once('will-download', (_event, item) => {
          item.setSavePath(destination);
          item.once('done', (_event, state) => {
            globalThis.__demoDownload = state;
          });
        });
      }, output);
      await metrics.getByRole('button', { name: 'Exportar métricas CSV', exact: true }).click();
      await expect
        .poll(() => electronApp.evaluate(() => globalThis.__demoDownload), { timeout: 15000 })
        .toBe('completed');
      assert.ok((await readFile(output, 'utf8')).includes('Sin medir'));
      report.metricsExport = relative(output);
      await pause(6);
    },
  );
  await chapter(
    '10',
    'Pendientes reales para cerrar la entrega',
    'Faltan actas WhatsApp/Uber/PedidosYa, piloto del local y aceptación en otro Windows. Esta demo muestra el candidato con datos sintéticos.',
    350,
    async () => {
      await view('Catálogo');
      await page.getByRole('button', { name: 'Pausar asistente', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Reactivar asistente', exact: true }),
      ).toBeVisible();
      await pause(6);
      await page.getByRole('button', { name: 'Reactivar asistente', exact: true }).click();
      report.captionedDurationMs = Date.now() - recordingStart;
    },
  );
  report.captionedDurationMs = Date.now() - recordingStart;
  report.durationWithinFiveToSevenMinutes =
    !quick && report.captionedDurationMs >= 300000 && report.captionedDurationMs <= 420000;
  assert.equal(
    report.externalRequestBlocked,
    undefined,
    'La demo no debe intentar tráfico externo.',
  );
  if (!quick)
    assert.equal(
      report.durationWithinFiveToSevenMinutes,
      true,
      'La grabación debe durar entre cinco y siete minutos.',
    );
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.failure = safeError(error);
  process.exitCode = 1;
  console.error('La demostración no pudo completarse: ' + safeError(error));
  if (system && page && !page.isClosed()) {
    try {
      await shot('failure');
    } catch {
      /* Ignora fallo al capturar pantalla de error. */
    }
  }
  if (!system && error.artifactsDir) {
    report.cleanup = error.cleanup;
    await writeFile(
      path.join(error.artifactsDir, 'demo-report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  }
} finally {
  if (system) {
    report.cleanup = await system.close();
    if (
      !report.cleanup.databaseDropped ||
      report.cleanup.failures.length ||
      !report.cleanup.electronClosed ||
      !report.cleanup.apiStopped
    ) {
      report.status = 'failed';
      process.exitCode = 1;
    }
    if (recording) {
      try {
        const file = await recording.path();
        const metadata = await stat(file);
        assert.ok(metadata.size > 10000);
        report.video = {
          path: relative(file),
          bytes: metadata.size,
          sha256: createHash('sha256')
            .update(await readFile(file))
            .digest('hex'),
          audio: false,
          captions: true,
        };
      } catch {
        report.status = 'failed';
        report.videoFinalizationFailed = true;
        process.exitCode = 1;
      }
    }
    report.completedAt = new Date().toISOString();
    const output = path.join(system.artifactsDir, 'demo-report.json');
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        status: report.status,
        chapters: report.chapters.length,
        durationMs: report.captionedDurationMs ?? null,
        report: relative(output),
        video: report.video?.path ?? null,
        cleanup: report.cleanup,
      }),
    );
  }
}
