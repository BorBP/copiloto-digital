import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createSystemEnvironment } from './environment.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { expect } = require('playwright/test');
const report = {
  kind: 'isolated-desktop-security-regression',
  startedAt: new Date().toISOString(),
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim(),
  sourceWorkingTreeDirty: !!execFileSync('git', ['status', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim(),
  providersContacted: false,
  remoteLlmInvoked: false,
  cases: [],
  externalRequestsBlockedByHarness: 0,
  cleanup: null,
};
const secrets = [];
const observedTokens = new Set();
let system, page, electronApp;
const safeError = (error) =>
  secrets
    .reduce(
      (value, secret) => value.replaceAll(secret, '[oculto]'),
      String(error?.message ?? error),
    )
    .slice(0, 1800);
async function step(id, name, work) {
  const started = Date.now();
  try {
    await work();
    report.cases.push({ id, name, status: 'passed', elapsedMs: Date.now() - started });
    console.log('PASS ' + id + ': ' + name);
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
async function login(role) {
  const form = page.locator('.login-page');
  await expect(form).toBeVisible();
  await form.getByLabel('Usuario', { exact: true }).fill(system.users[role].username);
  await form.getByLabel('Contraseña', { exact: true }).fill(system.users[role].password);
  await form.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: /^Conectado$/ })).toBeVisible();
}
const view = async (name) =>
  page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
async function logout() {
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.locator('.login-page')).toBeVisible();
}
try {
  system = await createSystemEnvironment({ hidden: true });
  ({ page, electronApp } = system);
  page.setDefaultTimeout(15000);
  for (const user of Object.values(system.users)) secrets.push(user.password);
  await page.route('**/*', async (route) => {
    const target = new URL(route.request().url());
    if (['http:', 'https:'].includes(target.protocol) && target.origin !== system.apiUrl) {
      report.externalRequestsBlockedByHarness++;
      await route.abort('blockedbyclient');
    } else await route.continue();
  });
  page.on('request', (request) => {
    const auth = request.headers().authorization;
    if (auth?.startsWith('Bearer ')) {
      observedTokens.add(auth.slice(7));
      secrets.push(auth.slice(7));
    }
  });
  const session = await system.request('POST', '/auth/login', {
    username: system.users.admin.username,
    password: system.users.admin.password,
  });
  const token = session.token;
  secrets.push(token);
  const run = randomUUID().slice(0, 8);
  const payload =
    '<img src=x onerror="window.__securityXss=1"><svg onload="window.__securityXss=1">';
  const product = await system.request(
    'POST',
    '/products',
    { sku: 'SECURITY-' + run, name: payload, priceClp: 1234 },
    token,
  );
  const conversation = await system.request(
    'POST',
    '/conversations',
    { channel: 'manual', externalCustomerId: payload + ' ' + run },
    token,
  );
  await system.request(
    'POST',
    `/conversations/${conversation.id}/messages`,
    { externalMessageId: randomUUID(), direction: 'inbound', body: payload },
    token,
  );
  await system.request(
    'POST',
    '/orders',
    {
      channel: 'manual',
      conversationId: conversation.id,
      externalOrderId: 'SECURITY-' + run,
      idempotencyKey: randomUUID(),
      deliveryMode: 'retiro',
      notes: payload,
      items: [{ productId: product.id, quantity: 1, notes: payload }],
    },
    token,
  );

  await step(
    'DSEC01',
    'Stored markup in products, messages and order notes remains inert text in Electron',
    async () => {
      await login('admin');
      const order = page.locator('.order-card').filter({ hasText: 'SECURITY-' + run });
      await expect(order).toContainText(payload);
      const customer = page.locator('article.conversation').filter({ hasText: run });
      await customer.getByRole('button', { name: 'Ver mensajes', exact: true }).click();
      await expect(page.locator('.message-panel .message.inbound')).toContainText(payload);
      await view('Catálogo');
      await expect(page.getByRole('row').filter({ hasText: 'SECURITY-' + run })).toContainText(
        payload,
      );
      assert.equal(await page.evaluate(() => globalThis.__securityXss), undefined);
      assert.equal(await page.locator('img[src="x"],svg[onload]').count(), 0);
      assert.equal(report.externalRequestsBlockedByHarness, 0);
    },
  );
  await step(
    'DSEC02',
    'Renderer sandbox and CSP block Node integration and dynamic script execution',
    async () => {
      const preferences = await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(),
      );
      assert.equal(preferences.contextIsolation, true);
      assert.equal(preferences.sandbox, true);
      assert.equal(preferences.nodeIntegration, false);
      assert.equal(preferences.webSecurity, true);
      assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
      assert.deepEqual(await page.evaluate(() => Object.keys(window.copiloto)), ['setCloseState']);
      await page.evaluate(() => {
        const script = document.createElement('script');
        script.id = 'inline-security-probe';
        script.textContent = 'window.__inlineSecurityProbe=1';
        document.head.append(script);
      });
      await pause(100);
      assert.equal(await page.evaluate(() => window.__inlineSecurityProbe), undefined);
      await page.locator('#inline-security-probe').evaluate((node) => node.remove());
      // DevTools page.evaluate can bypass unsafe-eval checks. Load an owned,
      // same-origin probe as a normal renderer script to test the real CSP boundary.
      await writeFile(
        path.join(system.artifactsDir, 'app/dist/security-csp-probe.js'),
        'try{eval("window.__evalSecurityProbe=1");window.__securityEvalAllowed=true;}catch{window.__securityEvalAllowed=false;}window.__securityEvalProbeFinished=true;\n',
        { flag: 'wx' },
      );
      await page.evaluate(() => {
        const script = document.createElement('script');
        script.src = new URL('./security-csp-probe.js', window.location.href).href;
        document.head.append(script);
      });
      await expect.poll(() => page.evaluate(() => window.__securityEvalProbeFinished)).toBe(true);
      assert.equal(await page.evaluate(() => window.__securityEvalAllowed), false);
      assert.equal(await page.evaluate(() => window.__evalSecurityProbe), undefined);
    },
  );
  await step(
    'DSEC03',
    'Session tokens and passwords do not persist in local or session storage',
    async () => {
      const storage = await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
      );
      for (const secret of [...secrets, ...observedTokens])
        assert.equal(storage.includes(secret), false);
      report.sessionSecretsPersisted = false;
      await logout();
      await login('cocina');
      await expect(
        page.getByRole('navigation').getByRole('button', { name: 'Atención', exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole('navigation').getByRole('button', { name: 'Métricas', exact: true }),
      ).toHaveCount(0);
      await expect(page.locator('.message-panel')).toHaveCount(0);
    },
  );
  await step(
    'DSEC04',
    'An injected recovery record fails closed and cannot dispatch to an external endpoint',
    async () => {
      await logout();
      const key =
        'copiloto.pending.v1:' + encodeURIComponent(system.apiUrl) + ':' + system.users.admin.id;
      const record = JSON.stringify({
        version: 1,
        write: {
          path: '//security-probe.invalid/collect',
          method: 'POST',
          body: { notes: 'Synthetic injected recovery record' },
        },
      });
      await page.evaluate(({ key, record }) => localStorage.setItem(key, record), { key, record });
      await login('admin');
      await expect(page.getByRole('alert')).toContainText(
        'No se pudo leer la operación local pendiente',
      );
      await expect(
        page.getByRole('button', { name: '+ Nuevo pedido', exact: true }),
      ).toBeDisabled();
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), record);
      report.tamperedRecoveryRejected = true;
    },
  );
  // Electron cancels this navigation before commit. Keep it last because the
  // DevTools automation navigation signal may remain pending after cancellation.
  await step(
    'DSEC05',
    'Untrusted navigation and popup requests cannot replace the trusted renderer',
    async () => {
      const original = page.url();
      assert.equal(
        await page.evaluate(() => window.open('https://security-probe.invalid/blocked') === null),
        true,
      );
      await page.evaluate(() => {
        window.location.href = 'https://security-probe.invalid/blocked';
      });
      await pause(200);
      assert.equal(page.url(), original);
      assert.equal(electronApp.context().pages().length, 1);
      assert.equal(
        await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
        1,
      );
    },
  );
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.failure = safeError(error);
  process.exitCode = 1;
  console.error('Desktop security regression failed: ' + safeError(error));
  if (system && page && !page.isClosed()) {
    try {
      await page.screenshot({
        path: path.join(system.artifactsDir, 'security-failure.png'),
        fullPage: false,
        timeout: 1000,
      });
    } catch {
      /* Ignora fallo al capturar pantalla de error. */
    }
  }
  if (!system && error.artifactsDir) {
    report.cleanup = error.cleanup;
    await writeFile(
      path.join(error.artifactsDir, 'security-desktop-report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  }
} finally {
  if (system) {
    report.cleanup = await system.close();
    if (
      report.cleanup.failures.length ||
      !report.cleanup.databaseDropped ||
      !report.cleanup.electronClosed ||
      !report.cleanup.apiStopped
    ) {
      report.status = 'failed';
      process.exitCode = 1;
    }
    report.completedAt = new Date().toISOString();
    const output = path.join(system.artifactsDir, 'security-desktop-report.json');
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        status: report.status,
        passed: report.cases.filter((c) => c.status === 'passed').length,
        report: path.relative(root, output),
        cleanup: report.cleanup,
      }),
    );
  }
}
