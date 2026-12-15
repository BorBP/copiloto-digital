import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { assistantOutputSchema, normalizedInboundSchema } from '@copiloto/contracts';
import {
  ChannelAdapterError,
  createTransport,
  normalizeSimulation,
  normalizeWhatsApp,
  verifyWhatsAppSignature,
  type ChannelDelivery,
  type TransportConfig,
} from '../src/channels/adapters.js';

const productId = 'FCA9BB37-4BB4-4D7A-9C16-FFB34C49C302';
const event = {
  channel: 'pedidosya',
  mode: 'simulated',
  externalEventId: 'event-1',
  externalCustomerId: 'customer-1',
  occurredAt: '2026-10-30T12:00:00-03:00',
  text: 'Pedido ficticio',
  order: {
    externalOrderId: 'order-1',
    externalStatus: 'accepted',
    deliveryMode: 'retiro',
    items: [{ productId, quantity: 2 }],
  },
};
const phoneId = '123456789012345';
const envelope = (value: unknown) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'account', changes: [{ field: 'messages', value }] }],
});
const value = {
  metadata: { phone_number_id: phoneId },
  messages: [
    {
      from: 'recipient-1',
      id: 'wamid.1',
      timestamp: '1700000000',
      type: 'text',
      text: { body: 'Hola' },
    },
  ],
};
const delivery: ChannelDelivery = {
  id: 'delivery-1',
  channel: 'whatsapp',
  mode: 'live',
  recipient: 'recipient-1',
  body: 'Respuesta ficticia',
  operationKey: 'operation-1',
};
const configured: TransportConfig = {
  whatsappSendEnabled: true,
  whatsappAccessToken: 'test-token-not-real',
  whatsappPhoneNumberId: phoneId,
  whatsappGraphVersion: 'v25.0',
};
const signal = () => new AbortController().signal;
const code = (expected: string) => (error: unknown) =>
  error instanceof ChannelAdapterError && error.code === expected;

test('simulation normalizes timestamps, canonicalizes product IDs and preserves structured marketplace orders', () => {
  const normalized = normalizeSimulation(event);
  assert.equal(normalized.occurredAt, '2026-10-30T15:00:00.000Z');
  assert.equal(normalized.order?.items[0]?.productId, productId.toLowerCase());
  assert.equal(normalized.order?.items[0]?.notes, '');
  assert.equal(normalized.order?.externalStatus, 'accepted');
  assert.equal(normalizeSimulation({ ...event, mode: 'manual' }).mode, 'manual');
  assert.throws(
    () => normalizeSimulation({ ...event, mode: 'live' }),
    code('SIMULATION_LIVE_NOT_ALLOWED'),
  );
});

test('normalized inputs and assistant output reject fabricated prices and workflow state', () => {
  assert.equal(normalizedInboundSchema.safeParse({ ...event, totalClp: 1 }).success, false);
  assert.equal(
    normalizedInboundSchema.safeParse({
      ...event,
      order: { ...event.order, items: [{ productId, quantity: 1, unitPriceClp: 1 }] },
    }).success,
    false,
  );
  assert.throws(
    () => normalizeSimulation({ ...event, text: 'x'.repeat(10001) }),
    code('INVALID_CHANNEL_PAYLOAD'),
  );
  const output = {
    intent: 'faq',
    items: [],
    deliveryMode: null,
    deliveryAddress: null,
    missingFields: [],
    requiresHuman: false,
    reason: '',
    replyDraft: 'Consulta resuelta.',
  };
  assert.equal(assistantOutputSchema.safeParse(output).success, true);
  assert.equal(assistantOutputSchema.safeParse({ ...output, status: 'confirmado' }).success, false);
  assert.equal(
    assistantOutputSchema.safeParse({ ...output, replyDraft: 'x'.repeat(4001) }).success,
    false,
  );
});

test('WhatsApp parser validates the configured phone and normalizes text messages', () => {
  const parsed = normalizeWhatsApp(envelope(value), phoneId);
  assert.deepEqual(parsed.events[0], {
    channel: 'whatsapp',
    mode: 'live',
    externalEventId: 'wamid.1',
    externalCustomerId: 'recipient-1',
    occurredAt: '2023-11-14T22:13:20.000Z',
    text: 'Hola',
  });
  assert.deepEqual(parsed.statuses, []);
  assert.throws(() => normalizeWhatsApp(envelope(value), '999'), code('WHATSAPP_PHONE_MISMATCH'));
  assert.throws(() => normalizeWhatsApp(envelope(value), ''), code('CHANNEL_NOT_CONFIGURED'));
  assert.throws(() => normalizeWhatsApp({}, phoneId), code('INVALID_CHANNEL_PAYLOAD'));
  assert.throws(
    () =>
      normalizeWhatsApp(
        envelope({ ...value, messages: [{ ...value.messages[0], timestamp: 'not-time' }] }),
        phoneId,
      ),
    code('INVALID_CHANNEL_PAYLOAD'),
  );
});

test('WhatsApp non-text messages are explicit handover markers and statuses do not become inbound messages', () => {
  const parsed = normalizeWhatsApp(
    envelope({
      ...value,
      messages: [
        { from: 'recipient-2', id: 'wamid.image', timestamp: '1700000000', type: 'image' },
      ],
      statuses: ['sent', 'delivered', 'read', 'failed', 'unrecognized'].map((status) => ({
        id: 'wamid.outbound',
        status,
      })),
    }),
    phoneId,
  );
  assert.equal(parsed.events.length, 1);
  assert.match(parsed.events[0]!.text, /Contenido no textual: image.*atención humana/);
  assert.deepEqual(
    parsed.statuses.map((status) => status.status),
    ['sent', 'delivered', 'read', 'failed'],
  );
  const statusesOnly = normalizeWhatsApp(
    envelope({ metadata: value.metadata, statuses: [{ id: 'wamid.status', status: 'read' }] }),
    phoneId,
  );
  assert.deepEqual(statusesOnly.events, []);
  assert.equal(statusesOnly.statuses[0]?.providerMessageId, 'wamid.status');
});

