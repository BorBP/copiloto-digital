import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

export class DatabaseReadinessError extends Error {
  readonly code = 'SCHEMA_NOT_READY';
  constructor() {
    super('El esquema PostgreSQL no corresponde a esta versión.');
  }
}

type ExpectedMigration = { name: string; checksum: string };
// Cache en memoria por directorio para evitar releer y hashear las migraciones en cada sondeo /ready.
const migrationCache = new Map<string, Promise<ExpectedMigration[]>>();

export async function expectedMigrations(
  directory = new URL('../../../db/migrations/', import.meta.url),
): Promise<ExpectedMigration[]> {
  const key = directory.href;
  let pending = migrationCache.get(key);
  if (!pending) {
    pending = (async () => {
      const files = (await readdir(directory))
        .filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name))
        .sort();
      if (!files.length) throw new DatabaseReadinessError();
      return Promise.all(
        files.map(async (name) => ({
          name,
          checksum: createHash('sha256')
            .update(await readFile(new URL(name, directory)))
            .digest('hex'),
        })),
      );
    })();
    pending.catch(() => {
      migrationCache.delete(key);
    });
    migrationCache.set(key, pending);
  }
  return (await pending).map((item) => ({ ...item }));
}

// Verificar solo SELECT 1 no alcanza: API y base deben compartir exactamente las mismas migraciones y checksums.
export async function checkDatabaseReadiness(pool: Pick<Pool, 'query'>) {
  await pool.query('SELECT 1');
  const expected = await expectedMigrations();
  let rows: { name: string; checksum: string }[];
  try {
    const result = await pool.query<{ name: string; checksum: string }>(
      'SELECT name,checksum FROM schema_migrations ORDER BY name',
    );
    rows = result.rows;
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') throw new DatabaseReadinessError();
    throw error;
  }
  if (
    rows.length !== expected.length ||
    expected.some(
      (item) => !rows.some((row) => row.name === item.name && row.checksum === item.checksum),
    )
  ) {
    throw new DatabaseReadinessError();
  }
  const settings = await pool.query('SELECT id FROM app_settings WHERE id=1');
  if (settings.rowCount !== 1) throw new DatabaseReadinessError();
}
