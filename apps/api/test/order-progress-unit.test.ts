import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { getOrder, listOrders } from '../src/orders.js';
import { lockKitchenQueue, notifyOrderProgress } from '../src/order-progress.js';
import type { Actor } from '../src/auth.js';

const now = new Date('2026-11-10T12:00:00.000Z');
const baseOrderRow = (id: string, status: string) => ({
  id,
  channel: 'whatsapp',
  external_order_id: null,
  conversation_id: '22222222-2222-4000-8000-000000000002',
  status,
  delivery_mode: 'retiro',
  delivery_address: null,
  notes: '',
  total_clp: 2800,
  version: 1,
  created_by: '33333333-3333-4000-8000-000000000003',
  confirmed_by: status === 'borrador' ? null : '33333333-3333-4000-8000-000000000003',
  estimated_minutes: 15,
  created_at: now,
  updated_at: now,
  confirmed_at: status === 'borrador' ? null : now,
  preparing_at: null,
  ready_at: null,
  dispatched_at: null,
  delivered_at: status === 'entregado' ? now : null,
  cancelled_at: null,
});

test('getOrder skips waitingQueueSql for non-confirmed orders and computes kitchenPosition only for confirmado', async () => {
  for (const status of ['borrador', 'entregado'] as const) {
    const queries: string[] = [];
    const client = {
      query: async (sql: string) => {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        queries.push(normalized);
        if (
          normalized.startsWith('SELECT * FROM orders WHERE id=$1') ||
          normalized.includes('FROM orders o LEFT JOIN')
        ) {
          return {
            rows: [baseOrderRow('11111111-1111-4000-8000-000000000001', status)],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    } as unknown as PoolClient;

    const order = await getOrder(client, '11111111-1111-4000-8000-000000000001');
    assert.equal(order.kitchenPosition, null);
    assert.ok(
      queries.every((q) => !q.includes('row_number()') && !q.includes('channel_events')),
      `getOrder(${status}) no debe ejecutar waitingQueueSql ni escanear channel_events.`,
    );
  }

  const confirmedQueries: string[] = [];
  const confirmedClient = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      confirmedQueries.push(normalized);
      if (normalized.startsWith('SELECT * FROM orders WHERE id=$1')) {
        return {
          rows: [baseOrderRow('11111111-1111-4000-8000-000000000002', 'confirmado')],
          rowCount: 1,
        };
      }
      if (normalized.includes('row_number()')) {
        return { rows: [{ position: 3 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;

  const confirmed = await getOrder(confirmedClient, '11111111-1111-4000-8000-000000000002');
  assert.equal(confirmed.kitchenPosition, 3);
  assert.ok(confirmedQueries.some((q) => q.includes('row_number()')));
});

test('listOrders skips waitingQueueSql when filtering by a non-confirmed status', async () => {
  const queries: string[] = [];
  const actor: Actor = {
    id: '33333333-3333-4000-8000-000000000003',
    username: 'att',
    displayName: 'Atención',
    role: 'atencion',
  };
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push(normalized);
      if (normalized.startsWith('SELECT') && normalized.includes('FROM orders')) {
        return {
          rows: [baseOrderRow('11111111-1111-4000-8000-000000000001', 'borrador')],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  } as unknown as PoolClient;
  const pool = { connect: async () => client } as unknown as Pool;

  const list = await listOrders(pool, actor, { status: 'borrador', limit: 20, offset: 0 });
  assert.equal(list.length, 1);
  assert.equal(list[0].kitchenPosition, null);
  assert.ok(
    queries.every((q) => !q.includes('row_number()')),
    'listOrders(borrador) no debe unir waitingQueueSql.',
  );
});

test('lockKitchenQueue partitions advisory locks between simulated and operational queues', async () => {
  const captured: Array<{ simulated: boolean; key: number }> = [];
  for (const isSimulated of [false, true]) {
    let lockKey = -1;
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        if (normalized.includes('FROM orders o WHERE o.id=$1')) {
          return { rows: [{ is_simulated: isSimulated }], rowCount: 1 };
        }
        if (normalized.startsWith('SELECT pg_advisory_xact_lock')) {
          const inlineMatch = normalized.match(/pg_advisory_xact_lock\((\d+)\)/);
          lockKey = inlineMatch ? Number(inlineMatch[1]) : Number(values[0]);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [{ id: 1 }], rowCount: 1 };
      },
    } as unknown as PoolClient;

    await (lockKitchenQueue as (c: PoolClient, orderId?: string) => Promise<unknown>)(
      client,
      isSimulated ? '11111111-1111-4000-8000-000000000010' : '11111111-1111-4000-8000-000000000011',
    );
    captured.push({ simulated: isSimulated, key: lockKey });
  }
  assert.notEqual(captured[0].key, -1);
  assert.notEqual(captured[1].key, -1);
  assert.notEqual(
    captured[0].key,
    captured[1].key,
    'Las colas operativa y simulada deben usar llaves de bloqueo consultivo distintas.',
  );
});

test('notifyOrderProgress locks orders ORDER BY id before conversations ORDER BY id without loop interleaving', async () => {
  const lockLog: string[] = [];
  const client = {
    query: async (sql: string) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('SELECT assistant_paused FROM app_settings')) {
        return { rows: [{ assistant_paused: false }], rowCount: 1 };
      }
      if (normalized.includes('LEFT JOIN') && normalized.includes('FROM orders o')) {
        return {
          rows: [
            {
              id: '00000000-0000-4000-8000-000000000002',
              status: 'confirmado',
              delivery_mode: 'retiro',
              conversation_id: 'aaaaaaaa-aaaa-4000-8000-000000000001',
              customer_notification_status: 'borrador',
              customer_notification_position: null,
              position: 2,
            },
            {
              id: '00000000-0000-4000-8000-000000000001',
              status: 'confirmado',
              delivery_mode: 'retiro',
              conversation_id: 'aaaaaaaa-aaaa-4000-8000-000000000002',
              customer_notification_status: 'borrador',
              customer_notification_position: null,
              position: 1,
            },
          ],
          rowCount: 2,
        };
      }
      if (normalized.includes('FROM orders') && normalized.includes('FOR UPDATE')) {
        lockLog.push('orders:' + normalized);
        return { rows: [], rowCount: 2 };
      }
      if (normalized.includes('FROM conversations') && normalized.includes('FOR UPDATE')) {
        lockLog.push('conversations:' + normalized);
        return {
          rows: [
            { id: 'aaaaaaaa-aaaa-4000-8000-000000000001', mode: 'automatic' },
            { id: 'aaaaaaaa-aaaa-4000-8000-000000000002', mode: 'automatic' },
          ],
          rowCount: 2,
        };
      }
      if (normalized.startsWith('UPDATE orders SET customer_notification_status')) {
        lockLog.push('update_order');
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  } as unknown as PoolClient;

  await notifyOrderProgress(client, '00000000-0000-4000-8000-000000000001');

  assert.ok(lockLog.length >= 2);
  assert.ok(
    lockLog[0].startsWith('orders:') && lockLog[0].includes('ORDER BY id FOR UPDATE'),
    'Debe bloquear primero todas las filas de orders en ORDER BY id FOR UPDATE.',
  );
  assert.ok(
    lockLog[1].startsWith('conversations:') && lockLog[1].includes('ORDER BY id FOR UPDATE'),
    'Debe bloquear conversations en ORDER BY id FOR UPDATE inmediatamente después de orders.',
  );
  assert.equal(
    lockLog.filter((entry) => entry.startsWith('conversations:')).length,
    1,
    'No debe adquirir bloqueos de conversations dentro del bucle por pedido.',
  );
});