test('WhatsApp signature checks the original bytes and rejects altered, empty and malformed signatures', () => {
  const secret = 'synthetic-app-secret';
  const raw = Buffer.from('{ "test": true }', 'utf8');
  const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  assert.equal(verifyWhatsAppSignature(raw, signature, secret), true);
  assert.equal(verifyWhatsAppSignature(Buffer.from('{"test":true}'), signature, secret), false);
  assert.equal(verifyWhatsAppSignature(raw, signature, 'other-secret'), false);
  for (const invalid of [undefined, '', 'sha256=abc', 'sha1=123', `sha256=${'z'.repeat(64)}`]) {
    assert.equal(verifyWhatsAppSignature(raw, invalid, secret), false);
  }
  assert.equal(verifyWhatsAppSignature(raw, signature, ''), false);
});

test('simulation never calls HTTP and manual mode never claims delivery', async () => {
  let calls = 0;
  const transport = createTransport({ whatsappSendEnabled: false }, async () => {
    calls++;
    throw new Error('must not run');
  });
  assert.deepEqual(await transport.send({ ...delivery, mode: 'simulated' }, signal()), {
    state: 'simulated',
    providerMessageId: null,
  });
  await assert.rejects(
    transport.send({ ...delivery, mode: 'manual' }, signal()),
    code('CHANNEL_MANUAL_ONLY'),
  );
  assert.equal(calls, 0);
});

test('real sending requires all explicit WhatsApp configuration and never enables other marketplaces', async () => {
  let calls = 0;
  const http: typeof fetch = async () => {
    calls++;
    return Response.json({ messages: [{ id: 'not-sent' }] });
  };
  for (const config of [
    { ...configured, whatsappSendEnabled: false },
    { ...configured, whatsappAccessToken: undefined },
    { ...configured, whatsappPhoneNumberId: undefined },
    { ...configured, whatsappGraphVersion: undefined },
    { ...configured, whatsappGraphVersion: '../unsafe' },
  ]) {
    await assert.rejects(
      createTransport(config, http).send(delivery, signal()),
      code('CHANNEL_NOT_CONFIGURED'),
    );
  }
  await assert.rejects(
    createTransport(configured, http).send({ ...delivery, channel: 'uber_eats' }, signal()),
    code('CHANNEL_NOT_CONFIGURED'),
  );
  assert.equal(calls, 0);
});

test('configured WhatsApp transport sends text once with caller signal and returns the provider identity', async () => {
  let calls = 0;
  const callerSignal = signal();
  const transport = createTransport(configured, async (url, request) => {
    calls++;
    assert.equal(String(url), `https://graph.facebook.com/v25.0/${phoneId}/messages`);
    assert.equal(request?.method, 'POST');
    assert.equal(request?.redirect, 'error');
    assert.equal(request?.signal, callerSignal);
    assert.equal(
      (request?.headers as Record<string, string>).Authorization,
      'Bearer test-token-not-real',
    );
    const body = JSON.parse(request?.body as string);
    assert.equal(body.messaging_product, 'whatsapp');
    assert.equal(body.to, delivery.recipient);
    assert.deepEqual(body.text, { preview_url: false, body: delivery.body });
    assert.equal(Object.hasOwn(body, 'idempotencyKey'), false);
    return Response.json({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.sent' }] });
  });
  assert.deepEqual(await transport.send(delivery, callerSignal), {
    state: 'sent',
    providerMessageId: 'wamid.sent',
  });
  assert.equal(calls, 1);
});

test('network failure is uncertain, sanitized and never retried internally', async () => {
  let calls = 0;
  const transport = createTransport(configured, async () => {
    calls++;
    throw new Error('private-token-and-recipient');
  });
  await assert.rejects(
    transport.send(delivery, signal()),
    (error: unknown) =>
      code('DELIVERY_UNCERTAIN')(error) && !(error as Error).message.includes('private-token'),
  );
  assert.equal(calls, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(transport.send(delivery, controller.signal), code('DELIVERY_ABORTED'));
  assert.equal(calls, 1);
});

test('transport rejects provider failures, missing receipts and oversized streamed responses without exposing data', async () => {
  const responses = [
    {
      response: Response.json({ error: { message: 'private-provider-error' } }, { status: 400 }),
      expected: 'DELIVERY_FAILED',
    },
    {
      response: Response.json({ error: { message: 'private-provider-error' } }, { status: 503 }),
      expected: 'DELIVERY_UNCERTAIN',
    },
    { response: Response.json({ accepted: true }), expected: 'DELIVERY_RESPONSE_INVALID' },
    { response: new Response('x'.repeat(65537)), expected: 'DELIVERY_RESPONSE_INVALID' },
    {
      response: new Response('small', { headers: { 'content-length': '9999999' } }),
      expected: 'DELIVERY_RESPONSE_INVALID',
    },
  ];
  for (const { response, expected } of responses) {
    const transport = createTransport(configured, async () => response);
    await assert.rejects(
      transport.send(delivery, signal()),
      (error: unknown) =>
        code(expected)(error) && !(error as Error).message.includes('private-provider'),
    );
  }
});
