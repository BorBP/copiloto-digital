import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';

test('Electron and Vite can preflight bearer requests without a login token', async (t) => {
  const app = createApp();
  t.after(() => app.close());
  for (const origin of ['null', 'http://127.0.0.1:5173']) {
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/orders',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    assert.equal(response.statusCode, 204);
    assert.equal(response.headers['access-control-allow-origin'], origin);
    assert.equal(response.headers['access-control-allow-credentials'], undefined);
  }
});

test('untrusted web origins and unexpected preflight headers are rejected', async (t) => {
  const app = createApp();
  t.after(() => app.close());
  const foreign = await app.inject({
    method: 'GET',
    url: '/products',
    headers: { origin: 'https://untrusted.invalid' },
  });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.headers['access-control-allow-origin'], undefined);
  const header = await app.inject({
    method: 'OPTIONS',
    url: '/orders',
    headers: {
      origin: 'null',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'x-spoofed-role',
    },
  });
  assert.equal(header.statusCode, 403);
});

test('protected routes never claim success without a valid session', async (t) => {
  const app = createApp();
  t.after(() => app.close());
  const response = await app.inject({ method: 'POST', url: '/orders', payload: {} });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().code, 'UNAUTHORIZED');
  assert.equal(response.headers['cache-control'], 'no-store');
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: {} });
  assert.equal(login.statusCode, 503);
  assert.equal(login.json().code, 'DATABASE_NOT_CONFIGURED');
});

test('unknown routes retain the API error envelope', async (t) => {
  const app = createApp();
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
  assert.equal(response.statusCode, 404);
  assert.equal(response.json().code, 'NOT_FOUND');
  assert.equal(typeof response.json().requestId, 'string');
});
