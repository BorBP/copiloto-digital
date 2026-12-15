import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { createApp } from '../src/app.js';
import { readEnvironment } from '../src/env.js';
import { expectedMigrations } from '../src/readiness.js';
import { cleanupExpiredSessions } from '../src/auth.js';
import { insertDraft } from '../src/orders.js';
import type { Actor } from '../src/auth.js';

test('readEnvironment parses DB_POOL_MAX and TRUST_PROXY with safe defaults', () => {
  const saved = {
    DB_POOL_MAX: process.env['DB_POOL_MAX'],
    TRUST_PROXY: process.env['TRUST_PROXY'],
  };
  try {
    delete process.env['DB_POOL_MAX'];
    delete process.env['TRUST_PROXY'];
    const defaults = readEnvironment() as Record<string, unknown>;
    assert.equal(defaults.dbPoolMax, 10);
    assert.equal(defaults.trustProxy, false);

    process.env['DB_POOL_MAX'] = '20';
    process.env['TRUST_PROXY'] = 'loopback, 10.0.0.0/8';
    const custom = readEnvironment() as Record<string, unknown>;
    assert.equal(custom.dbPoolMax, 20);
    assert.deepEqual(custom.trustProxy, ['loopback', '10.0.0.0/8']);

    process.env['TRUST_PROXY'] = 'loopback';
    assert.equal((readEnvironment() as Record<string, unknown>).trustProxy, 'loopback');

    process.env['TRUST_PROXY'] = 'true';
    assert.equal((readEnvironment() as Record<string, unknown>).trustProxy, true);

    process.env['TRUST_PROXY'] = '1';
    assert.throws(() => readEnvironment());

    process.env['TRUST_PROXY'] = 'false';
    process.env['DB_POOL_MAX'] = '0';
    assert.throws(() => readEnvironment());
  } finally {
    if (saved.DB_POOL_MAX === undefined) delete process.env['DB_POOL_MAX'];
    else process.env['DB_POOL_MAX'] = saved.DB_POOL_MAX;
    if (saved.TRUST_PROXY === undefined) delete process.env['TRUST_PROXY'];
    else process.env['TRUST_PROXY'] = saved.TRUST_PROXY;
  }
});

test('app sets X-Content-Type-Options nosniff and maps node-pg query timeouts to 503 DATABASE_UNAVAILABLE', async (t) => {
  const pool = {
    query: async () => {
      throw new Error('Query read timeout');
    },
  } as unknown as Pool;
  const app = createApp({ pool });
  t.after(() => app.close());

  const health = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(health.headers['x-content-type-options'], 'nosniff');

  const login = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: 'operador', password: 'PasswordValida123' },
  });
  assert.equal(login.statusCode, 503);
  assert.equal(login.json().code, 'DATABASE_UNAVAILABLE');
  assert.equal(login.headers['x-content-type-options'], 'nosniff');
});

test('expectedMigrations caches SQL checksums in memory instead of rereading disk on every call', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'copiloto-migrations-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, '001_init.sql'), 'SELECT 1;\n');
  const dirUrl = pathToFileURL(dir + path.sep);

  const first = await expectedMigrations(dirUrl);
  assert.equal(first.length, 1);
  // Borra el archivo tras el primer cálculo: si está cacheado en memoria no vuelve a leer disco.
  await rm(path.join(dir, '001_init.sql'));
  const second = await expectedMigrations(dirUrl);
  assert.deepEqual(second, first);
});

test('login rate limiter keys on (ip, normalizedUsername) while keeping an IP burst cap', async (t) => {
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;
  const app = createApp({ pool });
  t.after(() => app.close());

  for (let i = 0; i < 10; i++) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: '198.51.100.40',
      payload: { username: 'UsuarioA', password: 'Synthetic-invalid-password' },
    });
    assert.equal(res.statusCode, 401);
  }
  const blockedSameUser = await app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: '198.51.100.40',
    payload: { username: ' usuarioa ', password: 'Synthetic-invalid-password' },
  });
  assert.equal(blockedSameUser.statusCode, 429);

  // Otro trabajador detrás del mismo NAT no queda bloqueado por los errores del primero.
  const otherUserSameIp = await app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: '198.51.100.40',
    payload: { username: 'UsuarioB', password: 'Synthetic-invalid-password' },
  });
  assert.equal(otherUserSameIp.statusCode, 401);
});

test('createApp applies trustProxy to resolve client IP from trusted loopback proxy', async (t) => {
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Pool;
  const app = createApp({ pool, trustProxy: 'loopback' });
  t.after(() => app.close());

  for (let i = 0; i < 10; i++) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-for': '198.51.100.51' },
      payload: { username: 'Operador', password: 'Synthetic-invalid-password' },
    });
    assert.equal(res.statusCode, 401);
  }
  const blockedClient = await app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: '127.0.0.1',
    headers: { 'x-forwarded-for': '198.51.100.51' },
    payload: { username: 'Operador', password: 'Synthetic-invalid-password' },
  });
  assert.equal(blockedClient.statusCode, 429);

  // Otro cliente detrás del mismo proxy confiable no comparte el bloqueo del anterior.
  const differentForwardedClient = await app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: '127.0.0.1',
    headers: { 'x-forwarded-for': '198.51.100.52' },
    payload: { username: 'Operador', password: 'Synthetic-invalid-password' },
  });
  assert.equal(differentForwardedClient.statusCode, 401);
});

