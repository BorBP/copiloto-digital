import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  normalizeUberOrder,
  normalizePedidosYaOrder,
  verifyUberSignature,
  verifyPedidosYaJwt,
  parseUberWebhook,
  parsePedidosYaStatus,
  createMarketplaceTransport,
  MarketplaceProviderError,
  currencyScale,
  decimalToMinor,
} from '../src/marketplaces/providers.js';
import {
  readMarketplaceConfig,
  pedidosYaOrigin,
  type MarketplaceConfig,
} from '../src/marketplaces/config.js';

const uberFixture = () =>
  JSON.parse(
    readFileSync(new URL('../../../tests/marketplaces/uber-order.json', import.meta.url), 'utf8'),
  );
const peFixture = () =>
  JSON.parse(
    readFileSync(
      new URL('../../../tests/marketplaces/pedidosya-order.json', import.meta.url),
      'utf8',
    ),
  );
const signal = () => AbortSignal.timeout(5000);
function config(): MarketplaceConfig {
  return {
    uber: {
      enabled: true,
      environment: 'sandbox',
      clientId: 'synthetic-client',
      clientSecret: 'synthetic-secret',
      storeId: 'uber-store-synthetic',
    },
    pedidosya: {
      enabled: true,
      apiOrigin: 'https://integration-middleware.stg.restaurant-partners.com',
      username: 'synthetic-pos',
      password: 'synthetic-password',
      webhookSecret: 'synthetic-jwt-secret',
      remoteId: 'pos-store-synthetic',
      currency: 'CLP',
    },
  };
}
const tokenResponse = () =>
  Response.json({ access_token: 'synthetic-token', expires_in: 3600, token_type: 'bearer' });
