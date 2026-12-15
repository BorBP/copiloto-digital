import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  checkDatabaseReadiness,
  DatabaseReadinessError,
  expectedMigrations,
} from '../src/readiness.js';
import { createApp } from '../src/app.js';

test('readiness requires exact migration names/checksums and the singleton settings row', async () => {
  const migrations = await expectedMigrations();
  const fake = (rows: typeof migrations, settingsRows = 1) =>
    ({
      query: async (sql: string) => {
        if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (sql.includes('schema_migrations')) return { rows, rowCount: rows.length };
        return { rows: settingsRows ? [{ id: 1 }] : [], rowCount: settingsRows };
      },
    }) as unknown as Pool;
  await checkDatabaseReadiness(fake(migrations));
  await assert.rejects(checkDatabaseReadiness(fake([])), DatabaseReadinessError);
  await assert.rejects(
    checkDatabaseReadiness(
      fake(migrations.map((row, index) => (index ? row : { ...row, checksum: '0'.repeat(64) }))),
    ),
    DatabaseReadinessError,
  );
  await assert.rejects(
    checkDatabaseReadiness(
      fake([...migrations, { name: '999_future.sql', checksum: 'a'.repeat(64) }]),
    ),
    DatabaseReadinessError,
  );
  await assert.rejects(checkDatabaseReadiness(fake(migrations, 0)), DatabaseReadinessError);
});

test('schema readiness failures are actionable without exposing database internals', async (t) => {
  const app = createApp({
    checkDatabase: async () => {
      throw new DatabaseReadinessError();
    },
  });
  t.after(() => app.close());
  const response = await app.inject('/ready');
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), {
    status: 'not_ready',
    database: 'connected',
    schema: 'needs_migration',
  });
});
