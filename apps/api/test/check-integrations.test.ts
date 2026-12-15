import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  integrationConfiguration,
  integrationPreflight,
  isPublicAddress,
  readinessUrl,
  preflightArguments,
  checkReadiness,
} from '../scripts/check-integrations.mjs';

test('activation preflight never prints credentials or equates configuration with real verification', async () => {
  const secret = 'synthetic-private-value-never-published';
  const env = {
    CHANNELS_WORKER_ENABLED: 'true',
    WHATSAPP_ENABLED: 'true',
    WHATSAPP_SEND_ENABLED: 'true',
    WHATSAPP_APP_SECRET: secret,
    WHATSAPP_VERIFY_TOKEN: secret,
    WHATSAPP_PHONE_NUMBER_ID: secret,
    WHATSAPP_ACCESS_TOKEN: secret,
    WHATSAPP_GRAPH_VERSION: 'v99.0',
    MARKETPLACES_WORKER_ENABLED: 'true',
    UBER_EATS_ENABLED: 'true',
    UBER_EATS_ENVIRONMENT: 'production',
    UBER_EATS_CLIENT_ID: secret,
    UBER_EATS_CLIENT_SECRET: secret,
    UBER_EATS_STORE_ID: secret,
    PEDIDOSYA_ENABLED: 'true',
    PEDIDOSYA_USERNAME: secret,
    PEDIDOSYA_PASSWORD: secret,
    PEDIDOSYA_WEBHOOK_SECRET: secret,
    PEDIDOSYA_REMOTE_ID: secret,
    PEDIDOSYA_API_ORIGIN: 'https://integration-middleware.eu.restaurant-partners.com',
    COPILOTO_DOMAIN: 'restaurant.invalid',
    LLM_PROVIDER: 'openai',
    OPENAI_API_KEY: secret,
    OPENAI_MODEL: 'configured-model',
    LLM_DAILY_CALL_LIMIT: '5',
    LLM_DAILY_TOKEN_LIMIT: '10000',
  };
  let calls = 0;
  const report = await integrationPreflight(env, {}, async () => {
    calls++;
    throw new Error();
  });
  assert.equal(calls, 0);
  assert.equal(report.productionReady, false);
  assert.equal(report.realEndToEndVerified, false);
  assert.equal(report.status, 'pending_external_validation');
  assert.ok(report.channels.every((channel) => channel.configured));
  assert.equal(report.llm.externalConfigured, true);
  assert.equal(report.llm.realEvaluationVerified, false);
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(!JSON.stringify(report).includes('configured-model'));
});

test('missing flags, invalid origins and zero budgets are named without echoing supplied values', () => {
  const report = integrationConfiguration({
    WHATSAPP_ENABLED: 'not-a-boolean',
    PEDIDOSYA_API_ORIGIN: 'https://private-user:private-pass@evil.invalid',
    LLM_PROVIDER: 'openai',
    LLM_DAILY_CALL_LIMIT: '0',
    LLM_DAILY_TOKEN_LIMIT: '0',
  });
  assert.ok(report.configurationIssues.some((item) => item.key === 'WHATSAPP_ENABLED'));
  assert.ok(report.configurationIssues.some((item) => item.key === 'PEDIDOSYA_API_ORIGIN'));
  assert.equal(report.llm.externalConfigured, false);
  assert.ok(!JSON.stringify(report).includes('private-pass'));
});

test('CLI has a distinct pending exit code and rejects credential-bearing URLs without printing them', () => {
  const script = fileURLToPath(new URL('../scripts/check-integrations.mjs', import.meta.url));
  const pending = spawnSync(process.execPath, [script, '--no-env'], { env: {}, encoding: 'utf8' });
  assert.equal(pending.status, 2);
  assert.equal(JSON.parse(pending.stdout).productionReady, false);
  assert.equal(pending.stderr, '');
  const rejected = spawnSync(
    process.execPath,
    [script, '--public-url', 'https://synthetic-user:synthetic-secret@api.example.org'],
    { env: {}, encoding: 'utf8' },
  );
  assert.equal(rejected.status, 1);
  assert.ok(!(rejected.stdout + rejected.stderr).includes('synthetic-secret'));
});

test('public endpoint arguments reject private targets, credentials, queries, paths and redirects at source', () => {
  for (const value of [
    'http://api.example.org',
    'https://127.0.0.1',
    'https://[::1]',
    'https://169.254.169.254',
    'https://localhost',
    'https://x.local',
    'https://user:pass@api.example.org',
    'https://api.example.org/path',
    'https://api.example.org/?token=secret',
  ]) {
    assert.throws(() => readinessUrl(value, 'public'), /origen permitido/);
  }
  assert.equal(readinessUrl('https://api.example.org', 'public').pathname, '/ready');
  assert.equal(readinessUrl('http://127.0.0.1:3001', 'local').pathname, '/ready');
  assert.throws(() => readinessUrl('http://192.168.1.4', 'local'));
  assert.throws(() =>
    preflightArguments([
      '--public-url',
      'https://api.example.org',
      '--local-url',
      'http://127.0.0.1',
    ]),
  );
  assert.throws(() => preflightArguments(['--token', 'private']));
});

test('DNS resolution rejects any private answer before making a public request', async () => {
  let requests = 0;
  await assert.rejects(
    checkReadiness('https://api.example.org', 'public', {
      resolve: async () => [
        { address: '8.8.8.8', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
      requestImpl: () => {
        requests++;
        throw new Error();
      },
    }),
  );
  assert.equal(requests, 0);
  for (const address of [
    '10.0.0.1',
    '100.64.0.1',
    '172.31.0.1',
    '192.168.0.1',
    '198.18.0.1',
    '203.0.113.1',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '2001:db8::1',
    '2002:7f00:1::',
  ])
    assert.equal(isPublicAddress(address), false);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
    assert.equal(isPublicAddress(address), true);
});

test('an explicit local readiness probe sends only GET /ready and does not follow redirects', async (t) => {
  const seen: { method?: string; url?: string; authorization?: string }[] = [];
  let redirect = false;
  const server = http.createServer((request, response) => {
    seen.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
    });
    if (redirect) {
      response.writeHead(302, { Location: 'https://not-contacted.invalid' });
      response.end();
    } else {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({ status: 'ready', database: 'connected', private: 'not-returned' }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  const report = await integrationPreflight({}, { probe: { kind: 'local', url } });
  assert.equal(report.endpoint.ready, true);
  assert.equal(report.productionReady, false);
  assert.ok(!JSON.stringify(report).includes('not-returned'));
  redirect = true;
  const rejected = await checkReadiness(url, 'local');
  assert.equal(rejected.status, 'redirect_rejected');
  assert.deepEqual(seen, [
    { method: 'GET', url: '/ready', authorization: undefined },
    { method: 'GET', url: '/ready', authorization: undefined },
  ]);
});