function jwt(claims: unknown, algorithm = 'HS512', secret = 'synthetic-jwt-secret') {
  const header = Buffer.from(JSON.stringify({ alg: algorithm, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `Bearer ${header}.${body}.${createHmac(algorithm === 'HS512' ? 'sha512' : 'sha256', secret)
    .update(header + '.' + body)
    .digest('base64url')}`;
}

test('marketplace configuration is disabled by default and only permits official PedidosYa HTTPS origins', () => {
  const defaults = readMarketplaceConfig({});
  assert.equal(defaults.uber.enabled, false);
  assert.equal(defaults.pedidosya.enabled, false);
  for (const origin of [
    'http://integration-middleware.stg.restaurant-partners.com',
    'https://evil.example',
    'https://integration-middleware.stg.restaurant-partners.com.evil.example',
    'https://integration-middleware.stg.restaurant-partners.com/path',
    'https://user:pass@integration-middleware.stg.restaurant-partners.com',
  ])
    assert.throws(() => pedidosYaOrigin(origin));
  assert.equal(pedidosYaOrigin(defaults.pedidosya.apiOrigin), defaults.pedidosya.apiOrigin);
});
test('provider amounts preserve explicit currency scale and parse decimals exactly without rounding', () => {
  assert.equal(currencyScale('CLP'), 1);
  assert.equal(currencyScale('USD'), 100);
  assert.equal(decimalToMinor('6500.00', 1), 6500);
  assert.equal(decimalToMinor('0.29', 100), 29);
  assert.throws(() => decimalToMinor('12.50', 1));
  assert.throws(() => decimalToMinor('1e3', 100));
  assert.throws(() => decimalToMinor('-1', 100));
  assert.throws(() => decimalToMinor('9007199254740991', 100));
  assert.throws(() => currencyScale('ZZZ'));
});
test('Uber authenticates original bytes with pinned SHA256 and checks notification store identity', () => {
  const raw = Buffer.from('{ "event": true }');
  const signature = createHmac('sha256', 'synthetic-secret').update(raw).digest('hex');
  assert.equal(verifyUberSignature(raw, signature, 'synthetic-secret'), true);
  assert.equal(
    verifyUberSignature(Buffer.from('{"event":true}'), signature, 'synthetic-secret'),
    false,
  );
  assert.equal(verifyUberSignature(raw, 'sha256=' + signature, 'synthetic-secret'), false);
  const input = {
    event_id: 'event-1',
    event_time: 1793642400,
    event_type: 'orders.notification',
    meta: { user_id: 'store-1', resource_id: 'order-1' },
    resource_href: 'http://169.254.169.254/secret',
  };
  assert.equal(parseUberWebhook(input, 'store-1').kind, 'order');
  assert.equal(
    parseUberWebhook({ ...input, event_type: 'orders.cancel' }, 'store-1').kind,
    'cancelled',
  );
  assert.throws(() => parseUberWebhook(input, 'other-store'), { code: 'STORE_MISMATCH' });
});
test('Uber normalization preserves monetary values, modifier removals and provider delivery without inventing address', () => {
  const order = normalizeUberOrder(uberFixture(), 'uber-store-synthetic');
  assert.equal(order.totalAmount, 7500);
  assert.equal(order.moneyScale, 1);
  assert.equal(order.items[0]!.unitAmount, 3500);
  assert.equal(order.items[0]!.modifiers[1]!.name, 'Sin Tomate');
  assert.equal(order.items[0]!.modifiers[1]!.quantity, 0);
  assert.equal(order.deliveryMode, 'delivery');
  assert.equal(order.deliveryAddress, undefined);
  assert.equal(order.acceptanceStatus, 'pending');
  assert.throws(() => normalizeUberOrder(uberFixture(), 'other-store'), { code: 'STORE_MISMATCH' });
  const mixed = uberFixture();
  mixed.cart.items[0].price.unit_price.currency_code = 'USD';
  assert.throws(() => normalizeUberOrder(mixed, 'uber-store-synthetic'));
});
test('PedidosYa JWT requires HS512, middleware service and valid optional lifetime claims', () => {
  assert.equal(verifyPedidosYaJwt(jwt({ service: 'middleware' }), 'synthetic-jwt-secret'), true);
  assert.equal(verifyPedidosYaJwt(jwt({ service: 'other' }), 'synthetic-jwt-secret'), false);
  assert.equal(
    verifyPedidosYaJwt(jwt({ service: 'middleware' }, 'HS256'), 'synthetic-jwt-secret'),
    false,
  );
  assert.equal(
    verifyPedidosYaJwt(jwt({ service: 'middleware', exp: 100 }), 'synthetic-jwt-secret', 100),
    false,
  );
  assert.equal(
    verifyPedidosYaJwt(jwt({ service: 'middleware', nbf: 101 }), 'synthetic-jwt-secret', 100),
    false,
  );
  assert.equal(verifyPedidosYaJwt(jwt({ service: 'middleware' }), 'different-secret'), false);
});
test('Uber allergy instructions are rendered explicitly and oversized instructions never silently truncate', () => {
  const fixture = uberFixture();
  fixture.cart.items[0].special_requests = [
    {
      allergy: {
        allergy_instructions: 'Evitar contaminación cruzada',
        allergens_to_exclude: [{ type: 'PEANUTS' }, { type: 'OTHER', freeform_text: 'Sésamo' }],
      },
    },
  ];
  const order = normalizeUberOrder(fixture, 'uber-store-synthetic');
  assert.match(order.items[0]!.notes, /ALERGIA/);
  assert.match(order.items[0]!.notes, /PEANUTS/);
  assert.match(order.items[0]!.notes, /Sésamo/);
  fixture.cart.items[0].special_instructions = 'x'.repeat(1000);
  assert.throws(() => normalizeUberOrder(fixture, 'uber-store-synthetic'), {
    code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
  });
});
test('PedidosYa normalization preserves original unit versus paid price, discount and direct integration metadata', () => {
  const order = normalizePedidosYaOrder(peFixture(), 'pos-store-synthetic');
  assert.equal(order.totalAmount, 6500);
  assert.equal(order.items[0]!.lineAmount, 6000);
  assert.equal(order.items[0]!.unitAmount, 3000);
  assert.equal(order.items[0]!.externalProductId, 'COMPLETO');
  assert.equal(order.items[0]!.modifiers[0]!.externalProductId, 'PALTA');
  assert.equal(order.discountAmount, 500);
  assert.equal(order.acceptanceStatus, 'pending');
  assert.equal(order.providerData?.acceptanceTime, '2026-11-02T18:20:00.000Z');
  const indirect = peFixture();
  delete indirect.callbackUrls.orderAcceptedUrl;
  assert.equal(
    normalizePedidosYaOrder(indirect, 'pos-store-synthetic').acceptanceStatus,
    'accepted',
  );
  const fractionalPeso = peFixture();
  fractionalPeso.price.grandTotal = '6500.50';
  assert.throws(() => normalizePedidosYaOrder(fractionalPeso, 'pos-store-synthetic'));
});
test('PedidosYa missing-time status replay has a stable identity and does not claim current event time', () => {
  const payload = { status: 'ORDER_CANCELLED', message: 'Cancelado por plataforma' };
  const first = parsePedidosYaStatus(payload, 'store-1', 'order-1');
  const second = parsePedidosYaStatus(payload, 'store-1', 'order-1');
  assert.deepEqual(first, second);
  assert.equal(first.kind, 'cancelled');
  assert.equal(first.occurredAt, '1970-01-01T00:00:00.000Z');
  assert.equal(
    first.externalEventId,
    parsePedidosYaStatus({ message: payload.message, status: payload.status }, 'store-1', 'order-1')
      .externalEventId,
  );
});
test('nested provider modifiers have a bounded depth and unknown product identities remain explicit', () => {
  const fixture = peFixture();
  delete fixture.products[0].id;
  delete fixture.products[0].remoteCode;
  assert.equal(
    normalizePedidosYaOrder(fixture, 'pos-store-synthetic').items[0]!.externalProductId,
    null,
  );
  interface NestedTopping {
    name: string;
    quantity: string;
    price: string;
    children: NestedTopping[];
  }
  let child: NestedTopping = { name: 'Nivel', quantity: '1', price: '0.00', children: [] };
  for (let i = 0; i < 6; i++)
    child = { name: 'Nivel', quantity: '1', price: '0.00', children: [child] };
  fixture.products[0].selectedToppings = [child];
  assert.throws(() => normalizePedidosYaOrder(fixture, 'pos-store-synthetic'));
});
test('disabled transports fail before network and a foreign store cannot use configured credentials', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error('should not call');
  };
  const transport = createMarketplaceTransport(
    readMarketplaceConfig({}),
    fetchImpl as typeof fetch,
  );
  await assert.rejects(transport.fetchOrder('store', 'order', signal()), {
    code: 'PROVIDER_NOT_CONFIGURED',
  });
  const enabled = createMarketplaceTransport(config(), fetchImpl as typeof fetch);
  await assert.rejects(
    enabled.command(
      { channel: 'uber_eats', storeId: 'foreign', orderId: 'order', action: 'accept' },
      signal(),
    ),
    { code: 'PROVIDER_NOT_CONFIGURED' },
  );
  assert.equal(calls, 0);
});
test('Uber detail uses a fixed official host, authenticates once and preserves external identity', async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    return String(url).includes('/oauth/') ? tokenResponse() : Response.json(uberFixture());
  };
  const transport = createMarketplaceTransport(config(), fetchImpl as typeof fetch);
  await transport.fetchOrder('uber-store-synthetic', 'uber-order-synthetic-1', signal());
  await transport.fetchOrder('uber-store-synthetic', 'uber-order-synthetic-1', signal());
  assert.equal(requests.length, 3);
  assert.equal(requests[0]!.url, 'https://sandbox-auth.uber.com/oauth/v2/token');
  assert.equal(requests[1]!.url, 'https://test-api.uber.com/v2/eats/order/uber-order-synthetic-1');
  assert.equal(requests[1]!.init.redirect, 'error');
  assert.equal(
    (requests[1]!.init.headers as Record<string, string>).Authorization,
    'Bearer synthetic-token',
  );
});
test('Uber accept and deny use documented endpoints and distinct request shapes; ready is explicitly unsupported', async () => {
  const requests: { url: string; body: BodyInit | null | undefined }[] = [];
  const transport = createMarketplaceTransport(config(), (async (url, init) => {
    requests.push({ url: String(url), body: init?.body });
    return String(url).includes('/oauth/') ? tokenResponse() : new Response(null, { status: 204 });
  }) as typeof fetch);
  await transport.command(
    { channel: 'uber_eats', storeId: 'uber-store-synthetic', orderId: 'order-1', action: 'accept' },
    signal(),
  );
  await transport.command(
    {
      channel: 'uber_eats',
      storeId: 'uber-store-synthetic',
      orderId: 'order-1',
      action: 'reject',
      reason: 'Sin disponibilidad',
    },
    signal(),
  );
  assert.ok(requests[1]!.url.endsWith('/v1/eats/orders/order-1/accept_pos_order'));
  assert.equal(typeof JSON.parse(String(requests[1]!.body)).reason, 'string');
  assert.equal(JSON.parse(String(requests[2]!.body)).reason.code, 'OTHER');
  await assert.rejects(
    transport.command(
      {
        channel: 'uber_eats',
        storeId: 'uber-store-synthetic',
        orderId: 'order-1',
        action: 'ready',
      },
      signal(),
    ),
    { code: 'PROVIDER_ACTION_UNSUPPORTED' },
  );
  assert.equal(requests.length, 3);
});
test('PedidosYa commands require advertised callback, match official origin/path and send documented state', async () => {
  const input = normalizePedidosYaOrder(peFixture(), 'pos-store-synthetic');
  const requests: { url: string; body: BodyInit | null | undefined }[] = [];
  const transport = createMarketplaceTransport(config(), (async (url, init) => {
    requests.push({ url: String(url), body: init?.body });
    if (String(url).endsWith('/login')) return tokenResponse();
    return String(url).endsWith('/preparation-completed')
      ? Response.json({ code: 'OK' })
      : Response.json({ message: 'Order status successfully changed.' });
  }) as typeof fetch);
  await transport.command(
    {
      channel: 'pedidosya',
      storeId: input.storeId,
      orderId: input.externalOrderId,
      action: 'accept',
      providerData: input.providerData,
    },
    signal(),
  );
  assert.equal(JSON.parse(String(requests[1]!.body)).status, 'order_accepted');
  assert.equal(JSON.parse(String(requests[1]!.body)).remoteOrderId, input.externalOrderId);
  await transport.command(
    {
      channel: 'pedidosya',
      storeId: input.storeId,
      orderId: input.externalOrderId,
      action: 'ready',
      providerData: input.providerData,
    },
    signal(),
  );
  assert.ok(requests[2]!.url.endsWith('/preparation-completed'));
  await assert.rejects(
    transport.command(
      {
        channel: 'pedidosya',
        storeId: input.storeId,
        orderId: input.externalOrderId,
        action: 'accept',
      },
      signal(),
    ),
    { code: 'PROVIDER_ACTION_UNSUPPORTED' },
  );
  const dangerous = {
    callbackUrls: {
      orderAcceptedUrl: 'https://evil.example/v2/order/status/' + input.externalOrderId,
    },
  };
  await assert.rejects(
    transport.command(
      {
        channel: 'pedidosya',
        storeId: input.storeId,
        orderId: input.externalOrderId,
        action: 'accept',
        providerData: dangerous,
      },
      signal(),
    ),
    { code: 'INVALID_PROVIDER_CALLBACK' },
  );
  assert.equal(requests.length, 3);
});
test('network/5xx/invalid success results are uncertain without blind retry or secret/provider-body leaks', async () => {
  for (const outcome of ['network', 'server', 'unexpected-success', 'auth'] as const) {
    let businessCalls = 0;
    const transport = createMarketplaceTransport(config(), (async (url) => {
      if (String(url).includes('/oauth/'))
        return outcome === 'auth'
          ? new Response('synthetic-secret', { status: 403 })
          : tokenResponse();
      businessCalls++;
      if (outcome === 'network') throw new Error('synthetic-secret token customer body');
      return new Response('synthetic-secret customer body', {
        status: outcome === 'server' ? 503 : 200,
      });
    }) as typeof fetch);
    await assert.rejects(
      transport.command(
        {
          channel: 'uber_eats',
          storeId: 'uber-store-synthetic',
          orderId: 'order-1',
          action: 'accept',
        },
        signal(),
      ),
      (error: unknown) => {
        assert.ok(error instanceof MarketplaceProviderError);
        assert.equal(error.uncertain, outcome !== 'auth');
        assert.doesNotMatch(error.message, /synthetic-secret|customer body/);
        return true;
      },
    );
    assert.equal(businessCalls, outcome === 'auth' ? 0 : 1);
  }
});
test('detail fetch rejects wrong order identity, oversized bodies and follows no resource supplied by webhook', async () => {
  for (const mode of ['foreign', 'oversized'] as const) {
    const transport = createMarketplaceTransport(config(), (async (url) => {
      if (String(url).includes('/oauth/')) return tokenResponse();
      if (mode === 'oversized') return new Response('x'.repeat(512 * 1024 + 1));
      const fixture = uberFixture();
      fixture.id = 'another-order';
      return Response.json(fixture);
    }) as typeof fetch);
    await assert.rejects(
      transport.fetchOrder('uber-store-synthetic', 'uber-order-synthetic-1', signal()),
      { code: 'PROVIDER_ORDER_INVALID' },
    );
  }
});
