import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';
import { createPilotRun } from '../src/pilot.js';
import { pilotRunSchema } from '@copiloto/contracts';

test(
  'pilot evidence and metric scopes preserve measured, synthetic and unmeasured distinctions',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 5000,
    });
    const app = createApp({ pool });
    const run = randomUUID();
    const actors: string[] = [];
    const convs: string[] = [];
    const orders: string[] = [];
    const reports: string[] = [];
    const password = 'Synthetic-Pilot-' + run;
    const tokens = {} as Record<string, string>;
    const productId = randomUUID();
    t.after(async () => {
      try {
        await app.close();
        await pool.query('DELETE FROM pilot_runs WHERE id=ANY($1::uuid[])', [reports]);
        await pool.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [actors]);
        await pool.query('DELETE FROM order_status_history WHERE order_id=ANY($1::uuid[])', [
          orders,
        ]);
        await pool.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orders]);
        await pool.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orders]);
        await pool.query('DELETE FROM channel_events WHERE conversation_id=ANY($1::uuid[])', [
          convs,
        ]);
        await pool.query(
          'UPDATE messages SET first_useful_response_at=NULL,useful_response_message_id=NULL,useful_response_marked_by=NULL,useful_response_marked_at=NULL WHERE conversation_id=ANY($1::uuid[])',
          [convs],
        );
        await pool.query('DELETE FROM messages WHERE conversation_id=ANY($1::uuid[])', [convs]);
        await pool.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])', [convs]);
        await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [actors]);
        await pool.query('DELETE FROM products WHERE id=$1', [productId]);
      } finally {
        await pool.end();
      }
    });
    const headers = (role = 'atencion') => ({ authorization: 'Bearer ' + tokens[role] });
    for (const role of ['admin', 'atencion', 'cocina']) {
      const id = randomUUID();
      actors.push(id);
      const username = 'pilot-' + run + '-' + role;
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [id, username, 'Synthetic pilot', await hashPassword(password), role],
      );
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username, password },
      });
      assert.equal(login.statusCode, 200);
      tokens[role] = login.json().token;
    }
    await pool.query('INSERT INTO products(id,sku,name,price_clp) VALUES($1,$2,$3,1000)', [
      productId,
      'pilot-' + run,
      'Producto sintético',
    ]);
    const service = new ChannelService(pool, { config: readChannelConfig({}) });
    for (const mode of ['simulated', 'manual'] as const) {
      const event = await service.ingest({
        channel: 'whatsapp',
        mode,
        externalEventId: run + '-' + mode,
        externalCustomerId: 'pilot-' + run,
        occurredAt: '2032-01-01T12:00:00Z',
        text: 'Consulta sintética',
      });
      convs.push(event.event.conversationId);
      await pool.query("UPDATE messages SET received_at='2032-01-01T12:00:00Z' WHERE id=$1", [
        event.event.messageId,
      ]);
      await pool.query("UPDATE channel_events SET created_at='2032-01-01T12:00:00Z' WHERE id=$1", [
        event.event.id,
      ]);
      const order = await app.inject({
        method: 'POST',
        url: '/orders',
        headers: headers(),
        payload: {
          channel: 'whatsapp',
          conversationId: event.event.conversationId,
          idempotencyKey: randomUUID(),
          deliveryMode: 'retiro',
          items: [{ productId, quantity: 1 }],
        },
      });
      assert.equal(order.statusCode, 201);
      orders.push(order.json().id);
      await pool.query("UPDATE orders SET created_at='2032-01-01T12:00:00Z' WHERE id=$1", [
        order.json().id,
      ]);
    }
    const window = 'from=2032-01-01T00%3A00%3A00Z&to=2032-01-02T00%3A00%3A00Z';
    await t.test(
      'default operational scope excludes simulated source conversations and their linked manual drafts',
      async () => {
        const operational = await app.inject({ url: '/metrics?' + window, headers: headers() });
        assert.equal(operational.statusCode, 200);
        assert.equal(operational.json().scope, 'operational');
        assert.equal(operational.json().ordersTotal, 1);
        assert.equal(operational.json().messagesTotal, 1);
        const simulated = await app.inject({
          url: '/metrics?' + window + '&scope=simulated',
          headers: headers(),
        });
        assert.equal(simulated.json().ordersTotal, 1);
        assert.equal(simulated.json().messagesTotal, 1);
        const all = await app.inject({
          url: '/metrics?' + window + '&scope=all',
          headers: headers(),
        });
        assert.equal(all.json().ordersTotal, 2);
        assert.equal(all.json().assistant.receivedEvents, 2);
        assert.equal(all.json().usefulResponse.medianSeconds, null);
        assert.equal(
          (await app.inject({ url: '/metrics?scope=production-verified', headers: headers() }))
            .statusCode,
          422,
        );
      },
    );
    const sample = {
      idempotencyKey: randomUUID(),
      name: 'Synthetic comparative batch',
      context: 'synthetic',
      from: '2032-01-01T00:00:00Z',
      to: '2032-01-02T00:00:00Z',
      observed: {
        cases: 5,
        minutes: 10,
        queries: 2,
        autoResolvedQueries: 1,
        orders: 2,
        autoEnteredOrders: 1,
        casesWithErrors: 1,
      },
      baseline: { cases: 10, minutes: 30 },
      comparable: true,
      easeScores: [3, 5],
      cost: null,
      notes: 'No es un piloto de restaurante.',
    };
    let saved: Record<string, unknown> & {
      id: string;
      actorId: string;
      context: string;
      indicators: {
        independentlyVerified: boolean;
        time: { savedMinutesPerCase: number };
        cost: unknown;
      };
      metricsSnapshot: { scope: string; ordersTotal: number };
    };
    await t.test(
      'sample records operator provenance and immutable metric snapshot, idempotently',
      async () => {
        const first = await app.inject({
          method: 'POST',
          url: '/pilot-runs',
          headers: headers(),
          payload: sample,
        });
        assert.equal(first.statusCode, 201);
        saved = first.json();
        reports.push(saved.id);
        assert.equal(saved.actorId, actors[1]);
        assert.equal(saved.context, 'synthetic');
        assert.equal(saved.indicators.independentlyVerified, false);
        assert.equal(saved.indicators.time.savedMinutesPerCase, 1);
        assert.equal(saved.indicators.cost, null);
        assert.equal(saved.metricsSnapshot.scope, 'all');
        assert.equal(saved.metricsSnapshot.ordersTotal, 2);
        const replay = await app.inject({
          method: 'POST',
          url: '/pilot-runs',
          headers: headers(),
          payload: sample,
        });
        assert.equal(replay.statusCode, 200);
        assert.deepEqual(replay.json(), saved);
        const replayOnlyPool = {
          query: pool.query.bind(pool),
          connect: () => {
            throw new Error('Historical metric scan unavailable');
          },
        } as unknown as pg.Pool;
        const recovered = await createPilotRun(
          replayOnlyPool,
          { id: actors[1]!, role: 'atencion', username: 'synthetic', displayName: 'Synthetic' },
          pilotRunSchema.parse(sample),
        );
        assert.equal(recovered.replayed, true);
        assert.deepEqual(recovered.data, saved);
        const conflict = await app.inject({
          method: 'POST',
          url: '/pilot-runs',
          headers: headers(),
          payload: { ...sample, name: 'Changed' },
        });
        assert.equal(conflict.statusCode, 409);
      },
    );
    await t.test(
      'kitchen cannot inspect/record pilot data, spoof evaluator or alter a registered sample',
      async () => {
        assert.equal(
          (
            await app.inject({
              method: 'POST',
              url: '/pilot-runs',
              headers: headers('cocina'),
              payload: sample,
            })
          ).statusCode,
          403,
        );
        assert.equal(
          (await app.inject({ url: '/pilot-runs', headers: headers('cocina') })).statusCode,
          403,
        );
        assert.equal(
          (
            await app.inject({
              method: 'POST',
              url: '/pilot-runs',
              headers: headers(),
              payload: { ...sample, actorId: actors[0] },
            })
          ).statusCode,
          422,
        );
        assert.equal(
          (
            await app.inject({
              method: 'PATCH',
              url: '/pilot-runs/' + saved.id,
              headers: headers(),
              payload: { name: 'Alterado' },
            })
          ).statusCode,
          404,
        );
        const read = await app.inject({ url: '/pilot-runs/' + saved.id, headers: headers() });
        assert.deepEqual(read.json(), saved);
      },
    );
  },
);
