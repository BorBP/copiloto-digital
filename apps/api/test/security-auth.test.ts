import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';

test('security: concurrent credential guesses cannot queue unbounded database and password work', async (t) => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let lookups = 0;
  const pool = {
    query: async () => {
      lookups++;
      await barrier;
      return { rows: [] };
    },
  } as unknown as Pool;
  const app = createApp({ pool });
  t.after(() => app.close());
  await app.ready();
  const attempts = Array.from({ length: 12 }, (_, index) =>
    app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: '198.51.100.' + (index + 1),
      payload: { username: 'synthetic-' + index, password: 'Synthetic-invalid-password' },
    }),
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(lookups, 4, 'Only four login operations may reach the database concurrently.');
    assert.equal((await app.inject({ url: '/health' })).statusCode, 200);
  } finally {
    release();
    await Promise.all(attempts);
  }
  const results = await Promise.all(attempts);
  assert.equal(results.filter((r) => r.statusCode === 429).length, 8);
  assert.equal(results.filter((r) => r.statusCode === 401).length, 4);
  assert.ok(
    results.filter((r) => r.statusCode === 429).every((r) => r.headers['retry-after'] === '1'),
  );
  const next = await app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: '198.51.100.99',
    payload: { username: 'synthetic-next', password: 'Synthetic-invalid-password' },
  });
  assert.equal(next.statusCode, 401, 'Slots must be released after failed authentication.');
});

test('security: injection, mass assignment, forged role and prototype keys cannot bypass authentication', async (t) => {
  let queries = 0;
  const pool = {
    query: async () => {
      queries++;
      return { rows: [] };
    },
  } as unknown as Pool;
  const app = createApp({ pool });
  t.after(() => app.close());
  for (const payload of [
    { username: "admin' OR '1'='1", password: 'Synthetic-invalid-password' },
    { username: 'synthetic', password: 'Synthetic-invalid-password', role: 'admin' },
    JSON.parse(
      '{"username":"synthetic","password":"Synthetic-invalid-password","__proto__":{"role":"admin"}}',
    ),
  ]) {
    const response = await app.inject({ method: 'POST', url: '/auth/login', payload });
    assert.ok([400, 422].includes(response.statusCode));
    assert.equal(response.json().token, undefined);
  }
  for (const headers of [
    {
      authorization: 'Bearer ' + Buffer.from('{"role":"admin"}').toString('base64url'),
      'x-role': 'admin',
    },
    { 'x-role': 'admin', 'x-user-id': '00000000-0000-4000-8000-000000000001' },
  ]) {
    assert.equal((await app.inject({ url: '/metrics', headers })).statusCode, 401);
  }
  assert.equal(queries, 0);
  assert.equal(({} as Record<string, unknown>).role, undefined);
});

test('security: spoofed forwarding headers do not reset the ten-attempt IP limit', async (t) => {
  let queries = 0;
  const pool = {
    query: async () => {
      queries++;
      return { rows: [] };
    },
  } as unknown as Pool;
  const app = createApp({ pool });
  t.after(() => app.close());
  for (let index = 0; index < 11; index++) {
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: '198.51.100.20',
      headers: {
        'x-forwarded-for': '203.0.113.' + (index + 1),
        'x-real-ip': '203.0.113.' + (index + 1),
      },
      payload: { username: 'synthetic', password: 'Synthetic-invalid-password' },
    });
    assert.equal(response.statusCode, index < 10 ? 401 : 429);
    if (index === 10) assert.equal(response.headers['retry-after'], '60');
  }
  assert.equal(queries, 10);
});
