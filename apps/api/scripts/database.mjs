import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import pg from 'pg';

const root = new URL('../../../', import.meta.url);
config({ path: fileURLToPath(new URL('.env', root)), quiet: true });
const operation = process.argv[2];
if (!['migrate', 'seed'].includes(operation)) {
  throw new Error('Uso: database.mjs migrate|seed');
}
if (!process.env.DATABASE_URL) {
  throw new Error('Define DATABASE_URL en el entorno o en .env de la raíz.');
}
if (operation === 'seed' && process.env.ALLOW_DEMO_SEED !== 'true') {
  throw new Error(
    'La semilla es solo para desarrollo. Define ALLOW_DEMO_SEED=true explícitamente.',
  );
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
  max: 1,
});
let client;
try {
  client = await pool.connect();
  // A session-level lock serializes migration runners from different terminals.
  await client.query('SELECT pg_advisory_lock($1)', [2701026]);
  if (operation === 'migrate') {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  const folder = new URL(operation === 'migrate' ? 'db/migrations/' : 'db/seeds/', root);
  const files = (await readdir(folder)).filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
  for (const name of files) {
    const sql = await readFile(new URL(name, folder), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (operation === 'migrate') {
      const previous = await client.query('SELECT checksum FROM schema_migrations WHERE name=$1', [
        name,
      ]);
      if (previous.rowCount) {
        if (previous.rows[0].checksum !== checksum)
          throw new Error(`Migración aplicada modificada: ${name}. Crea una migración nueva.`);
        console.log(`Sin cambios: ${name}`);
        continue;
      }
    }
    await client.query('BEGIN');
    try {
      await client.query(sql);
      if (operation === 'migrate')
        await client.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)', [
          name,
          checksum,
        ]);
      await client.query('COMMIT');
      console.log(`Aplicado: ${name}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
} finally {
  try {
    if (client) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [2701026]);
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}
