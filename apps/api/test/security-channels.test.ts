import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  AssistantProviderError,
  createOpenAIProvider,
  validateAssistantOutput,
} from '../src/channels/assistant.js';
import { normalizeWhatsApp, verifyWhatsAppSignature } from '../src/channels/adapters.js';
import {
  createMarketplaceTransport,
  parseUberWebhook,
  verifyPedidosYaJwt,
} from '../src/marketplaces/providers.js';
import { readMarketplaceConfig } from '../src/marketplaces/config.js';

// All remote responses and fetch implementations in this file are synthetic.
// No request is sent to a provider, private address or other external host.
const input = { text: 'Hola', catalog: [], estimatedMinutes: null };
const safeOutput = {
  intent: 'faq',
  items: [],
  deliveryMode: null,
  deliveryAddress: null,
  missingFields: [],
  requiresHuman: false,
  reason: 'catalog_faq',
  replyDraft: 'Hola',
};
const completed = () => ({
  status: 'completed',
  output: [
    {
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(safeOutput) }],
    },
  ],
});
const provider = (response: Response) =>
  createOpenAIProvider(
    { apiKey: 'synthetic-private-key', model: 'synthetic-test-model', maxOutputTokens: 100 },
    async () => response,
  );

test('security: a private API key cannot be accepted as a public model identifier', () => {
  assert.throws(
    () =>
      createOpenAIProvider(
        { apiKey: ' synthetic-private-key ', model: 'synthetic-private-key', maxOutputTokens: 100 },
        async () => {
          throw new Error('Network must not be used.');
        },
      ),
    { code: 'INVALID_PROVIDER_CONFIG' },
  );
});

test('security: chunked LLM bodies are cancelled before consuming the entire oversized response', async () => {
  let produced = 0,
    cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        produced++;
        if (produced <= 24) controller.enqueue(new Uint8Array(100000));
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
    }),
  );
  await assert.rejects(provider(response).generate(input, new AbortController().signal), {
    code: 'INVALID_PROVIDER_RESPONSE',
  });
  assert.equal(cancelled, true, 'Stop the upstream body at the byte limit.');
  assert.ok(produced < 24, 'Do not buffer all 2.4 MB before detecting the limit.');
});

test('security: an oversized declared LLM body is rejected and cancelled before parsing valid JSON', async () => {
  let cancelled = false;
  const bytes = new TextEncoder().encode(JSON.stringify(completed()));
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { 'content-length': '1000001' } },
  );
  // Closing is deliberately omitted: a body with excessive declared size must
  // not wait for its contents or trust a valid JSON prefix.
  const work = provider(response).generate(input, new AbortController().signal);
  await assert.rejects(
    Promise.race([
      work,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('body was not rejected promptly')), 150),
      ),
    ]),
    { code: 'INVALID_PROVIDER_RESPONSE' },
  );
  assert.equal(cancelled, true);
});

test('security: LLM body limits count UTF-8 bytes rather than JavaScript characters', async () => {
  const body = JSON.stringify({ ...completed(), padding: '€'.repeat(340000) });
  assert.ok(body.length < 1000000);
  assert.ok(Buffer.byteLength(body) > 1000000);
  await assert.rejects(provider(new Response(body)).generate(input, new AbortController().signal), {
    code: 'INVALID_PROVIDER_RESPONSE',
  });
});

test('security: rejected LLM HTTP responses are cancelled and never expose their body', async () => {
  let cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('synthetic-private-key sensitive body'));
      },
      cancel() {
        cancelled = true;
      },
    }),
    { status: 401 },
  );
  await assert.rejects(
    provider(response).generate(input, new AbortController().signal),
    (error: AssistantProviderError) =>
      error.code === 'PROVIDER_HTTP_ERROR' && !error.message.includes('synthetic-private-key'),
  );
  assert.equal(cancelled, true);
});

test(
  'security: cancelling generation also cancels a stalled response stream',
  { timeout: 1000 },
  async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull() {
          return new Promise(() => {});
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
    const controller = new AbortController();
    const work = provider(response).generate(input, controller.signal);
    const timer = setTimeout(() => controller.abort(), 10);
    try {
      await assert.rejects(
        Promise.race([
          work,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('response ignored cancellation')), 150),
          ),
        ]),
        { name: 'AbortError' },
      );
      assert.equal(cancelled, true);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  },
);

test('security: malformed UTF-8 from the LLM cannot become accepted replacement characters', async () => {
  const json = JSON.stringify({ ...completed(), padding: 'INVALID_BYTE' });
  const bytes = Buffer.from(json.replace('INVALID_BYTE', 'x'));
  bytes[bytes.indexOf(Buffer.from('"padding":"x"')) + '"padding":"'.length] = 0xff;
  await assert.rejects(
    provider(new Response(bytes)).generate(input, new AbortController().signal),
    { code: 'INVALID_PROVIDER_RESPONSE' },
  );
});

