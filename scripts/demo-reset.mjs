import path from 'node:path';
import { createRequire } from 'node:module';
import { lstat, realpath, rm, mkdir, writeFile } from 'node:fs/promises';
import {
  root,
  loadDemoConfiguration,
  Pool,
  assertDemoMarker,
  resolveSimulatorBaseDir,
} from './demo-lib.mjs';

if (process.argv.slice(2).join(' ') !== '--confirm-demo-reset') {
  throw Error(
    'Uso: node scripts/demo-reset.mjs --confirm-demo-reset. Cierra antes las ventanas y API de demostración.',
  );
}
const config = await loadDemoConfiguration();
const pool = new Pool({ connectionString: config.DATABASE_URL, max: 1 });
const report = {
  kind: 'demo-clean-reset',
  generatedAt: new Date().toISOString(),
  database: 'copiloto_simulador_demo',
  accountsPreserved: true,
  operationalDatabaseTouched: false,
};

// Usar un cliente dedicado garantiza que BEGIN/COMMIT/ROLLBACK corran sobre la misma conexión.
const client = await pool.connect();
let inTransaction = false;
try {
  await assertDemoMarker(client);
  await client.query('BEGIN');
  inTransaction = true;
  const tables = (
    await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows.map((r) => r.tablename);
  const keep = new Set(['users', 'products', 'app_settings', 'schema_migrations']);
  const clear = tables.filter((t) => !keep.has(t));
  if (clear.some((t) => !/^[a-z_]+$/.test(t))) throw Error('Tabla no reconocida.');
  await client.query(
    'TRUNCATE TABLE ' + clear.map((t) => 'public."' + t + '"').join(',') + ' RESTART IDENTITY',
  );
  await client.query(
    "UPDATE products SET name=regexp_replace(name,'\\s*\\(demo\\)','','gi'),version=version+1,updated_at=now()",
  );
  await client.query(
    'UPDATE app_settings SET assistant_paused=false,estimated_minutes=NULL,version=version+1,updated_at=now()',
  );
  await client.query('COMMIT');
  inTransaction = false;
  report.clearedTables = clear;
  report.remaining = {};
  for (const table of clear) {
    report.remaining[table] = Number(
      (await client.query('SELECT count(*) FROM public."' + table + '"')).rows[0].count,
    );
  }
} catch (e) {
  if (inTransaction) await client.query('ROLLBACK').catch(() => {});
  throw e;
} finally {
  client.release();
  await pool.end();
}

// Limpia solo el archivo SQLite del perfil propio del simulador cuando existe en esta plataforma.
const simulatorBaseDir = resolveSimulatorBaseDir();
if (!simulatorBaseDir) {
  report.localMessages = 0;
  report.localProfileSkipped = true;
} else {
  const profile = path.join(simulatorBaseDir, 'SimuladorMensajeriaCopiloto');
  const file = path.join(profile, 'simulator.sqlite');
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink()) throw Error('Perfil SQLite enlazado: revisar manualmente.');
    const expected = path.join(
      await realpath(simulatorBaseDir),
      'SimuladorMensajeriaCopiloto',
      'simulator.sqlite',
    );
    if ((await realpath(file)).toLowerCase() !== expected.toLowerCase())
      throw Error('Perfil fuera del destino permitido.');
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(file);
    try {
      db.exec(
        'BEGIN; DELETE FROM messages; DELETE FROM chats; DELETE FROM meta; COMMIT; PRAGMA wal_checkpoint(TRUNCATE);',
      );
      report.localMessages = Number(
        db.prepare('SELECT count(*) AS count FROM messages').get().count,
      );
    } finally {
      db.close();
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    report.localMessages = 0;
  }
}

// Elimina únicamente el perfil temporal del escritorio de demostración dentro de este repositorio.
const desktopProfile = path.resolve(root, 'tmp/demo-desktop/profile');
try {
  const stat = await lstat(desktopProfile);
  const expected = path.join(await realpath(root), 'tmp', 'demo-desktop', 'profile');
  if (
    stat.isSymbolicLink() ||
    (await realpath(desktopProfile)).toLowerCase() !== expected.toLowerCase()
  ) {
    throw Error('Perfil desktop fuera del destino permitido.');
  }
  await rm(desktopProfile, { recursive: true, force: true });
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
report.desktopRecoveryCleared = true;
await mkdir(path.join(root, 'tmp'), { recursive: true });
await writeFile(
  path.join(root, 'tmp/demo-clean-reset.json'),
  JSON.stringify(report, null, 2) + '\n',
);
console.log(JSON.stringify(report));
