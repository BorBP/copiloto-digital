import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { readEnvironment } from '../src/env.js';

const user = { id: 'u1', username: 'demo_cocina', display_name: 'Cocina · Demo', role: 'cocina' };

function fakePool(rows: unknown[] = [user]) {
  const calls: unknown[][] = [];
  const pool = {
    query: async (_sql: string, values: unknown[]) => {
      calls.push(values);
      return { rows, rowCount: rows.length };
    },
  } as unknown as Pool;
  return { pool, calls };
}

const enter = (app: ReturnType<typeof createApp>, payload: object) =>
  app.inject({ method: 'POST', url: '/demo/login', payload });

test('demo: the passwordless login does not exist by default', async (t) => {
  const { pool, calls } = fakePool();
  const app = createApp({ pool });
  t.after(() => app.close());
  assert.equal((await enter(app, { role: 'admin' })).statusCode, 404);
  assert.equal(calls.length, 0);
});

test('demo: a role opens only its own account and stores a hashed token', async (t) => {
  const { pool, calls } = fakePool();
  const app = createApp({ pool, demo: true });
  t.after(() => app.close());
  const response = await enter(app, { role: 'cocina' });
  assert.equal(response.statusCode, 200);
  const session = response.json();
  assert.match(session.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(session.user.role, 'cocina');
  assert.ok(Date.parse(session.expiresAt) > Date.now());
  assert.ok(calls[0]!.includes('demo_cocina'));
  assert.ok(!calls[0]!.includes(session.token));
});

test('demo: unknown roles and extra fields never reach the database', async (t) => {
  const { pool, calls } = fakePool();
  const app = createApp({ pool, demo: true });
  t.after(() => app.close());
  for (const payload of [{}, { role: 'root' }, { role: ['admin'] }, { role: 'admin', id: '1' }])
    assert.equal((await enter(app, payload)).statusCode, 422);
  assert.equal(calls.length, 0);
});

test('demo: a missing account is reported as unavailable', async (t) => {
  const app = createApp({ pool: fakePool([]).pool, demo: true });
  t.after(() => app.close());
  assert.equal((await enter(app, { role: 'admin' })).statusCode, 503);
});

test('environment: demo mode is opt-in and allowed origins must be exact', (t) => {
  const previous = { ...process.env };
  t.after(() => {
    process.env = previous;
  });
  delete process.env['DEMO_MODE'];
  delete process.env['ALLOWED_ORIGINS'];
  assert.equal(readEnvironment().demoMode, false);
  assert.equal(readEnvironment().allowedOrigins, undefined);
  process.env['DEMO_MODE'] = 'true';
  process.env['ALLOWED_ORIGINS'] = 'https://demo.example, https://otro.example';
  assert.equal(readEnvironment().demoMode, true);
  assert.deepEqual(readEnvironment().allowedOrigins, [
    'https://demo.example',
    'https://otro.example',
  ]);
  for (const invalid of ['*', 'https://demo.example/ruta', 'demo.example']) {
    process.env['ALLOWED_ORIGINS'] = invalid;
    assert.throws(() => readEnvironment(), /ALLOWED_ORIGINS/);
  }
});