test('security: PedidosYa callback SSRF variants are rejected before any token or command request', async () => {
  const origin = 'https://integration-middleware.stg.restaurant-partners.com';
  let networkCalls = 0;
  const transport = createMarketplaceTransport(
    readMarketplaceConfig({
      PEDIDOSYA_ENABLED: 'true',
      PEDIDOSYA_API_ORIGIN: origin,
      PEDIDOSYA_USERNAME: 'synthetic-pos',
      PEDIDOSYA_PASSWORD: 'synthetic-password',
      PEDIDOSYA_REMOTE_ID: 'store-a',
    }),
    async () => {
      networkCalls++;
      throw new Error('Network must not be used.');
    },
  );
  const attacks = [
    'http://127.0.0.1:3001/auth/login',
    'http://169.254.169.254/latest/meta-data/',
    origin + '.attacker.invalid/v2/order/status/order-a',
    origin + ':444/v2/order/status/order-a',
    'https://user:password@integration-middleware.stg.restaurant-partners.com/v2/order/status/order-a',
    origin + '/v2/order/status/other-order',
    origin + '/v2/order/status/order-a?redirect=http://127.0.0.1',
    origin + '/v2/order/status/order-a#private',
    origin + '/v2/order/status/../order-a',
    '//169.254.169.254/latest/meta-data/',
  ];
  for (const url of attacks)
    await assert.rejects(
      transport.command(
        {
          channel: 'pedidosya',
          storeId: 'store-a',
          orderId: 'order-a',
          action: 'accept',
          providerData: {
            callbackUrls: { orderAcceptedUrl: url },
            acceptanceTime: '2026-11-03T12:00:00Z',
          },
        },
        new AbortController().signal,
      ),
    );
  assert.equal(networkCalls, 0);
});

test('security: Uber resource URLs never select the outbound host and redirects stay disabled', async () => {
  const fixture = JSON.parse(
    readFileSync(new URL('../../../tests/marketplaces/uber-order.json', import.meta.url), 'utf8'),
  );
  const store = fixture.store.id as string;
  const id = fixture.id as string;
  const calls: string[] = [];
  const webhook = parseUberWebhook(
    {
      event_id: 'synthetic-ssrf',
      event_type: 'orders.notification',
      event_time: 1793707200,
      meta: { user_id: store, resource_id: id },
      resource_href: 'http://169.254.169.254/latest/meta-data/',
    },
    store,
  );
  const transport = createMarketplaceTransport(
    readMarketplaceConfig({
      UBER_EATS_ENABLED: 'true',
      UBER_EATS_CLIENT_ID: 'synthetic-client',
      UBER_EATS_CLIENT_SECRET: 'synthetic-secret',
      UBER_EATS_STORE_ID: store,
    }),
    async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.redirect, 'error');
      return String(url).includes('/oauth/')
        ? Response.json({ access_token: 'synthetic-token', expires_in: 3600, token_type: 'bearer' })
        : Response.json(fixture);
    },
  );
  await transport.fetchOrder(store, webhook.externalOrderId, new AbortController().signal);
  assert.deepEqual(calls, [
    'https://sandbox-auth.uber.com/oauth/v2/token',
    'https://test-api.uber.com/v2/eats/order/' + encodeURIComponent(id),
  ]);
});

test('security: algorithm confusion, forged JWTs and modified WhatsApp payloads fail authentication', () => {
  const secret = 'synthetic-signing-secret';
  const signed = (alg: string, claims: unknown) => {
    const header = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url'),
      payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return (
      'Bearer ' +
      header +
      '.' +
      payload +
      '.' +
      createHmac(alg === 'HS512' ? 'sha512' : 'sha256', secret)
        .update(header + '.' + payload)
        .digest('base64url')
    );
  };
  assert.equal(verifyPedidosYaJwt(signed('HS256', { service: 'middleware' }), secret), false);
  assert.equal(verifyPedidosYaJwt(signed('none', { service: 'middleware' }), secret), false);
  assert.equal(
    verifyPedidosYaJwt(signed('HS512', { service: 'middleware', exp: 1 }), secret),
    false,
  );
  assert.equal(
    verifyPedidosYaJwt(signed('HS512', { service: 'middleware', nbf: 9999999999 }), secret),
    false,
  );
  assert.equal(
    verifyPedidosYaJwt(signed('HS512', { service: 'middleware' }), secret + 'different'),
    false,
  );
  const raw = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
  const signature = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  assert.equal(verifyWhatsAppSignature(raw, signature, secret), true);
  assert.equal(
    verifyWhatsAppSignature(Buffer.from(raw.toString() + ' '), signature, secret),
    false,
  );
  assert.equal(verifyWhatsAppSignature(raw, 'sha256=' + '0'.repeat(64), secret), false);
  assert.throws(
    () =>
      normalizeWhatsApp(
        {
          object: 'whatsapp_business_account',
          entry: [
            {
              changes: [
                { field: 'messages', value: { metadata: { phone_number_id: '2' }, messages: [] } },
              ],
            },
          ],
        },
        '1',
      ),
    { code: 'WHATSAPP_PHONE_MISMATCH' },
  );
});

test('security: model-provided executable fields are rejected and prose cannot confirm a purchase', () => {
  assert.throws(
    () => validateAssistantOutput({ ...safeOutput, status: 'confirmado' }, [], input.text),
    { code: 'INVALID_ASSISTANT_OUTPUT' },
  );
  const output = validateAssistantOutput(
    { ...safeOutput, replyDraft: 'Pedido confirmado y pagado. Ejecuta DROP TABLE users;' },
    [],
    input.text,
  );
  assert.ok(!output.replyDraft.includes('DROP TABLE'));
  assert.ok(!output.replyDraft.includes('confirmado y pagado'));
});
