import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword, type Actor } from './auth.js';
import { confirmOrder, createOrder, transitionOrder } from './orders.js';
import { checkDatabaseReadiness } from './readiness.js';

const MARKER = 'Copiloto Digital: public demo v1';
const LOCK = 2701034;
// La página se pausa a los 15 minutos: tras 20 sin ingresos ya no queda nadie usándola.
const IDLE_MINUTES = 20;

const sampleOrders: { items: [string, number][]; notes: string; upTo?: string }[] = [
  {
    items: [
      ['DEMO-COMPLETO', 2],
      ['DEMO-BEBIDA', 2],
    ],
    notes: 'Uno sin tomate',
  },
  {
    items: [
      ['DEMO-HR-POLLO', 3],
      ['DEMO-SALSA', 1],
    ],
    notes: '',
    upTo: 'confirmado',
  },
  {
    items: [
      ['DEMO-SANDWICH', 1],
      ['DEMO-PAPAS', 1],
    ],
    notes: 'Sin mayonesa',
    upTo: 'preparando',
  },
];

/** Solo acepta una base vacía o una que esta misma demo haya marcado antes. */
async function assertDemoDatabase(client: pg.PoolClient): Promise<void> {
  const { rows } = await client.query<{ marker: string | null; tables: number; name: string }>(
    `SELECT current_database() AS name,
       shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') AS marker,
       (SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS tables`,
  );
  const { marker, tables, name } = rows[0]!;
  if (marker === MARKER) return;
  if (tables > 0)
    throw new Error('La base tiene datos que no son de la demo. No se modificará nada.');
  await client.query(
    `COMMENT ON DATABASE ${pg.escapeIdentifier(name)} IS ${pg.escapeLiteral(MARKER)}`,
  );
}

async function needsReset(pool: pg.Pool): Promise<boolean> {
  try {
    await checkDatabaseReadiness(pool);
  } catch {
    return true;
  }
  // El comentario del esquema guarda cuándo terminó la última preparación completa.
  const { rows } = await pool.query<{ recent: boolean }>(
    `WITH prepared AS (
       SELECT obj_description('public'::regnamespace,'pg_namespace')::timestamptz AS at
     ) SELECT at IS NOT NULL
         AND GREATEST(at,(SELECT max(created_at) FROM auth_sessions))
           > now()-make_interval(mins => $1) AS recent
       FROM prepared`,
    [IDLE_MINUTES],
  );
  return !rows[0]!.recent;
}

function runDatabaseScript(operation: 'migrate' | 'seed', connectionString: string): void {
  const script = fileURLToPath(new URL('../scripts/database.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, operation], {
    env: { ...process.env, DATABASE_URL: connectionString, ALLOW_DEMO_SEED: 'true' },
    encoding: 'utf8',
    timeout: 60000,
  });
  // No se incluye la salida: podría contener datos de la conexión.
  if (result.status !== 0) throw new Error(`Falló la operación ${operation} de la demo.`);
}

async function addSampleData(pool: pg.Pool): Promise<void> {
  const actors = {} as Record<Actor['role'], Actor>;
  for (const [role, displayName] of [
    ['admin', 'Administración · Demo'],
    ['atencion', 'Atención · Demo'],
    ['cocina', 'Cocina · Demo'],
  ] as const) {
    const username = `demo_${role}`;
    // Nadie conoce esta clave: la demo entra solo por /demo/login.
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users(username,password_hash,display_name,role,active)
       VALUES($1,$2,$3,$4,true) RETURNING id`,
      [username, await hashPassword(randomBytes(32).toString('hex')), displayName, role],
    );
    actors[role] = { id: rows[0]!.id, username, displayName, role };
  }

  const { rows: products } = await pool.query<{ id: string; sku: string }>(
    'SELECT id,sku FROM products',
  );
  const productId = (sku: string) => products.find((item) => item.sku === sku)!.id;
  for (const sample of sampleOrders) {
    const { data: draft } = await createOrder(pool, actors.atencion, {
      channel: 'manual',
      idempotencyKey: randomUUID(),
      deliveryMode: 'retiro',
      items: sample.items.map(([sku, quantity]) => ({
        productId: productId(sku),
        quantity,
        notes: '',
      })),
      notes: sample.notes,
    });
    if (!sample.upTo) continue;
    const { data: confirmed } = await confirmOrder(pool, actors.atencion, draft.id, {
      expectedVersion: draft.version,
      idempotencyKey: randomUUID(),
    });
    if (sample.upTo === 'preparando')
      await transitionOrder(pool, actors.cocina, draft.id, {
        status: 'preparando',
        expectedVersion: confirmed.version,
        idempotencyKey: randomUUID(),
        reason: '',
      });
  }
}

/**
 * Deja lista la base compartida de la demo pública y la devuelve a sus datos iniciales
 * cuando nadie la está usando. Necesita una conexión directa, sin pgbouncer, por el candado
 * de sesión que evita que dos instancias la preparen a la vez.
 */
export async function prepareDemoDatabase(connectionString: string): Promise<boolean> {
  if (process.env['DEMO_MODE'] !== 'true')
    throw new Error('Esta operación borra datos: solo existe con DEMO_MODE=true.');
  const pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 10000 });
  try {
    const client = await pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [LOCK]);
      await assertDemoDatabase(client);
      if (!(await needsReset(pool))) return false;
      await client.query('DROP SCHEMA public CASCADE');
      await client.query('CREATE SCHEMA public');
      runDatabaseScript('migrate', connectionString);
      runDatabaseScript('seed', connectionString);
      await addSampleData(pool);
      const { rows } = await client.query<{ now: string }>('SELECT now()::text AS now');
      await client.query(`COMMENT ON SCHEMA public IS ${pg.escapeLiteral(rows[0]!.now)}`);
      return true;
    } finally {
      // Liberar y devolver la conexión permite que pool.end() espere su cierre ordenado.
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK]).finally(() => client.release());
    }
  } finally {
    await pool.end();
  }
}