test('GET /products supports optional limit and offset pagination', async (t) => {
  const queries: Array<{ sql: string; values: unknown[] | undefined }> = [];
  const token = 'A'.repeat(43);
  const now = new Date('2026-11-10T12:00:00.000Z');
  const pool = {
    query: async (sql: string, values?: unknown[]) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: q, values });
      if (q.includes('FROM auth_sessions')) {
        return {
          rows: [
            {
              id: '11111111-1111-4000-8000-000000000001',
              username: 'att',
              display_name: 'Atención',
              role: 'atencion',
            },
          ],
          rowCount: 1,
        };
      }
      if (q.includes('FROM products')) {
        return {
          rows: [
            {
              id: '10000000-0000-4000-8000-000000000007',
              sku: 'SKU-1',
              name: 'Completo',
              price_clp: 2800,
              available: true,
              version: 1,
              updated_at: now,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;
  const app = createApp({ pool });
  t.after(() => app.close());

  const paged = await app.inject({
    method: 'GET',
    url: '/products?limit=2&offset=1',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(paged.statusCode, 200);
  const productQuery = queries.find((entry) => entry.sql.includes('FROM products'));
  assert.ok(productQuery?.sql.includes('LIMIT $1 OFFSET $2'));
  assert.deepEqual(productQuery?.values, [2, 1]);

  const invalid = await app.inject({
    method: 'GET',
    url: '/products?limit=0',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(invalid.statusCode, 422);
});

test('cleanupExpiredSessions deletes expired auth_sessions rows and returns count', async () => {
  let executedSql = '';
  const pool = {
    query: async (sql: string) => {
      executedSql = sql.replace(/\s+/g, ' ').trim();
      return { rows: [], rowCount: 7 };
    },
  } as unknown as Pool;
  const deleted = await cleanupExpiredSessions(pool);
  assert.equal(deleted, 7);
  assert.match(executedSql, /DELETE FROM auth_sessions WHERE expires_at < now\(\)/i);
});

test('insertDraft saves multiple order lines in one batched jsonb_to_recordset INSERT', async () => {
  const now = new Date('2026-11-10T12:00:00.000Z');
  const orderId = '99999999-9999-4000-8000-000000000001';
  const itemInserts: string[] = [];
  const p1 = '10000000-0000-4000-8000-000000000001';
  const p2 = '10000000-0000-4000-8000-000000000002';
  const p3 = '10000000-0000-4000-8000-000000000003';
  const actor: Actor = {
    id: '33333333-3333-4000-8000-000000000003',
    username: 'att',
    displayName: 'Atención',
    role: 'atencion',
  };

  const client = {
    query: async (sql: string) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('SELECT id,name,price_clp FROM products')) {
        return {
          rows: [
            { id: p1, name: 'Prod 1', price_clp: 1000 },
            { id: p2, name: 'Prod 2', price_clp: 2000 },
            { id: p3, name: 'Prod 3', price_clp: 3000 },
          ],
          rowCount: 3,
        };
      }
      if (q.startsWith('INSERT INTO orders(')) return { rows: [{ id: orderId }], rowCount: 1 };
      if (q.startsWith('INSERT INTO order_items')) {
        itemInserts.push(q);
        return { rows: [], rowCount: 3 };
      }
      if (q.startsWith('INSERT INTO order_status_history')) return { rows: [], rowCount: 1 };
      if (q.startsWith('SELECT * FROM orders WHERE id=$1')) {
        return {
          rows: [
            {
              id: orderId,
              channel: 'manual',
              external_order_id: null,
              conversation_id: null,
              status: 'borrador',
              delivery_mode: 'retiro',
              delivery_address: null,
              notes: '',
              total_clp: 6000,
              version: 1,
              created_by: actor.id,
              confirmed_by: null,
              estimated_minutes: null,
              created_at: now,
              updated_at: now,
              confirmed_at: null,
              preparing_at: null,
              ready_at: null,
              dispatched_at: null,
              delivered_at: null,
              cancelled_at: null,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;

  await insertDraft(client, actor, {
    channel: 'manual',
    idempotencyKey: '88888888-8888-4000-8000-000000000001',
    deliveryMode: 'retiro',
    notes: '',
    items: [
      { productId: p1, quantity: 1, notes: '' },
      { productId: p2, quantity: 1, notes: '' },
      { productId: p3, quantity: 1, notes: '' },
    ],
  });

  assert.equal(itemInserts.length, 1, 'Debe insertar todas las líneas en un único INSERT en lote.');
  assert.ok(
    itemInserts[0].includes('jsonb_to_recordset'),
    'El INSERT en lote debe usar jsonb_to_recordset.',
  );
});
