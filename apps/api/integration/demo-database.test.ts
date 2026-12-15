import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { prepareDemoDatabase } from '../src/demo-database.js';

const base = process.env['TEST_DATABASE_URL'];
const options = { skip: !base };

async function temporaryDatabase(t: TestContext) {
  const maintenance = new pg.Pool({ connectionString: base, max: 1 });
  const name = `copiloto_demo_${randomUUID().replaceAll('-', '')}`;
  await maintenance.query(`CREATE DATABASE "${name}"`);
  const url = new URL(base!);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href, max: 5 });
  // Al borrar la base, PostgreSQL corta las conexiones que aún se están cerrando.
  pool.on('error', () => {});
  const previous = process.env['DEMO_MODE'];
  process.env['DEMO_MODE'] = 'true';
  t.after(async () => {
    if (previous === undefined) delete process.env['DEMO_MODE'];
    else process.env['DEMO_MODE'] = previous;
    await pool.end();
    await maintenance.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await maintenance.end();
  });
  return { url: url.href, pool };
}

const count = async (pool: pg.Pool, table: string) =>
  (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

test(
  'demo database: simultaneous instances prepare it once and share sessions',
  options,
  async (t) => {
    const { url, pool } = await temporaryDatabase(t);
    const results = await Promise.all([1, 2, 3].map(() => prepareDemoDatabase(url)));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await count(pool, 'orders'), 3);

    const first = createApp({ pool, demo: true });
    const second = createApp({ pool, demo: true });
    t.after(() => Promise.all([first.close(), second.close()]));
    const login = await first.inject({
      method: 'POST',
      url: '/demo/login',
      payload: { role: 'atencion' },
    });
    const headers = { authorization: `Bearer ${login.json().token}` };
    assert.equal((await second.inject({ url: '/orders', headers })).json().length, 3);
  },
);

test('demo database: it resets only when nobody has entered recently', options, async (t) => {
  const { url, pool } = await temporaryDatabase(t);
  await prepareDemoDatabase(url);
  await pool.query('UPDATE products SET available=false');
  assert.equal(await prepareDemoDatabase(url), false, 'A recent demo keeps its data.');

  await pool.query(`COMMENT ON SCHEMA public IS '2020-01-01T00:00:00Z'`);
  await pool.query(
    `INSERT INTO auth_sessions(token_hash,user_id,expires_at)
     SELECT repeat('a',64),id,now()+interval '1 hour' FROM users WHERE username='demo_admin'`,
  );
  assert.equal(await prepareDemoDatabase(url), false, 'A visitor is still using it.');

  await pool.query(`UPDATE auth_sessions SET created_at=now()-interval '21 minutes'`);
  assert.equal(await prepareDemoDatabase(url), true);
  assert.equal(await count(pool, 'products WHERE available'), 8);
});

test('demo database: it refuses to touch a database with other data', options, async (t) => {
  const { url, pool } = await temporaryDatabase(t);
  await pool.query('CREATE TABLE clientes_reales(id int)');
  await pool.query('INSERT INTO clientes_reales VALUES (1)');
  await assert.rejects(prepareDemoDatabase(url), /no son de la demo/);
  assert.equal(await count(pool, 'clientes_reales'), 1);

  process.env['DEMO_MODE'] = 'false';
  await assert.rejects(prepareDemoDatabase(url), /DEMO_MODE/);
});
