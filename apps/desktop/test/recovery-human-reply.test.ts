import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, ApiError, WriteQueue } from '../src/api.ts';
import { isRecoverableWrite, pendingStore } from '../src/recovery.ts';

test('simulated human reply is journalled exactly before transmission and survives a lost ACK', async (t) => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const id = '11111111-1111-4111-8111-111111111111';
  const request = {
    path: `/conversations/${id}/reply-simulated`,
    method: 'POST' as const,
    body: {
      externalMessageId: `human-sim:${crypto.randomUUID()}`,
      body: 'Respuesta humana sintética.',
    },
  };
  const store = pendingStore(storage, 'http://127.0.0.1:3002', id);
  const bodies: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    assert.deepEqual(store.load(), request);
    bodies.push(init.body as string);
    if (bodies.length === 1) throw Error('ACK lost');
    return Response.json({ data: { id }, delivery: 'simulated', replayed: true });
  });
  await assert.rejects(
    new WriteQueue(store).run(new Api('http://127.0.0.1:3002', 'private-token'), request),
    (error: ApiError) => error.status === 0,
  );
  assert.ok(![...values.values()].some((value) => value.includes('private-token')));
  await new WriteQueue(store).run(new Api('http://127.0.0.1:3002', 'new-private-token'));
  assert.equal(bodies[0], bodies[1]);
  assert.equal(values.size, 0);
  for (const body of [
    { ...request.body, direction: 'outbound' },
    { ...request.body, token: 'secret' },
    { ...request.body, externalMessageId: 'wrong' },
    { ...request.body, body: 'x'.repeat(4001) },
  ])
    assert.equal(isRecoverableWrite({ ...request, body }), false);
});
