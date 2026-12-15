import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';

test('health reports liveness without claiming database readiness', async (t) => {
  const app = createApp();
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().scope, 'orders-api');
  assert.equal(Object.hasOwn(response.json(), 'database'), false);
});

test('readiness fails explicitly without database configuration', async (t) => {
  const app = createApp();
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/ready' });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().database, 'not_configured');
});

test('readiness checks database and does not expose connection secrets', async (t) => {
  const app = createApp({
    checkDatabase: async () => {
      throw new Error('private connection details');
    },
  });
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/ready' });
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.includes('private'), false);
});

test('readiness succeeds only after the database check succeeds', async (t) => {
  let checked = false;
  const app = createApp({
    checkDatabase: async () => {
      checked = true;
    },
  });
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/ready' });
  assert.equal(checked, true);
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().database, 'connected');
});
