import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { Api, ApiError } from '../src/api.ts';

test('API credential confinement rejects altered destinations before contacting a real loopback receiver', async (t) => {
  const received: string[] = [];
  const server = http.createServer((request, response) => {
    received.push(request.headers.authorization ?? '');
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const token = 'synthetic-client-confinement-token';
  // Before the guard this concatenated to http://127.0.0.1:<receiver>/probe
  // and sent the configured session to a different port. No external DNS/network.
  const api = new Api('http://127.0.0.1', token);
  await assert.rejects(
    api.request(':' + address.port + '/probe'),
    (error: ApiError) => error.code === 'INVALID_API_PATH' && error.status === 422,
  );
  assert.deepEqual(received, []);
  assert.deepEqual(await new Api('http://127.0.0.1:' + address.port, token).request('/probe'), {});
  assert.deepEqual(received, ['Bearer ' + token]);
});

test('API refuses authority, backslash, controls and fragments while preserving legitimate query strings', async (t) => {
  const destinations: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    destinations.push(url);
    return Response.json({ ok: true });
  });
  const api = new Api('https://api.example.invalid', 'synthetic-token');
  for (const path of [
    '.untrusted.invalid/probe',
    '//untrusted.invalid/probe',
    'https://untrusted.invalid',
    '/\\untrusted.invalid/probe',
    '/orders\nheader',
    '/orders#fragment',
    ' orders',
    '',
  ]) {
    await assert.rejects(api.request(path), (error: ApiError) => error.code === 'INVALID_API_PATH');
  }
  assert.deepEqual(destinations, []);
  await api.request('/orders?status=confirmado&limit=100&offset=0');
  assert.deepEqual(destinations, [
    'https://api.example.invalid/orders?status=confirmado&limit=100&offset=0',
  ]);
});
