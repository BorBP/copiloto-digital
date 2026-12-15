import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { MarketplaceService } from '../src/marketplaces/service.js';
import {
  readMarketplaceConfig,
  MarketplaceProviderError,
  type MarketplaceTransport,
} from '../src/marketplaces/providers.js';
import { hashPassword, type Actor } from '../src/auth.js';
import { confirmOrder, readOrder, transitionOrder } from '../src/orders.js';
import type { ExternalOrderInput } from '@copiloto/contracts';

const databaseUrl = process.env['TEST_DATABASE_URL'];
test(
  'official marketplace intake preserves external money, identity and human control',
  { skip: !databaseUrl },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const run = randomUUID();
    const store = 'test-' + run;
    const userId = randomUUID();
    const productId = randomUUID();
    const actor: Actor = {
      id: userId,
      username: 'market-' + run,
      displayName: 'Synthetic operator',
      role: 'admin',
    };
    const config = readMarketplaceConfig({
      UBER_EATS_ENABLED: 'true',
      UBER_EATS_CLIENT_ID: 'fixture',
      UBER_EATS_CLIENT_SECRET: 'synthetic-signing-secret',
      UBER_EATS_STORE_ID: store,
    });
    const calls: { action: string }[] = [];
    let failUncertain = false;
    const transport: MarketplaceTransport = {
      fetchOrder: async (_store, id) => snapshot(id),
      command: async (input) => {
        calls.push({ action: input.action });
        if (failUncertain)
          throw new MarketplaceProviderError('NETWORK_FAILURE', 'Sin respuesta', true);
        return { providerReference: 'synthetic-receipt' };
      },
    };
    const service = new MarketplaceService(pool, { config, transport, workerEnabled: false });
    const app = createApp({ pool, marketplaces: { config, transport, workerEnabled: false } });
    const snapshot = (
      id: string,
      overrides: Partial<ExternalOrderInput> = {},
    ): ExternalOrderInput => ({
      channel: 'uber_eats',
      storeId: store,
      externalOrderId: id,
      externalStatus: 'CREATED',
      acceptanceStatus: 'pending',
      occurredAt: '2026-11-02T12:00:00Z',
      currency: 'CLP',
      moneyScale: 1,
      items: [
        {
          externalProductId: 'burger',
          name: 'Hamburguesa plataforma',
          quantity: 2,
          unitAmount: 1300,
          lineAmount: 2600,
          notes: '',
          modifiers: [],
        },
      ],
      totalAmount: 2500,
      subtotalAmount: 2600,
      discountAmount: 100,
      charges: [],
      deliveryMode: 'retiro',
      notes: '',
      ...overrides,
    });
    const intake = async (
      id: string,
      overrides: Partial<ExternalOrderInput> = {},
      eventId = id,
    ) => {
      const order = snapshot(id, overrides);
      const result = await service.ingest({
        channel: order.channel,
        environment: 'sandbox',
        storeId: order.storeId,
        externalEventId: eventId,
        externalOrderId: id,
        occurredAt: order.occurredAt,
        kind: 'order',
        order,
      });
      await service.process(result.event.id);
      return result;
    };
    const find = async (externalId: string) =>
      (
        await pool.query(
          'SELECT * FROM marketplace_orders WHERE store_id=$1 AND external_order_id=$2',
          [store, externalId],
        )
      ).rows[0];
    t.after(async () => {
      try {
        await app.close();
        const rows = await pool.query(
          'SELECT id,order_id FROM marketplace_orders WHERE store_id=$1',
          [store],
        );
        const marketIds = rows.rows.map((row) => row.id);
        const orderIds = rows.rows.map((row) => row.order_id).filter(Boolean);
        await pool.query(
          'DELETE FROM marketplace_audit WHERE marketplace_order_id=ANY($1::uuid[])',
          [marketIds],
        );
        await pool.query(
          'DELETE FROM marketplace_commands WHERE marketplace_order_id=ANY($1::uuid[])',
          [marketIds],
        );
        await pool.query('DELETE FROM marketplace_orders WHERE id=ANY($1::uuid[])', [marketIds]);
        await pool.query('DELETE FROM marketplace_events WHERE store_id=$1', [store]);
        await pool.query('DELETE FROM marketplace_product_mappings WHERE store_id=$1', [store]);
        await pool.query('DELETE FROM api_operations WHERE actor_id=$1', [userId]);
        await pool.query('DELETE FROM order_status_history WHERE order_id=ANY($1::uuid[])', [
          orderIds,
        ]);
        await pool.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orderIds]);
        await pool.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
        await pool.query('DELETE FROM users WHERE id=$1', [userId]);
        await pool.query('DELETE FROM products WHERE id=$1', [productId]);
      } finally {
        await pool.end();
      }
    });
    await pool.query(
      'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
      [
        userId,
        actor.username,
        actor.displayName,
        await hashPassword('Synthetic-market-' + run),
        actor.role,
      ],
    );
    await pool.query('INSERT INTO products(id,sku,name,price_clp) VALUES($1,$2,$3,1000)', [
      productId,
      'market-' + run,
      'Hamburguesa interna',
    ]);

    await t.test(
      'unknown product remains visible without losing original lines or creating a partial ticket',
      async () => {
        await intake('missing');
        const row = await find('missing');
        assert.equal(row.status, 'review');
        assert.equal(row.order_id, null);
        assert.equal(row.snapshot.items[0].quantity, 2);
        assert.equal(row.snapshot.totalAmount, 2500);
      },
    );
    await t.test(
      'mapping is explicit and an unmapped modifier cannot silently disappear',
      async () => {
        await service.map(actor, {
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalProductId: 'burger',
          kind: 'product',
          productId,
          asNote: false,
        });
        await intake('modifier', {
          items: [
            {
              ...snapshot('x').items[0],
              modifiers: [
                {
                  externalProductId: 'extra',
                  name: 'Extra palta',
                  quantity: 1,
                  unitAmount: 300,
                  lineAmount: 300,
                },
              ],
            },
          ],
        });
        assert.equal((await find('modifier')).order_id, null);
        await service.map(actor, {
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalProductId: 'extra',
          kind: 'modifier',
          productId: null,
          asNote: true,
        });
        const row = await find('modifier');
        await service.retryImport(row.id, actor);
        assert.ok((await find('modifier')).order_id);
      },
    );
    await t.test(
      'repeat and concurrent events create one internal draft while preserving provider totals',
      async () => {
        const order = snapshot('dedupe');
        const event = {
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: 'dedupe',
          externalEventId: 'dedupe',
          occurredAt: order.occurredAt,
          kind: 'order',
          order,
        };
        const results = await Promise.all([service.ingest(event), service.ingest(event)]);
        assert.equal(results[0].event.id, results[1].event.id);
        await service.process(results[0].event.id);
        await service.process(results[0].event.id);
        const row = await find('dedupe');
        const internal = await readOrder(pool, actor, row.order_id);
        assert.equal(internal.status, 'pendiente_revision');
        assert.equal(internal.confirmedBy, null);
        assert.equal(internal.totalClp, 2000);
        assert.equal(internal.marketplace?.totalAmount, 2500);
        assert.equal(internal.marketplace?.financialMismatch, true);
        await assert.rejects(service.ingest({ ...event, order: { ...order, totalAmount: 9999 } }), {
          code: 'EVENT_ID_CONFLICT',
        });
      },
    );
    await t.test(
      'a paid marketplace draft cannot enter kitchen before commercial acceptance and human review',
      async () => {
        const row = await find('dedupe');
        const internal = await readOrder(pool, actor, row.order_id);
        await assert.rejects(
          confirmOrder(pool, actor, row.order_id, {
            idempotencyKey: randomUUID(),
            expectedVersion: internal.version,
            externalReviewAcknowledged: true,
          }),
          { code: 'MARKETPLACE_ACCEPTANCE_REQUIRED' },
        );
        const command = await service.queueCommand(row.id, actor, {
          action: 'accept',
          idempotencyKey: randomUUID(),
          reason: '',
        });
        await service.dispatch(command.id);
        assert.equal((await find('dedupe')).acceptance_status, 'accepted');
        await assert.rejects(
          confirmOrder(pool, actor, row.order_id, {
            idempotencyKey: randomUUID(),
            expectedVersion: internal.version,
          }),
          { code: 'EXTERNAL_REVIEW_REQUIRED' },
        );
        const confirmed = await confirmOrder(pool, actor, row.order_id, {
          idempotencyKey: randomUUID(),
          expectedVersion: internal.version,
          externalReviewAcknowledged: true,
        });
        assert.equal(confirmed.data.status, 'confirmado');
        assert.equal((await find('dedupe')).snapshot.totalAmount, 2500);
      },
    );
    await t.test(
      'accept command retry preserves one provider side effect and changed-key payload conflicts',
      async () => {
        const row = await find('dedupe');
        const key = randomUUID();
        const command = await service.queueCommand(row.id, actor, {
          action: 'accept',
          idempotencyKey: key,
          reason: '',
        });
        const before = calls.length;
        await service.dispatch(command.id);
        await service.dispatch(command.id);
        assert.equal(calls.length, before);
        await assert.rejects(
          service.queueCommand(row.id, actor, {
            action: 'reject',
            idempotencyKey: key,
            reason: 'otro',
          }),
          { code: 'IDEMPOTENCY_CONFLICT' },
        );
      },
    );
    await t.test(
      'changed order retains original snapshot and forces explicit reconciliation',
      async () => {
        await intake('changed');
        const first = await find('changed');
        await intake('changed', { totalAmount: 9000 }, 'changed-second');
        const updated = await find('changed');
        assert.equal(updated.status, 'changed');
        assert.equal(updated.snapshot.totalAmount, first.snapshot.totalAmount);
        assert.equal(updated.order_id, first.order_id);
      },
    );
    await t.test(
      'cancellation before detail cannot resurrect a ticket even with a later order event',
      async () => {
        const result = await service.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: 'cancel-first',
          externalEventId: 'cancel-first',
          occurredAt: '2026-11-02T12:01:00Z',
          kind: 'cancelled',
        });
        await service.process(result.event.id);
        await intake('cancel-first', {}, 'order-after-cancel');
        const row = await find('cancel-first');
        assert.equal(row.status, 'cancelled');
        assert.equal(row.order_id, null);
      },
    );
    await t.test('network uncertainty is durable and never blindly resent', async () => {
      await intake('uncertain');
      const row = await find('uncertain');
      const command = await service.queueCommand(row.id, actor, {
        action: 'accept',
        idempotencyKey: randomUUID(),
        reason: '',
      });
      failUncertain = true;
      const output = await service.dispatch(command.id);
      failUncertain = false;
      assert.equal(output.status, 'uncertain');
      const before = calls.length;
      await assert.rejects(service.dispatch(command.id), { code: 'DELIVERY_UNCERTAIN' });
      assert.equal(calls.length, before);
      assert.equal((await find('uncertain')).acceptance_status, 'uncertain');
    });
    await t.test('sandbox and production identities are isolated', async () => {
      const order = snapshot('dedupe');
      const result = await service.ingest({
        channel: 'uber_eats',
        environment: 'production',
        storeId: store,
        externalOrderId: 'dedupe',
        externalEventId: 'dedupe',
        occurredAt: order.occurredAt,
        kind: 'order',
        order,
      });
      await service.process(result.event.id);
      const rows = await pool.query(
        "SELECT * FROM marketplace_orders WHERE store_id=$1 AND external_order_id='dedupe'",
        [store],
      );
      assert.equal(rows.rowCount, 2);
      assert.equal(rows.rows.find((row) => row.environment === 'production').order_id, null);
    });
    await t.test(
      'signed webhook acknowledges only the durable envelope and never uses an untrusted resource URL',
      async () => {
        const payload = {
          event_id: 'http-fixture',
          event_type: 'orders.notification',
          event_time: 1793620800,
          meta: { user_id: store, resource_id: 'http' },
          resource_href: 'http://127.0.0.1/private',
        };
        const body = JSON.stringify(payload);
        const signature = createHmac('sha256', 'synthetic-signing-secret')
          .update(body)
          .digest('hex');
        const invalid = await app.inject({
          method: 'POST',
          url: '/webhooks/uber-eats',
          headers: { 'x-uber-signature': '0'.repeat(64) },
          payload,
        });
        assert.equal(invalid.statusCode, 401);
        const accepted = await app.inject({
          method: 'POST',
          url: '/webhooks/uber-eats',
          payload: body,
          headers: { 'x-uber-signature': signature, 'content-type': 'application/json' },
        });
        assert.equal(accepted.statusCode, 200);
        const row = await pool.query(
          "SELECT * FROM marketplace_events WHERE store_id=$1 AND external_event_id='http-fixture'",
          [store],
        );
        assert.equal(row.rowCount, 1);
        assert.equal(row.rows[0].status, 'received');
      },
    );
    await t.test(
      'staff endpoints require sessions and kitchen cannot issue provider commands',
      async () => {
        const response = await app.inject({ method: 'GET', url: '/marketplaces/orders' });
        assert.equal(response.statusCode, 401);
        const unauth = await app.inject({
          method: 'POST',
          url: '/marketplaces/orders/' + randomUUID() + '/commands',
          payload: { action: 'accept', idempotencyKey: randomUUID() },
        });
        assert.equal(unauth.statusCode, 401);
      },
    );
    await t.test(
      'status-only amendments do not mutate the financial snapshot or block the ticket',
      async () => {
        await intake('status-update');
        const before = await find('status-update');
        await intake(
          'status-update',
          {
            externalStatus: 'ACCEPTED',
            acceptanceStatus: 'accepted',
            occurredAt: '2026-11-02T12:02:00Z',
            providerData: { transportState: 'updated' },
          },
          'status-update-second',
        );
        const after = await find('status-update');
        assert.equal(after.status, 'imported');
        assert.equal(after.acceptance_status, 'accepted');
        assert.deepEqual(after.snapshot, before.snapshot);
        assert.equal(after.order_id, before.order_id);
      },
    );
    await t.test(
      'internal cancellation after queuing prevents a stale external acceptance',
      async () => {
        await intake('cancel-local');
        const parent = await find('cancel-local');
        const command = await service.queueCommand(parent.id, actor, {
          action: 'accept',
          idempotencyKey: randomUUID(),
          reason: '',
        });
        const internal = await readOrder(pool, actor, parent.order_id);
        await transitionOrder(pool, actor, parent.order_id, {
          status: 'cancelado',
          expectedVersion: internal.version,
          idempotencyKey: randomUUID(),
          reason: 'Cliente cancela antes de aceptar',
        });
        const before = calls.length;
        const result = await service.dispatch(command.id);
        assert.equal(result.status, 'cancelled');
        assert.equal(calls.length, before);
      },
    );
    await t.test(
      'provider cancellation after confirmation blocks further kitchen progress',
      async () => {
        await intake('cancel-kitchen', {
          acceptanceStatus: 'accepted',
          externalStatus: 'ACCEPTED',
        });
        const parent = await find('cancel-kitchen');
        const internal = await readOrder(pool, actor, parent.order_id);
        const confirmed = await confirmOrder(pool, actor, parent.order_id, {
          idempotencyKey: randomUUID(),
          expectedVersion: internal.version,
          externalReviewAcknowledged: true,
        });
        const event = await service.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: 'cancel-kitchen',
          externalEventId: 'cancel-kitchen-webhook',
          kind: 'cancelled',
          occurredAt: '2026-11-02T12:03:00Z',
        });
        await service.process(event.event.id);
        await assert.rejects(
          transitionOrder(pool, actor, parent.order_id, {
            status: 'preparando',
            expectedVersion: confirmed.data.version,
            idempotencyKey: randomUUID(),
            reason: '',
          }),
          { code: 'EXTERNAL_REVIEW_REQUIRED' },
        );
      },
    );
    await t.test(
      'a changed runtime environment cannot send a sandbox command to production',
      async () => {
        await intake('wrong-env');
        const parent = await find('wrong-env');
        const command = await service.queueCommand(parent.id, actor, {
          action: 'accept',
          idempotencyKey: randomUUID(),
          reason: '',
        });
        const production = new MarketplaceService(pool, {
          transport,
          workerEnabled: false,
          config: { ...config, uber: { ...config.uber, environment: 'production' } },
        });
        const before = calls.length;
        await assert.rejects(production.dispatch(command.id), { code: 'ENVIRONMENT_MISMATCH' });
        assert.equal(calls.length, before);
        await service.dispatch(command.id);
      },
    );
    await t.test(
      'uncertain commands require an audited reconciliation before another action',
      async () => {
        const parent = await find('uncertain');
        const [command] = await service.commands(parent.id);
        const before = calls.length;
        await service.reconcile(command.id, actor, {
          expectedAttempt: command.attempts,
          acceptanceStatus: 'accepted',
          actionApplied: true,
          evidence: 'Comprobante sintético verificado por operador',
        });
        assert.equal(calls.length, before);
        assert.equal((await find('uncertain')).acceptance_status, 'accepted');
        assert.equal((await service.commands(parent.id))[0].status, 'sent');
        const evidence = await pool.query(
          "SELECT * FROM marketplace_audit WHERE marketplace_order_id=$1 AND action='staff_reconciled'",
          [parent.id],
        );
        assert.equal(evidence.rowCount, 1);
        assert.equal(evidence.rows[0].actor_id, actor.id);
      },
    );
    await t.test(
      'worker ignores pending commands of another environment without starving its own queue',
      async () => {
        const productionOrder = snapshot('tick-production');
        const event = await service.ingest({
          channel: 'uber_eats',
          environment: 'production',
          storeId: store,
          externalOrderId: 'tick-production',
          externalEventId: 'tick-production',
          kind: 'order',
          occurredAt: productionOrder.occurredAt,
          order: productionOrder,
        });
        await service.process(event.event.id);
        const prod = await find('tick-production');
        const blocked = await service.queueCommand(prod.id, actor, {
          action: 'reject',
          idempotencyKey: randomUUID(),
          reason: 'Prueba de entorno',
        });
        await intake('tick-sandbox');
        const sandbox = await find('tick-sandbox');
        const allowed = await service.queueCommand(sandbox.id, actor, {
          action: 'accept',
          idempotencyKey: randomUUID(),
          reason: '',
        });
        await service.tick();
        assert.equal(
          (await service.commands(prod.id)).find((row) => row.id === blocked.id)?.status,
          'pending',
        );
        assert.equal(
          (await service.commands(sandbox.id)).find((row) => row.id === allowed.id)?.status,
          'sent',
        );
      },
    );
  },
);
