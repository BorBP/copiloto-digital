import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { readChannelConfig } from '../src/channels/config.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const technicalId = '00000000-0000-4000-8000-000000000004';

// This acceptance run uses simulated sources and the real API/PostgreSQL rules.
// It never contacts a channel provider or evaluates a remote language model.
test(
  'ten simulated channel orders reach delivery only after human confirmation',
  {
    skip:
      !databaseUrl && 'Define TEST_DATABASE_URL and apply migration 004 before channel acceptance.',
  },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const app = createApp({ pool, logger: false, channels: { config: readChannelConfig({}) } });
    const run = randomUUID();
    const users: string[] = [];
    const products: string[] = [];
    const eventIds = new Set<string>();
    const conversationIds = new Set<string>();
    const orderIds = new Set<string>();
    const tokens = {} as Record<'atencion' | 'cocina', string>;
    const actorIds = {} as Record<'atencion' | 'cocina', string>;

    t.after(async () => {
      try {
        await app.close();
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const events = [...eventIds];
          const conversations = [...conversationIds];
          // Also find a draft if processing committed before an assertion failed.
          const saved = await client.query(
            `SELECT id FROM orders WHERE id=ANY($1::uuid[])
          OR idempotency_key=ANY($2::uuid[])
          OR id IN (SELECT order_id FROM channel_events WHERE id=ANY($2::uuid[]))`,
            [[...orderIds], events],
          );
          const orders = saved.rows.map((row) => row.id as string);
          await client.query('DELETE FROM outbound_messages WHERE event_id=ANY($1::uuid[])', [
            events,
          ]);
          await client.query('DELETE FROM llm_runs WHERE event_id=ANY($1::uuid[])', [events]);
          await client.query('DELETE FROM channel_events WHERE id=ANY($1::uuid[])', [events]);
          await client.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [users]);
          await client.query('DELETE FROM order_status_history WHERE order_id=ANY($1::uuid[])', [
            orders,
          ]);
          await client.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orders]);
          await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orders]);
          await client.query('DELETE FROM messages WHERE conversation_id=ANY($1::uuid[])', [
            conversations,
          ]);
          await client.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])', [conversations]);
          await client.query('DELETE FROM products WHERE id=ANY($1::uuid[])', [products]);
          await client.query('DELETE FROM auth_sessions WHERE user_id=ANY($1::uuid[])', [users]);
          await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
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

    assert.equal(
      (
        await pool.query(
          "SELECT name FROM schema_migrations WHERE name='004_channels_assistant.sql'",
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (await pool.query('SELECT active FROM users WHERE id=$1', [technicalId])).rows[0].active,
      false,
    );
    assert.equal(
      (await pool.query('SELECT assistant_paused FROM app_settings WHERE id=1')).rows[0]
        .assistant_paused,
      false,
      'Run acceptance in a dedicated test database with automation unpaused.',
    );

    const password = `Acceptance-${run}-only`;
    for (const role of ['atencion', 'cocina'] as const) {
      const id = randomUUID();
      const username = `accept-${run}-${role}`;
      users.push(id);
      actorIds[role] = id;
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [id, username, `Aceptación sintética ${role}`, await hashPassword(password), role],
      );
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username, password },
      });
      status(login, 200);
      tokens[role] = login.json().token;
    }
    for (const [index, price] of [2500, 1000].entries()) {
      const id = randomUUID();
      products.push(id);
      await pool.query(
        'INSERT INTO products(id,sku,name,price_clp,available) VALUES($1,$2,$3,$4,true)',
        [id, `accept-${run}-${index}`, `Producto de prueba canal ${run} ${index}`, price],
      );
    }
    const headers = (role: 'atencion' | 'cocina') => ({ authorization: `Bearer ${tokens[role]}` });
    const channels = ['whatsapp', 'pedidosya', 'uber_eats'] as const;
    const counts = { whatsapp: 0, pedidosya: 0, uber_eats: 0 };
    let humanTransitions = 0;
    let draftsWithoutAutomaticConfirmation = 0;

    for (let index = 0; index < 10; index++) {
      const channel = channels[index % channels.length]!;
      counts[channel]++;
      const input = {
        channel,
        mode: 'simulated',
        externalEventId: `accept-${run}-${index}`,
        externalCustomerId: `cliente-ficticio-${run}-${index}`,
        occurredAt: '2026-10-30T12:00:00.000Z',
        text: 'Pedido de muestra.',
        order: {
          externalOrderId: `order-${run}-${index}`,
          externalStatus: 'received',
          deliveryMode: 'retiro',
          items: [
            { productId: products[0]!, quantity: 2, notes: '' },
            { productId: products[1]!, quantity: 1, notes: '' },
          ],
          notes: `Aceptación sintética ${index + 1}; sin proveedor conectado.`,
        },
      };
      const accepted = await app.inject({
        method: 'POST',
        url: '/channels/simulate',
        headers: headers('atencion'),
        payload: input,
      });
      status(accepted, 202);
      const event = accepted.json().event;
      eventIds.add(event.id);
      conversationIds.add(event.conversationId);
      const processed = await app.inject({
        method: 'POST',
        url: `/channels/events/${event.id}/process`,
        headers: headers('atencion'),
        payload: {},
      });
      status(processed, 200);
      const result = processed.json();
      assert.equal(result.status, 'completed');
      assert.ok(result.orderId);
      const orderId = result.orderId as string;
      orderIds.add(orderId);
      const draftResponse = await app.inject({
        method: 'GET',
        url: `/orders/${orderId}`,
        headers: headers('atencion'),
      });
      status(draftResponse, 200);
      const draft = draftResponse.json();
      assert.equal(draft.status, 'borrador');
      assert.equal(draft.createdBy, technicalId);
      assert.equal(draft.confirmedBy, null);
      assert.equal(draft.confirmedAt, null);
      assert.equal(draft.totalClp, 6000);
      draftsWithoutAutomaticConfirmation++;
      assert.deepEqual(
        draft.items
          .map((item: { unitPriceClp: number }) => item.unitPriceClp)
          .sort((a: number, b: number) => a - b),
        [1000, 2500],
      );

      const duplicate = await app.inject({
        method: 'POST',
        url: '/channels/simulate',
        headers: headers('atencion'),
        payload: input,
      });
      status(duplicate, 202);
      assert.equal(duplicate.json().event.id, event.id);
      assert.equal(duplicate.json().replayed, true);
      const replay = await app.inject({
        method: 'POST',
        url: `/channels/events/${event.id}/process`,
        headers: headers('atencion'),
        payload: {},
      });
      status(replay, 200);
      assert.equal(replay.json().orderId, orderId);
      const kitchenBefore = await app.inject({
        method: 'GET',
        url: '/orders?limit=100',
        headers: headers('cocina'),
      });
      status(kitchenBefore, 200);
      assert.equal(
        kitchenBefore.json().some((item: { id: string }) => item.id === orderId),
        false,
      );
      const forbidden = await app.inject({
        method: 'POST',
        url: `/orders/${orderId}/confirm`,
        headers: headers('cocina'),
        payload: { expectedVersion: draft.version, idempotencyKey: randomUUID() },
      });
      status(forbidden, 403);

      const confirmedResponse = await app.inject({
        method: 'POST',
        url: `/orders/${orderId}/confirm`,
        headers: headers('atencion'),
        payload: {
          expectedVersion: draft.version,
          idempotencyKey: randomUUID(),
          estimatedMinutes: null,
        },
      });
      status(confirmedResponse, 200);
      let current = confirmedResponse.json();
      assert.equal(current.status, 'confirmado');
      assert.equal(current.confirmedBy, actorIds.atencion);
      humanTransitions++;
      const kitchenAfter = await app.inject({
        method: 'GET',
        url: '/orders?limit=100',
        headers: headers('cocina'),
      });
      status(kitchenAfter, 200);
      assert.equal(
        kitchenAfter.json().find((item: { id: string }) => item.id === orderId)?.status,
        'confirmado',
      );
      for (const next of ['preparando', 'listo', 'entregado'] as const) {
        const role = next === 'entregado' ? 'atencion' : 'cocina';
        const transition = await app.inject({
          method: 'PATCH',
          url: `/orders/${orderId}/status`,
          headers: headers(role),
          payload: { status: next, expectedVersion: current.version, idempotencyKey: randomUUID() },
        });
        status(transition, 200);
        current = transition.json();
        assert.equal(current.status, next);
        assert.equal(current.totalClp, 6000);
        humanTransitions++;
      }
      assert.equal(current.version, 5);
      const historyResponse = await app.inject({
        method: 'GET',
        url: `/orders/${orderId}/history`,
        headers: headers('atencion'),
      });
      status(historyResponse, 200);
      const history = historyResponse.json();
      assert.deepEqual(
        history.map((entry: { toStatus: string }) => entry.toStatus),
        ['borrador', 'confirmado', 'preparando', 'listo', 'entregado'],
      );
      assert.deepEqual(
        history.map((entry: { actorId: string }) => entry.actorId),
        [technicalId, actorIds.atencion, actorIds.cocina, actorIds.cocina, actorIds.atencion],
      );

      const outboxResponse = await app.inject({
        method: 'GET',
        url: `/conversations/${event.conversationId}/outbound`,
        headers: headers('atencion'),
      });
      status(outboxResponse, 200);
      const outbox = outboxResponse.json();
      assert.equal(outbox.length, 1);
      assert.equal(outbox[0].mode, 'simulated');
      assert.equal(outbox[0].status, 'pending');
      for (let retry = 0; retry < 2; retry++) {
        const delivery = await app.inject({
          method: 'POST',
          url: `/channels/outbound/${outbox[0].id}/dispatch`,
          headers: headers('atencion'),
          payload: {},
        });
        status(delivery, 200);
        assert.equal(delivery.json().status, 'simulated');
        assert.equal(delivery.json().attempts, 1);
      }
      const outgoing = await pool.query(
        'SELECT body FROM messages WHERE conversation_id=$1 AND external_message_id=$2',
        [event.conversationId, 'outbound:' + outbox[0].id],
      );
      assert.equal(outgoing.rowCount, 1);
      assert.match(outgoing.rows[0].body, /borrador para revisión/);
      assert.doesNotMatch(outgoing.rows[0].body, /\[SIMULACIÓN/);
      const progress = await pool.query(
        "SELECT body FROM messages WHERE conversation_id=$1 AND external_message_id LIKE 'outbound:order-status:%'",
        [event.conversationId],
      );
      assert.equal(progress.rowCount, channel === 'whatsapp' ? 4 : 0);
      assert.equal(
        (
          await pool.query('SELECT count(*)::int AS count FROM orders WHERE idempotency_key=$1', [
            event.id,
          ])
        ).rows[0].count,
        1,
      );
    }

    assert.deepEqual(counts, { whatsapp: 4, pedidosya: 3, uber_eats: 3 });
    assert.equal(eventIds.size, 10);
    assert.equal(orderIds.size, 10);
    assert.equal(draftsWithoutAutomaticConfirmation, 10);
    assert.equal(humanTransitions, 40);
    const saved = await pool.query(
      'SELECT status,total_clp,confirmed_by FROM orders WHERE id=ANY($1::uuid[])',
      [[...orderIds]],
    );
    assert.equal(saved.rowCount, 10);
    assert.ok(
      saved.rows.every(
        (row) =>
          row.status === 'entregado' &&
          Number(row.total_clp) === 6000 &&
          row.confirmed_by === actorIds.atencion,
      ),
    );
    assert.equal(
      (await pool.query('SELECT id FROM llm_runs WHERE event_id=ANY($1::uuid[])', [[...eventIds]]))
        .rowCount,
      0,
      'Structured marketplace/order events need no model call.',
    );
  },
);

function status(response: { statusCode: number; body: string }, expected: number) {
  assert.equal(
    response.statusCode,
    expected,
    `Expected HTTP ${expected}, received ${response.statusCode}: ${response.body}`,
  );
}
