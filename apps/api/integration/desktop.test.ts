import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { Api, ApiError, WriteQueue } from '../../desktop/src/api.ts';
import { editable, nextStatus } from '../../desktop/src/presentation.ts';
import type { Order, Session } from '../../desktop/src/types.ts';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
type Role = 'atencion' | 'cocina';
type SavedOrder = Order & {
  confirmedBy: string | null;
  preparingAt: string | null;
  readyAt: string | null;
  deliveredAt: string | null;
};

// Real HTTP completes before this controlled fault discards the first response.
// The next request still uses Api.request and reaches PostgreSQL through HTTP.
class LostFirstResponseApi extends Api {
  private discardNext = true;

  override async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const result = await super.request<T>(path, method, body);
    if (this.discardNext) {
      this.discardNext = false;
      throw new ApiError(0, 'NETWORK_ERROR', 'Pérdida simulada de respuesta después de guardar.');
    }
    return result;
  }
}

test('desktop Api and WriteQueue complete the human-confirmed kitchen workflow over real HTTP', {
  skip: !databaseUrl && 'Define TEST_DATABASE_URL and apply all migrations before running desktop integration.',
}, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  const app = createApp({ pool, logger: false });
  const userIds: string[] = [];
  const productIds: string[] = [];
  const actors = {} as Record<Role, string>;
  const tokens = {} as Record<Role, string>;
  const run = randomUUID();

  t.after(async () => {
    try {
      await app.close();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [userIds]);
        await client.query('DELETE FROM order_status_history WHERE order_id IN (SELECT id FROM orders WHERE created_by=ANY($1::uuid[]))', [userIds]);
        await client.query('DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE created_by=ANY($1::uuid[]))', [userIds]);
        await client.query('DELETE FROM orders WHERE created_by=ANY($1::uuid[])', [userIds]);
        await client.query('DELETE FROM products WHERE id=ANY($1::uuid[])', [productIds]);
        await client.query('DELETE FROM auth_sessions WHERE user_id=ANY($1::uuid[])', [userIds]);
        await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [userIds]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  });

  const migration = await pool.query("SELECT name FROM schema_migrations WHERE name='003_traceability.sql'");
  assert.equal(migration.rowCount, 1, 'Apply 003_traceability.sql to the explicit test database first.');
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const loginApi = new Api(base);
  const password = `Desktop-${run}-only`;

  for (const role of ['atencion', 'cocina'] as const) {
    const id = randomUUID();
    const username = `desktop-${run}-${role}`;
    userIds.push(id);
    actors[role] = id;
    await pool.query('INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
      [id, username, `Integración escritorio ${role}`, await hashPassword(password), role]);
    const session = await loginApi.request<Session>('/auth/login', 'POST', { username, password });
    assert.equal(session.user.id, id);
    assert.equal(session.user.role, role);
    tokens[role] = session.token;
  }

  for (const [index, price] of [1250, 750].entries()) {
    const id = randomUUID();
    productIds.push(id);
    await pool.query('INSERT INTO products(id,sku,name,price_clp,available) VALUES($1,$2,$3,$4,true)',
      [id, `desktop-${run}-${index}`, `Producto ficticio escritorio ${index}`, price]);
  }

  const attention = new Api(base, tokens.atencion);
  const kitchen = new Api(base, tokens.cocina);
  const queue = new WriteQueue();
  const draftBody = {
    channel: 'manual', idempotencyKey: randomUUID(), deliveryMode: 'retiro',
    items: [{ productId: productIds[0]!, quantity: 2, notes: 'Sin tomate' },
      { productId: productIds[1]!, quantity: 1 }],
    notes: 'Pedido ficticio del cliente de escritorio.',
  };
  const createWrite = { path: '/orders', method: 'POST' as const, body: draftBody };

  await assert.rejects(queue.run(new LostFirstResponseApi(base, tokens.atencion), createWrite),
    (error: unknown) => error instanceof ApiError && error.status === 0);
  assert.ok(queue.pending, 'The desktop must retain the unresolved write after losing the successful response.');
  assert.deepEqual(queue.pending, createWrite);
  const storedBeforeRetry = await pool.query('SELECT id FROM orders WHERE idempotency_key=$1', [draftBody.idempotencyKey]);
  assert.equal(storedBeforeRetry.rowCount, 1, 'The first HTTP request committed before the simulated response loss.');

  const draft = await queue.run<SavedOrder>(attention);
  assert.equal(queue.pending, null);
  assert.equal(draft.id, storedBeforeRetry.rows[0].id);
  assert.equal(draft.status, 'borrador');
  assert.equal(draft.totalClp, 3250, 'The desktop receives the total computed by the server from catalog prices.');
  assert.equal(editable(draft), true);
  assert.equal(draft.items.find((item) => item.productId === productIds[0])?.unitPriceClp, 1250);
  const storedAfterRetry = await pool.query('SELECT id FROM orders WHERE idempotency_key=$1', [draftBody.idempotencyKey]);
  assert.equal(storedAfterRetry.rowCount, 1);

  const edited = await queue.run<SavedOrder>(attention, {
    path: `/orders/${draft.id}`, method: 'PATCH', body: {
      expectedVersion: draft.version, deliveryMode: 'retiro', notes: 'Resumen revisado por atención.',
      items: [{ productId: productIds[0]!, quantity: 3, notes: 'Sin tomate' },
        { productId: productIds[1]!, quantity: 2 }],
    },
  });
  assert.equal(edited.totalClp, 5250);
  assert.equal(edited.version, draft.version + 1);
  assert.equal(edited.status, 'borrador');
  assert.equal(nextStatus(edited, 'cocina'), null);
  const kitchenBeforeConfirmation = await kitchen.list<Order>('/orders');
  assert.equal(kitchenBeforeConfirmation.some((order) => order.id === draft.id), false);
  await assert.rejects(kitchen.request(`/orders/${draft.id}`), forbidden);
  await assert.rejects(kitchen.request(`/orders/${draft.id}/confirm`, 'POST', {
    expectedVersion: edited.version, idempotencyKey: randomUUID(),
  }), forbidden);
  const paymentPath = `/orders/${draft.id}/payment`;
  await assert.rejects(kitchen.request(paymentPath, 'POST', { expectedVersion: edited.version, idempotencyKey: randomUUID() }), forbidden);
  await assert.rejects(attention.request(paymentPath, 'POST', { expectedVersion: edited.version, idempotencyKey: randomUUID() }),
    (error: unknown) => error instanceof ApiError && error.code === 'ORDER_NOT_READY_FOR_PAYMENT');

  const confirmed = await queue.run<SavedOrder>(attention, {
    path: `/orders/${draft.id}/confirm`, method: 'POST',
    body: { expectedVersion: edited.version, idempotencyKey: randomUUID(), estimatedMinutes: null },
  });
  assert.equal(confirmed.status, 'confirmado');
  assert.equal(confirmed.confirmedBy, actors.atencion);
  assert.equal(confirmed.totalClp, 5250);
  assert.ok(confirmed.confirmedAt && Number.isFinite(Date.parse(confirmed.confirmedAt)));
  assert.equal(editable(confirmed), false);
  const kitchenAfterConfirmation = await kitchen.list<Order>('/orders');
  assert.equal(kitchenAfterConfirmation.find((order) => order.id === draft.id)?.status, 'confirmado');

  const preparingStatus = nextStatus(confirmed, 'cocina');
  assert.equal(preparingStatus, 'preparando');
  const paymentInput = { expectedVersion: confirmed.version, idempotencyKey: randomUUID() };
  await assert.rejects(kitchen.request(paymentPath, 'POST', paymentInput), forbidden);
  await assert.rejects(kitchen.request(`/orders/${draft.id}/status`, 'PATCH', {
    status: preparingStatus, expectedVersion: confirmed.version, idempotencyKey: randomUUID(),
  }), (error: unknown) => error instanceof ApiError && error.code === 'PAYMENT_CONFIRMATION_REQUIRED');
  const [paid, retry] = await Promise.all([
    attention.request<SavedOrder>(paymentPath, 'POST', paymentInput),
    attention.request<SavedOrder>(paymentPath, 'POST', { ...paymentInput, idempotencyKey: randomUUID() }),
  ]);
  assert.equal(paid.status, 'confirmado');
  assert.equal(paid.version, confirmed.version + 1);
  assert.ok(paid.paymentConfirmation?.confirmedAt);
  assert.equal(paid.paymentConfirmation.confirmedBy, actors.atencion);
  assert.deepEqual(retry.paymentConfirmation, paid.paymentConfirmation);
  assert.deepEqual((await attention.request<SavedOrder>(paymentPath, 'POST', paymentInput)).paymentConfirmation, paid.paymentConfirmation);
  const preparing = await kitchen.request<SavedOrder>(`/orders/${draft.id}/status`, 'PATCH', {
    status: preparingStatus, expectedVersion: paid.version, idempotencyKey: randomUUID(),
  });
  assert.equal(preparing.status, 'preparando');
  assert.ok(preparing.preparingAt);
  const readyStatus = nextStatus(preparing, 'cocina');
  assert.equal(readyStatus, 'listo');
  const ready = await kitchen.request<SavedOrder>(`/orders/${draft.id}/status`, 'PATCH', {
    status: readyStatus, expectedVersion: preparing.version, idempotencyKey: randomUUID(),
  });
  assert.equal(ready.status, 'listo');
  assert.ok(ready.readyAt);
  assert.equal(nextStatus(ready, 'cocina'), null, 'The real desktop helper offers no delivery action to the kitchen.');
  await assert.rejects(kitchen.request(`/orders/${draft.id}/status`, 'PATCH', {
    status: 'entregado', expectedVersion: ready.version, idempotencyKey: randomUUID(),
  }), forbidden);

  const deliveredStatus = nextStatus(ready, 'atencion');
  assert.equal(deliveredStatus, 'entregado');
  const delivered = await queue.run<SavedOrder>(attention, {
    path: `/orders/${draft.id}/status`, method: 'PATCH', body: {
      status: deliveredStatus, expectedVersion: ready.version, idempotencyKey: randomUUID(),
    },
  });
  assert.equal(delivered.status, 'entregado');
  assert.ok(delivered.deliveredAt);
  assert.equal(delivered.version, 7);
  assert.deepEqual(delivered.paymentConfirmation, paid.paymentConfirmation);
  assert.equal(nextStatus(delivered, 'atencion'), null);
  const history = await attention.request<{ toStatus: string; actorId: string }[]>(`/orders/${draft.id}/history`);
  assert.deepEqual(history.map((change) => change.toStatus), ['borrador', 'confirmado', 'preparando', 'listo', 'entregado']);
  assert.equal(history.find((change) => change.toStatus === 'confirmado')?.actorId, actors.atencion);
  assert.equal(history.find((change) => change.toStatus === 'preparando')?.actorId, actors.cocina);
  const stored = await pool.query('SELECT status,total_clp,version FROM orders WHERE id=$1', [draft.id]);
  assert.equal(stored.rows[0].status, 'entregado');
  assert.equal(Number(stored.rows[0].total_clp), 5250);
  assert.equal(stored.rows[0].version, 7);
});

function forbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'FORBIDDEN';
}
