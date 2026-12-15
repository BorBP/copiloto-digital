// Prepara la base descartable de la demo pública: cuentas ficticias y pedidos de ejemplo.
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { hashPassword } from '../dist/auth.js';
import { confirmOrder, createOrder, transitionOrder } from '../dist/orders.js';

if (process.env.DEMO_MODE !== 'true')
  throw new Error('Estos datos son solo para la demo pública. Define DEMO_MODE=true.');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const existing = await pool.query(
    'SELECT 1 FROM users WHERE active UNION ALL SELECT 1 FROM orders LIMIT 1',
  );
  if (existing.rowCount) throw new Error('La base ya tiene datos. La demo solo usa bases vacías.');

  const actors = {};
  for (const [role, displayName] of [
    ['admin', 'Administración · Demo'],
    ['atencion', 'Atención · Demo'],
    ['cocina', 'Cocina · Demo'],
  ]) {
    // Nadie conoce esta clave: la demo entra solo por /demo/login.
    const password = await hashPassword(randomBytes(32).toString('hex'));
    const { rows } = await pool.query(
      `INSERT INTO users(username,password_hash,display_name,role,active)
       VALUES($1,$2,$3,$4,true) RETURNING id,username,role`,
      [`demo_${role}`, password, displayName, role],
    );
    actors[role] = { ...rows[0], displayName };
  }

  const { rows: products } = await pool.query('SELECT id,sku FROM products');
  const product = (sku) => products.find((item) => item.sku === sku).id;
  const samples = [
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
  for (const sample of samples) {
    const { data: draft } = await createOrder(pool, actors.atencion, {
      channel: 'manual',
      idempotencyKey: randomUUID(),
      deliveryMode: 'retiro',
      items: sample.items.map(([sku, quantity]) => ({
        productId: product(sku),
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
      });
  }
} finally {
  await pool.end();
}
