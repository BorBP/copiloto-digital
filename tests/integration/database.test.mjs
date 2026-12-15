import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

// Resolve pg from the API workspace, where it is declared, without relying on hoisting.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { Pool } = require('pg');

test(
  'database rejects duplicate external order identities',
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async () => {
    const pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 3000,
    });
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const result = await client.query(
        "SELECT name FROM schema_migrations WHERE name='001_initial.sql'",
      );
      assert.equal(
        result.rowCount,
        1,
        'Ejecuta las migraciones sobre TEST_DATABASE_URL antes de la prueba.',
      );
      const externalId = `integration-${randomUUID()}`;
      const insert = `INSERT INTO orders(channel,external_order_id,idempotency_key,delivery_mode)
      VALUES('pedidosya',$1,$2,'retiro')`;
      await client.query(insert, [externalId, randomUUID()]);
      await assert.rejects(client.query(insert, [externalId, randomUUID()]), { code: '23505' });
    } finally {
      if (client) {
        try {
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      }
      await pool.end();
    }
  },
);
