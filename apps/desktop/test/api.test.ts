import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, ApiError, WriteQueue, backendUrl } from '../src/api.ts';

test('backend configuration accepts secure origins and rejects credentials, paths and remote HTTP', () => {
  assert.equal(backendUrl('http://127.0.0.1:3001'), 'http://127.0.0.1:3001');
  assert.equal(backendUrl('https://api.example.org/'), 'https://api.example.org');
  for (const url of [
    'http://example.org',
    'file:///tmp/api',
    'https://user:secret@example.org',
    'https://example.org/api',
    'https://example.org?token=x',
  ]) {
    assert.throws(() => backendUrl(url));
  }
});

test('API sends Bearer, preserves business errors and handles 204 without reading JSON', async (t) => {
  const requests: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(init);
    return requests.length === 1
      ? new Response(null, { status: 204 })
      : Response.json(
          { code: 'PRICE_CHANGED', message: 'Cambió el precio.', requestId: 'req-42' },
          { status: 409 },
        );
  });
  const api = new Api('http://127.0.0.1:3001', 'session-token');
  assert.equal(await api.request('/auth/logout', 'POST'), undefined);
  assert.equal(
    (requests[0].headers as Record<string, string>).Authorization,
    'Bearer session-token',
  );
  assert.equal(requests[0].credentials, 'omit');
  await assert.rejects(
    api.request('/orders/id/confirm', 'POST', {}),
    (error: ApiError) =>
      error.status === 409 && error.code === 'PRICE_CHANGED' && error.requestId === 'req-42',
  );
});

test('timeout retry preserves the original command UUID, version and body; blocks a second order', async (t) => {
  const bodies: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    bodies.push(init.body as string);
    if (bodies.length === 1) throw new TypeError('Connection lost after server committed');
    return Response.json({ id: 'saved-order', version: 2 });
  });
  const api = new Api('http://127.0.0.1:3001');
  const queue = new WriteQueue();
  const body = { idempotencyKey: crypto.randomUUID(), expectedVersion: 1, notes: 'Sin tomate' };
  await assert.rejects(
    queue.run(api, { path: '/orders', method: 'POST', body }),
    (e: ApiError) => e.status === 0,
  );
  body.notes = 'Changed locally after failure';
  await assert.rejects(queue.run(api, { path: '/orders', method: 'POST', body }), /pendiente/);
  assert.deepEqual(await queue.run(api), { id: 'saved-order', version: 2 });
  assert.equal(bodies[0], bodies[1]);
  assert.match(bodies[1], /Sin tomate/);
  assert.equal(queue.pending, null);
});

test('a second click cannot dispatch while a command is running', async (t) => {
  let complete!: (response: Response) => void;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', () => {
    calls++;
    return new Promise<Response>((resolve) => {
      complete = resolve;
    });
  });
  const queue = new WriteQueue();
  const api = new Api('http://127.0.0.1:3001');
  const first = queue.run(api, {
    path: '/orders',
    method: 'POST',
    body: { idempotencyKey: crypto.randomUUID() },
  });
  await assert.rejects(queue.run(api), /curso/);
  assert.equal(calls, 1);
  complete(Response.json({ id: 'one-order' }));
  await first;
});

test('401 retains pending work for reauthentication; 409 releases it for explicit review', async (t) => {
  let status = 401;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ code: 'CONFLICT', message: 'Review' }, { status }),
  );
  const queue = new WriteQueue();
  const api = new Api('http://127.0.0.1:3001');
  await assert.rejects(
    queue.run(api, { path: '/orders/id/confirm', method: 'POST', body: { expectedVersion: 1 } }),
  );
  assert.ok(queue.pending);
  status = 409;
  await assert.rejects(queue.run(api));
  assert.equal(queue.pending, null);
});

test('pagination includes older pending orders beyond the first 100 results', async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    return Response.json(
      urls.length === 1
        ? Array.from({ length: 100 }, (_, id) => ({ id }))
        : [{ id: 'old-confirmed-order' }],
    );
  });
  const rows = await new Api('http://127.0.0.1:3001').list<{ id: number | string }>(
    '/orders?status=confirmado',
  );
  assert.equal(rows.length, 101);
  assert.equal(rows.at(-1)?.id, 'old-confirmed-order');
  assert.match(urls[1], /status=confirmado&limit=100&offset=100/);
});

test('an unreadable response keeps a mutation unresolved', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('broken proxy response', { status: 502 }),
  );
  const queue = new WriteQueue();
  await assert.rejects(
    queue.run(new Api('http://127.0.0.1:3001'), { path: '/orders', method: 'POST', body: {} }),
    (e: ApiError) => e.status === 0,
  );
  assert.ok(queue.pending);
});
