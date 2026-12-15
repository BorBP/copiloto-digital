import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, type Api } from '../src/api.ts';
import { demoMode, sendRepeatedOrder, simulateCustomer } from '../src/demo.ts';

type Call = { path: string; method: string; body: Record<string, unknown> };

function fakeApi(answer: (call: Call, index: number) => unknown) {
  const calls: Call[] = [];
  const api = {
    request: async (path: string, method: string, body: Record<string, unknown>) => {
      const call = { path, method, body: structuredClone(body) };
      calls.push(call);
      return answer(call, calls.length - 1);
    },
  } as unknown as Api;
  return { api, calls };
}

const products = [
  { id: 'agotado', available: false },
  { id: 'completo', available: true },
];
const conflict = new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Clave usada con otros datos.');

test('demo mode stays off in the desktop build', () => {
  assert.equal(demoMode, false);
});

test('the same request is sent twice and the server keeps one order', async () => {
  const { api, calls } = fakeApi((_call, index) => {
    if (index === 2) throw conflict;
    return { id: 'pedido-1' };
  });
  const result = await sendRepeatedOrder(api, products);
  assert.deepEqual(calls[0], calls[1], 'The retry must be identical, including its key.');
  assert.equal(calls[2]!.body['idempotencyKey'], calls[0]!.body['idempotencyKey']);
  assert.notDeepEqual(calls[2]!.body['items'], calls[0]!.body['items']);
  assert.deepEqual(result, { orderId: 'pedido-1', duplicated: false, conflictRejected: true });
});

test('the result reports what the server did, even when it is wrong', async () => {
  const { api } = fakeApi((_call, index) => ({ id: `pedido-${index}` }));
  const result = await sendRepeatedOrder(api, products);
  assert.equal(result.duplicated, true);
  assert.equal(result.conflictRejected, false);
});

test('unexpected failures are not presented as a rejected conflict', async () => {
  const { api } = fakeApi((_call, index) => {
    if (index === 2) throw new ApiError(503, 'DATABASE_UNAVAILABLE', 'Sin base.');
    return { id: 'pedido-1' };
  });
  await assert.rejects(sendRepeatedOrder(api, products), /Sin base/);
});

test('an empty catalog is explained before sending anything', async () => {
  const { api, calls } = fakeApi(() => ({}));
  await assert.rejects(sendRepeatedOrder(api, [products[0]!]), /disponible/);
  assert.equal(calls.length, 0);
});

test('each simulated customer is new and its message is processed', async () => {
  const { api, calls } = fakeApi((call) =>
    call.path === '/channels/simulate' ? { event: { id: 'evento-1' } } : { orderId: 'pedido-9' },
  );
  assert.equal(await simulateCustomer(api), 'pedido-9');
  await simulateCustomer(api);
  assert.equal(calls[0]!.body['mode'], 'simulated');
  assert.equal(calls[1]!.path, '/channels/events/evento-1/process');
  assert.notEqual(calls[0]!.body['externalCustomerId'], calls[2]!.body['externalCustomerId']);
});
