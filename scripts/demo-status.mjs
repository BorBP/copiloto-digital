import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  root,
  Pool,
  DemoError,
  loadDemoConfiguration,
  assertDemoMarker,
  safeReport,
  reportFailure,
} from './demo-lib.mjs';
import { execFileSync } from 'node:child_process';

async function check() {
  const config = await loadDemoConfiguration();
  const checkOnly = process.argv.includes('--check-only');
  const reportFile = checkOnly ? 'demo-readiness-check-only.json' : 'demo-readiness.json';
  if (process.argv.slice(2).some((arg) => arg !== '--check-only'))
    throw new DemoError('Uso: node scripts/demo-status.mjs [--check-only]');
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  try {
    await assertDemoMarker(pool);
  } finally {
    await pool.end();
  }
  const checkedDateLocal = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
  }).format(new Date());
  const report = {
    kind: 'simulator-demo-readiness',
    checkedAt: new Date().toISOString(),
    checkedDateLocal,
    timezone: 'America/Santiago',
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
    apiUrl: config.COPILOTO_API_URL,
    dedicatedDatabase: 'copiloto_simulador_demo',
    checkOnly,
    realProvidersContacted: false,
    secretsPersistedInReport: false,
    cases: [],
    status: 'failed',
  };
  let token;
  const request = async (method, route, body) => {
    const response = await fetch(config.COPILOTO_API_URL + route, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok)
      throw new DemoError(
        `La comprobación de demostración recibió HTTP ${response.status}. Revisa la API de pruebas.`,
      );
    return response.status === 204 ? null : response.json();
  };
  const step = async (name, work) => {
    await work();
    report.cases.push({ name, status: 'passed' });
  };
  try {
    await step('API y PostgreSQL listos', async () =>
      assert.equal((await request('GET', '/ready')).database, 'connected'),
    );
    const session = await request('POST', '/auth/login', {
      username: config.DEMO_ATTENTION_USERNAME,
      password: config.DEMO_ATTENTION_PASSWORD,
    });
    token = session.token;
    await step('Cuenta de atención y reglas sin proveedor real', async () => {
      assert.equal(session.user.role, 'atencion');
      const state = await request('GET', '/channels/status');
      assert.equal(state.llm.provider, 'rules');
      assert.equal(state.workerEnabled, false);
      assert.equal(state.llm.externalConfigured, false);
      assert.ok(
        state.channels.every(
          (channel) => !channel.receptionConfigured && !channel.sendingConfigured,
        ),
      );
    });
    await step('Catálogo sintético listo', async () => {
      const products = await request('GET', '/products?limit=100&offset=0');
      assert.ok(
        products.some(
          (p) => p.name.replace(/\s*\(demo\)/gi, '') === 'Completo italiano' && p.available,
        ),
      );
    });
    if (!checkOnly) {
      const unique = randomUUID();
      const payload = {
        channel: 'whatsapp',
        mode: 'simulated',
        externalEventId: 'demo-readiness-' + unique,
        externalCustomerId: 'demo-readiness-' + unique,
        occurredAt: new Date().toISOString(),
        text: 'Quiero 2 Completo italiano para retiro',
      };
      let accepted, processed, output;
      await step('Entrada simulada persistida y reintento idempotente', async () => {
        accepted = await request('POST', '/channels/simulate', payload);
        const replay = await request('POST', '/channels/simulate', payload);
        assert.equal(replay.replayed, true);
        assert.equal(replay.event.id, accepted.event.id);
      });
      await step('Pedido borrador y respuesta preparados', async () => {
        processed = await request('POST', '/channels/events/' + accepted.event.id + '/process', {});
        assert.equal(processed.status, 'completed');
        assert.ok(processed.orderId);
        const order = await request('GET', '/orders/' + processed.orderId);
        assert.equal(order.status, 'borrador');
        assert.equal(order.confirmedBy, null);
        assert.equal(order.totalClp, 5600);
        output = (
          await request(
            'GET',
            '/conversations/' + processed.conversationId + '/outbound?limit=100&offset=0',
          )
        ).filter((item) => item.eventId === processed.id);
        assert.equal(output.length, 1);
        assert.equal(output[0].status, 'pending');
        assert.equal(output[0].mode, 'simulated');
      });
      await step('Respuesta simulada y despacho repetido sin duplicación', async () => {
        const route = '/channels/outbound/' + output[0].id + '/dispatch';
        assert.equal((await request('POST', route, {})).status, 'simulated');
        assert.equal((await request('POST', route, {})).status, 'simulated');
        const messages = await request(
          'GET',
          '/conversations/' + processed.conversationId + '/messages?limit=100&offset=0',
        );
        assert.equal(messages.filter((item) => item.direction === 'inbound').length, 1);
        assert.equal(messages.filter((item) => item.direction === 'outbound').length, 1);
        assert.equal(
          messages.find((item) => item.direction === 'outbound').externalMessageId,
          'outbound:' + output[0].id,
        );
      });
      report.references = {
        eventId: processed.id,
        conversationId: processed.conversationId,
        orderId: processed.orderId,
        outboundId: output[0].id,
      };
    }
    report.status = 'passed';
  } catch (error) {
    report.cases.push({ name: 'Comprobación no completada', status: 'failed' });
    throw error;
  } finally {
    if (token) {
      try {
        await request('POST', '/auth/logout');
      } catch {
        /* Ignora fallos al cerrar sesión durante limpieza. */
      }
    }
    await safeReport(reportFile, report);
  }
  console.log(
    JSON.stringify({
      status: report.status,
      cases: report.cases.length,
      checkOnly,
      report: 'tmp/' + reportFile,
      secretsPrinted: false,
      realProvidersContacted: false,
    }),
  );
}
await check().catch(reportFailure);
