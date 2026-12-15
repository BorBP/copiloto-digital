import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, ApiError, WriteQueue, type Write } from '../src/api.ts';
import { isRecoverableWrite, pendingStore, type StorageLike } from '../src/recovery.ts';

class MemoryStorage implements StorageLike {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}
const user = '11111111-1111-4111-8111-111111111111';
const secondUser = '22222222-2222-4222-8222-222222222222';
const origin = 'http://127.0.0.1:3001';
const draft = (): Write => ({
  path: '/orders',
  method: 'POST',
  body: {
    channel: 'manual',
    idempotencyKey: crypto.randomUUID(),
    deliveryMode: 'retiro',
    items: [{ productId: secondUser, quantity: 2, notes: 'Sin tomate' }],
    notes: 'Pedido sintético',
  },
});

test('restart restores exact command for same account/server and cannot transfer it to a different account/server', async (t) => {
  const storage = new MemoryStorage();
  const store = pendingStore(storage, origin, user);
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(init.body as string);
    if (sent.length === 1) throw new TypeError('Response lost after commit');
    return Response.json({ id: 'saved-once' });
  });
  const firstQueue = new WriteQueue(store);
  const original = draft();
  await assert.rejects(
    firstQueue.run(new Api(origin, 'first-secret-token'), original),
    (cause: ApiError) => cause.status === 0,
  );
  assert.equal(new WriteQueue(pendingStore(storage, origin, secondUser)).pending, null);
  assert.equal(new WriteQueue(pendingStore(storage, 'http://127.0.0.1:3002', user)).pending, null);
  assert.ok(![...storage.values.values()].some((value) => value.includes('secret-token')));
  const restartedQueue = new WriteQueue(pendingStore(storage, origin, user));
  assert.deepEqual(restartedQueue.pending, original);
  assert.deepEqual(await restartedQueue.run(new Api(origin, 'replacement-secret-token')), {
    id: 'saved-once',
  });
  assert.equal(sent[0], sent[1]);
  assert.equal(storage.values.size, 0);
});

test('durable command exists before HTTP is invoked and persistence failure sends nothing', async (t) => {
  const storage = new MemoryStorage();
  const store = pendingStore(storage, origin, user);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    assert.ok(store.load());
    return Response.json({ id: 'one' });
  });
  await new WriteQueue(store).run(new Api(origin), draft());
  assert.equal(calls, 1);
  const broken = pendingStore(
    {
      ...storage,
      getItem: () => null,
      setItem: () => {
        throw new Error('Storage unavailable');
      },
      removeItem: () => {},
    },
    origin,
    user,
  );
  const queue = new WriteQueue(broken);
  await assert.rejects(queue.run(new Api(origin), draft()), /Storage unavailable/);
  assert.equal(calls, 1);
  assert.ok(queue.pending);
});

test('tampered journal fails closed without erasing its original recovery evidence', async (t) => {
  const storage = new MemoryStorage();
  const store = pendingStore(storage, origin, user);
  store.save(draft());
  const key = [...storage.values.keys()][0];
  storage.setItem(
    key,
    JSON.stringify({
      version: 1,
      write: { path: '/auth/login', method: 'POST', body: { password: 'never-recover' } },
    }),
  );
  const queue = new WriteQueue(store);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({});
  });
  assert.ok(queue.recoveryError);
  await assert.rejects(queue.run(new Api(origin), draft()), /soporte/);
  assert.equal(calls, 0);
  assert.equal(storage.values.size, 1);
});

test('journal permits only valid known business bodies and never login, bearer fields, external routes or arbitrary payloads', () => {
  assert.ok(isRecoverableWrite(draft()));
  assert.ok(
    isRecoverableWrite({ path: `/marketplaces/events/${user}/retry`, method: 'POST', body: {} }),
  );
  assert.ok(
    isRecoverableWrite({
      path: `/conversations/${user}/messages/${secondUser}/useful-response`,
      method: 'POST',
      body: { responseMessageId: user },
    }),
  );
  assert.equal(
    isRecoverableWrite({
      path: `/conversations/${user}/messages/${secondUser}/useful-response`,
      method: 'POST',
      body: { responseMessageId: user, markedBy: secondUser },
    }),
    false,
  );
  const reconciliation = {
    path: `/marketplaces/commands/${user}/reconcile`,
    method: 'POST',
    body: {
      acceptanceStatus: 'accepted',
      actionApplied: true,
      evidence: 'Comprobante sintético revisado',
      expectedAttempt: 1,
    },
  };
  assert.ok(isRecoverableWrite(reconciliation));
  for (const body of [
    { ...reconciliation.body, evidence: '   ' },
    { ...reconciliation.body, evidence: 'x'.repeat(1001) },
    { ...reconciliation.body, acceptanceStatus: 'uncertain' },
    { ...reconciliation.body, actionApplied: 'true' },
    { ...reconciliation.body, expectedAttempt: undefined },
    { ...reconciliation.body, expectedAttempt: -1 },
    { ...reconciliation.body, expectedAttempt: 1.5 },
    { ...reconciliation.body, token: 'secret' },
  ])
    assert.equal(isRecoverableWrite({ ...reconciliation, body }), false);
  for (const write of [
    { path: '/auth/login', method: 'POST', body: { username: 'x', password: 'secret' } },
    { path: 'https://external.example/orders', method: 'POST', body: {} },
    { ...draft(), headers: { authorization: 'secret' } },
    { ...draft(), body: { ...(draft().body as object), token: 'secret' } },
    { path: `/orders/${user}/confirm`, method: 'POST', body: { expectedVersion: 1 } },
  ])
    assert.equal(isRecoverableWrite(write), false);
});

test('a business conflict clears its durable request while unauthorized retry retains it', async (t) => {
  const storage = new MemoryStorage();
  let status = 401;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Review' }, { status }));
  const store = pendingStore(storage, origin, user);
  const queue = new WriteQueue(store);
  await assert.rejects(queue.run(new Api(origin), draft()));
  assert.ok(store.load());
  status = 409;
  await assert.rejects(queue.run(new Api(origin)));
  assert.equal(store.load(), null);
});
