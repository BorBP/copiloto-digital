import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { getMetrics } from '../src/measurements.js';

test('getMetrics scopes conversationsAwaitingHuman, unifies simulated predicate and exposes SLA medians and GMV', async () => {
  const queries: Array<{ sql: string; values: unknown[] | undefined }> = [];
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      const q = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: q, values });
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK' || q.startsWith('SET ')) {
        return { rows: [], rowCount: 0 };
      }
      if (q.includes('GROUP BY status ORDER BY status')) {
        return {
          rows: [
            { status: 'cancelado', count: 1 },
            { status: 'entregado', count: 3 },
          ],
          rowCount: 2,
        };
      }
      if (q.includes('delivered_revenue_clp')) {
        return {
          rows: [
            {
              total_orders: 4,
              cancelled_orders: 1,
              delivered_orders: 3,
              delivered_revenue_clp: '34500',
              kitchen_wait_samples: 3,
              kitchen_wait_median_seconds: '120',
              prep_samples: 3,
              prep_median_seconds: '480',
              delivery_samples: 2,
              delivery_median_seconds: '900',
            },
          ],
          rowCount: 1,
        };
      }
      if (q.includes('FROM messages m') && q.includes('AS total')) {
        return { rows: [{ total: 12 }], rowCount: 1 };
      }
      if (q.includes('FROM conversations') && q.includes("mode='human'")) {
        return { rows: [{ count: 2 }], rowCount: 1 };
      }
      if (q.includes('first_useful_response_at')) {
        return {
          rows: [{ inbound: 5, samples: 4, median_seconds: '25', percent_under_60: '75' }],
          rowCount: 1,
        };
      }
      if (q.includes('FROM marketplace_orders')) {
        return {
          rows: [{ total: 1, imported: 1, review: 0, cancelled: 0, production: 1, sandbox: 0 }],
          rowCount: 1,
        };
      }
      if (q.includes('FROM channel_events e')) {
        return {
          rows: [
            {
              received: 5,
              human: 1,
              failed: 0,
              prepared: 4,
              simulated: 0,
              accepted: 4,
              delivered: 3,
              read: 2,
            },
          ],
          rowCount: 1,
        };
      }
      throw new Error('Consulta no simulada en metrics-analytics.test: ' + q);
    },
    release: () => {},
  } as unknown as PoolClient;
  const pool = { connect: async () => client } as unknown as Pool;

  const result = (await getMetrics(pool, { scope: 'operational' })) as Record<string, unknown>;

  // Verifica que conversationsAwaitingHuman filtre por scope y use predicado simulado unificado.
  const queueQuery = queries.find(
    (entry) => entry.sql.includes('FROM conversations') && entry.sql.includes("mode='human'"),
  );
  assert.ok(queueQuery, 'Debe consultar conversations en modo humano.');
  assert.ok(
    queueQuery.sql.includes("mode<>'simulated'") && queueQuery.values?.includes('operational'),
    'conversationsAwaitingHuman debe respetar scope con el predicado unificado de simulación.',
  );

  // Verifica que messageScope también use NOT EXISTS(... mode<>'simulated').
  const msgQuery = queries.find(
    (entry) => entry.sql.includes('FROM messages m') && entry.sql.includes('AS total'),
  );
  assert.ok(
    msgQuery?.sql.includes("mode<>'simulated'"),
    'messageScope debe excluir conversaciones mixtas como en conversations.ts.',
  );

  // Verifica métricas analíticas nuevas y retrocompatibilidad.
  assert.equal(result.ordersTotal, 4);
  assert.equal(result.conversationsAwaitingHuman, 2);
  assert.equal(result.deliveredRevenueClp, 34500);
  assert.equal(result.cancellationRate, 0.25);
  assert.deepEqual(result.orderSla, {
    kitchenWaitSeconds: { median: 120, samples: 3 },
    prepSeconds: { median: 480, samples: 3 },
    deliverySeconds: { median: 900, samples: 2 },
  });
});
