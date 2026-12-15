import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import pg from 'pg';
import type { ExternalOrderInput } from '@copiloto/contracts';
import { createApp } from '../src/app.js';
import { createAuth, hashPassword, type Actor } from '../src/auth.js';
import { readChannelConfig } from '../src/channels/config.js';
import { MarketplaceService } from '../src/marketplaces/service.js';
import {
  createMarketplaceTransport,
  readMarketplaceConfig,
  type MarketplaceTransport,
} from '../src/marketplaces/providers.js';

// Never fall back to DATABASE_URL: this suite injects crashes and expired leases.
// Its fixture rows have unique identities and are removed selectively afterward.
const databaseUrl = process.env['TEST_DATABASE_URL'];
test(
  'stage 2 durable recovery, provider authentication and bounded delivery',
  { skip: !databaseUrl, timeout: 40000 },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const run = randomUUID();
    const store = 'resilience-' + run;
    const peStore = 'pe-' + run;
    const userId = randomUUID();
    const attentionId = randomUUID();
    const productId = randomUUID();
    const password = 'Synthetic-resilience-' + run;
    const actor: Actor = {
      id: userId,
      username: 'resilience-' + run,
      displayName: 'Synthetic admin',
      role: 'admin',
    };
    const attention: Actor = {
      id: attentionId,
      username: 'attention-' + run,
      displayName: 'Synthetic attention',
      role: 'atencion',
    };
    const signingSecret = 'synthetic-webhook-secret';
    const config = readMarketplaceConfig({
      UBER_EATS_ENABLED: 'true',
      UBER_EATS_CLIENT_ID: 'fixture-client',
      UBER_EATS_CLIENT_SECRET: signingSecret,
      UBER_EATS_STORE_ID: store,
      PEDIDOSYA_ENABLED: 'true',
      PEDIDOSYA_USERNAME: 'fixture-client',
      PEDIDOSYA_PASSWORD: 'synthetic-password',
      PEDIDOSYA_WEBHOOK_SECRET: signingSecret,
      PEDIDOSYA_REMOTE_ID: peStore,
    });
    const calls: string[] = [];
    const snapshot = (id: string): ExternalOrderInput => ({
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
          externalProductId: 'fixture-burger',
          name: 'Synthetic burger',
          quantity: 1,
          unitAmount: 1000,
          lineAmount: 1000,
          notes: '',
          modifiers: [],
        },
      ],
      totalAmount: 1000,
      subtotalAmount: 1000,
      discountAmount: 0,
      charges: [],
      deliveryMode: 'retiro',
      notes: '',
    });
    const transport: MarketplaceTransport = {
      fetchOrder: async (_store, id) => {
        calls.push('fetch:' + id);
        return snapshot(id);
      },
      command: async (input) => {
        calls.push(input.action + ':' + input.orderId);
        return { providerReference: 'synthetic-receipt' };
      },
    };
    const service = new MarketplaceService(pool, { config, transport, workerEnabled: false });
    const app = createApp({
      pool,
      channels: { config: readChannelConfig({}) },
      marketplaces: { config, transport, workerEnabled: false },
    });
    let loseAcknowledgement = true;
    app.addHook('onSend', async (request, reply, payload) => {
      if (
        loseAcknowledgement &&
        request.url === '/webhooks/uber-eats' &&
        reply.statusCode === 200
      ) {
        loseAcknowledgement = false;
        // The handler's ingest transaction has committed; the client never gets its ACK.
        reply.raw.destroy();
      }
      return payload;
    });
    const find = async (id: string) =>
      (
        await pool.query(
          'SELECT * FROM marketplace_orders WHERE store_id=$1 AND external_order_id=$2',
          [store, id],
        )
      ).rows[0];
    const intake = async (id: string) => {
      const order = snapshot(id);
      const event = await service.ingest({
        channel: 'uber_eats',
        environment: 'sandbox',
        storeId: store,
        externalOrderId: id,
        externalEventId: id,
        occurredAt: order.occurredAt,
        kind: 'order',
        order,
      });
      await service.process(event.event.id);
      const row = await find(id);
      assert.equal(row.status, 'imported');
      assert.ok(row.order_id);
      return row;
    };
    t.after(async () => {
      try {
        await app.close();
        const rows = await pool.query(
          'SELECT id,order_id FROM marketplace_orders WHERE store_id=ANY($1::text[])',
          [[store, peStore]],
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
        await pool.query('DELETE FROM marketplace_events WHERE store_id=ANY($1::text[])', [
          [store, peStore],
        ]);
        await pool.query(
          'DELETE FROM marketplace_product_mappings WHERE store_id=ANY($1::text[])',
          [[store, peStore]],
        );
        await pool.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [
          [userId, attentionId],
        ]);
        await pool.query('DELETE FROM order_status_history WHERE order_id=ANY($1::uuid[])', [
          orderIds,
        ]);
        await pool.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orderIds]);
        await pool.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
        await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[userId, attentionId]]);
        await pool.query('DELETE FROM products WHERE id=$1', [productId]);
      } finally {
        await pool.end();
      }
    });
    const passwordHash = await hashPassword(password);
    for (const user of [actor, attention])
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [user.id, user.username, user.displayName, passwordHash, user.role],
      );
    await pool.query('INSERT INTO products(id,sku,name,price_clp) VALUES($1,$2,$3,1000)', [
      productId,
      'resilience-' + run,
      'Synthetic burger',
    ]);
    await service.map(actor, {
      channel: 'uber_eats',
      environment: 'sandbox',
      storeId: store,
      externalProductId: 'fixture-burger',
      kind: 'product',
      productId,
      asNote: false,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');

    await t.test(
      'commit before lost HTTP ACK survives restart and repeated webhook without a second draft',
      async () => {
        const body = JSON.stringify({
          event_id: 'lost-ack',
          event_type: 'orders.notification',
          event_time: 1793620800,
          meta: { user_id: store, resource_id: 'lost-ack-order' },
        });
        const headers = {
          'content-type': 'application/json',
          'x-uber-signature': createHmac('sha256', signingSecret).update(body).digest('hex'),
        };
        await assert.rejects(
          new Promise<void>((resolve, reject) => {
            const request = http.request(
              {
                hostname: '127.0.0.1',
                port: address.port,
                path: '/webhooks/uber-eats',
                method: 'POST',
                headers,
              },
              (response) => {
                response.resume();
                response.on('end', resolve);
                response.on('error', reject);
              },
            );
            request.on('error', reject);
            request.end(body);
          }),
          (error: unknown) => (error as { code?: string }).code === 'ECONNRESET',
        );
        const before = await pool.query(
          "SELECT id,status FROM marketplace_events WHERE store_id=$1 AND external_event_id='lost-ack'",
          [store],
        );
        assert.equal(before.rowCount, 1);
        assert.equal(before.rows[0].status, 'received');
        assert.equal(calls.length, 0);
        const replay = await app.inject({
          method: 'POST',
          url: '/webhooks/uber-eats',
          headers,
          payload: body,
        });
        assert.equal(replay.statusCode, 200);
        const restarted = new MarketplaceService(pool, { config, transport, workerEnabled: false });
        await restarted.process(before.rows[0].id);
        await restarted.process(before.rows[0].id);
        const after = await pool.query(
          "SELECT id FROM marketplace_events WHERE store_id=$1 AND external_event_id='lost-ack'",
          [store],
        );
        assert.deepEqual(after.rows, [{ id: before.rows[0].id }]);
        const row = await find('lost-ack-order');
        assert.equal(row.status, 'imported');
        assert.ok(row.order_id);
        const drafts = await pool.query('SELECT id FROM orders WHERE id=$1', [row.order_id]);
        assert.equal(drafts.rowCount, 1);
        assert.deepEqual(calls, ['fetch:lost-ack-order']);
      },
    );

    await t.test(
      'an expired processing lease is reclaimed once with a fresh token after restart',
      async () => {
        const order = snapshot('expired-lease');
        const token = randomUUID();
        const event = await service.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: order.externalOrderId,
          externalEventId: 'expired-lease',
          occurredAt: order.occurredAt,
          kind: 'order',
          order,
        });
        await pool.query(
          "UPDATE marketplace_events SET status='processing',processing_token=$2,attempts=1,lease_until=now()-interval '2 minutes' WHERE id=$1",
          [event.event.id, token],
        );
        const restarted = new MarketplaceService(pool, { config, transport, workerEnabled: false });
        await restarted.process(event.event.id);
        await restarted.process(event.event.id);
        const persisted = (
          await pool.query(
            'SELECT status,processing_token,attempts,lease_until FROM marketplace_events WHERE id=$1',
            [event.event.id],
          )
        ).rows[0];
        assert.equal(persisted.status, 'completed');
        assert.notEqual(persisted.processing_token, token);
        assert.equal(persisted.attempts, 2);
        assert.equal(persisted.lease_until, null);
        assert.ok((await find('expired-lease')).order_id);
      },
    );

    await t.test(
      'out of order cancellation remains a tombstone through newer detail and accepted status',
      async () => {
        const cancel = await service.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: 'cancel-before-detail',
          externalEventId: 'cancel-before-detail',
          occurredAt: '2026-11-02T12:02:00Z',
          kind: 'cancelled',
        });
        await service.process(cancel.event.id);
        const order = {
          ...snapshot('cancel-before-detail'),
          acceptanceStatus: 'accepted' as const,
          externalStatus: 'ACCEPTED',
          occurredAt: '2026-11-02T12:03:00Z',
        };
        const late = await service.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: order.externalOrderId,
          externalEventId: 'late-detail',
          occurredAt: order.occurredAt,
          kind: 'order',
          order,
        });
        await service.process(late.event.id);
        const status = await service.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: order.externalOrderId,
          externalEventId: 'late-status',
          occurredAt: '2026-11-02T12:04:00Z',
          kind: 'status',
          externalStatus: 'accepted',
        });
        await service.process(status.event.id);
        const row = await find(order.externalOrderId);
        assert.equal(row.status, 'cancelled');
        assert.equal(row.acceptance_status, 'cancelled');
        assert.equal(row.order_id, null);
        await assert.rejects(
          service.queueCommand(row.id, actor, {
            action: 'accept',
            idempotencyKey: randomUUID(),
            reason: '',
          }),
          { code: 'EXTERNAL_REVIEW_REQUIRED' },
        );
      },
    );

    await t.test(
      'sending interrupted by crash becomes uncertain; tick never resends and only admin can reconcile',
      async () => {
        const parent = await intake('interrupted-command');
        const command = await service.queueCommand(parent.id, actor, {
          action: 'accept',
          idempotencyKey: randomUUID(),
          reason: '',
        });
        await pool.query(
          "UPDATE marketplace_commands SET status='sending',attempts=1,updated_at=now()-interval '2 minutes' WHERE id=$1",
          [command.id],
        );
        const before = calls.length;
        const restarted = new MarketplaceService(pool, { config, transport, workerEnabled: false });
        await restarted.tick();
        await restarted.tick();
        const interrupted = (await restarted.commands(parent.id))[0];
        assert.equal(interrupted.status, 'uncertain');
        assert.equal(interrupted.lastError, 'DISPATCH_INTERRUPTED');
        assert.equal(interrupted.attempts, 1);
        assert.equal((await find('interrupted-command')).acceptance_status, 'uncertain');
        assert.equal(calls.length, before);
        await assert.rejects(restarted.dispatch(command.id), { code: 'DELIVERY_UNCERTAIN' });
        const login = createAuth(pool);
        const adminSession = await login.login(actor.username, password);
        const attentionSession = await login.login(attention.username, password);
        assert.ok(adminSession && attentionSession);
        const payload = {
          expectedAttempt: interrupted.attempts,
          acceptanceStatus: 'accepted',
          actionApplied: true,
          evidence: 'Synthetic provider receipt checked by fixture admin',
        };
        const forbidden = await app.inject({
          method: 'POST',
          url: '/marketplaces/commands/' + command.id + '/reconcile',
          headers: { authorization: 'Bearer ' + attentionSession.token },
          payload,
        });
        assert.equal(forbidden.statusCode, 403);
        const reconciled = await app.inject({
          method: 'POST',
          url: '/marketplaces/commands/' + command.id + '/reconcile',
          headers: { authorization: 'Bearer ' + adminSession.token },
          payload,
        });
        assert.equal(reconciled.statusCode, 200);
        assert.equal(reconciled.json().status, 'sent');
        assert.equal(calls.length, before);
        const audit = await pool.query(
          "SELECT actor_id FROM marketplace_audit WHERE marketplace_order_id=$1 AND action='staff_reconciled'",
          [parent.id],
        );
        assert.deepEqual(audit.rows, [{ actor_id: actor.id }]);
      },
    );

    await t.test('expired and not-yet-valid PedidosYa JWTs cannot persist an event', async () => {
      const jwt = (claims: object) => {
        const head = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString(
          'base64url',
        );
        const body = Buffer.from(JSON.stringify({ service: 'middleware', ...claims })).toString(
          'base64url',
        );
        return (
          head +
          '.' +
          body +
          '.' +
          createHmac('sha512', signingSecret)
            .update(head + '.' + body)
            .digest('base64url')
        );
      };
      const now = Math.floor(Date.now() / 1000);
      for (const claims of [{ exp: now - 60 }, { exp: now + 600, nbf: now + 300 }]) {
        const response = await app.inject({
          method: 'POST',
          url: '/webhooks/pedidosya/order/' + peStore,
          headers: { authorization: 'Bearer ' + jwt(claims) },
          payload: {},
        });
        assert.equal(response.statusCode, 401);
        assert.equal(response.json().code, 'INVALID_WEBHOOK_SIGNATURE');
      }
      const validAuthInvalidBody = await app.inject({
        method: 'POST',
        url: '/webhooks/pedidosya/order/' + peStore,
        headers: { authorization: 'Bearer ' + jwt({ exp: now + 600 }) },
        payload: {},
      });
      assert.equal(validAuthInvalidBody.statusCode, 400);
      const persisted = await pool.query('SELECT id FROM marketplace_events WHERE store_id=$1', [
        peStore,
      ]);
      assert.equal(persisted.rowCount, 0);
    });

    await t.test(
      'a stalled synthetic provider is aborted by the service deadline and stays uncertain after restart',
      { timeout: 16000 },
      async () => {
        const parent = await intake('provider-timeout');
        const command = await service.queueCommand(parent.id, actor, {
          action: 'accept',
          idempotencyKey: randomUUID(),
          reason: '',
        });
        let businessRequests = 0;
        let aborted = false;
        const fakeFetch = (async (url: string | URL | Request, options?: RequestInit) => {
          if (String(url).includes('/oauth/'))
            return new Response(
              JSON.stringify({
                access_token: 'synthetic-token',
                expires_in: 3600,
                token_type: 'Bearer',
              }),
              { status: 200 },
            );
          businessRequests++;
          return new Promise<Response>((_resolve, reject) => {
            const stop = () => {
              aborted = true;
              reject(new DOMException('Synthetic timeout', 'AbortError'));
            };
            if (options?.signal?.aborted) stop();
            else options?.signal?.addEventListener('abort', stop, { once: true });
          });
        }) as typeof fetch;
        const timedTransport = createMarketplaceTransport(config, fakeFetch);
        const timed = new MarketplaceService(pool, {
          config,
          transport: timedTransport,
          workerEnabled: false,
        });
        const started = Date.now();
        const result = await timed.dispatch(command.id);
        const duration = Date.now() - started;
        assert.equal(result.status, 'uncertain');
        assert.equal(aborted, true);
        assert.equal(businessRequests, 1);
        assert.ok(duration < 15000, 'The default provider deadline must bound a stalled delivery.');
        assert.equal((await find('provider-timeout')).acceptance_status, 'uncertain');
        const restarted = new MarketplaceService(pool, {
          config,
          transport: timedTransport,
          workerEnabled: false,
        });
        await restarted.tick();
        await assert.rejects(restarted.dispatch(command.id), { code: 'DELIVERY_UNCERTAIN' });
        assert.equal(businessRequests, 1);
        const cancelled = await restarted.ingest({
          channel: 'uber_eats',
          environment: 'sandbox',
          storeId: store,
          externalOrderId: 'provider-timeout',
          externalEventId: 'cancel-after-timeout',
          kind: 'cancelled',
          occurredAt: '2026-11-02T12:05:00Z',
        });
        await restarted.process(cancelled.event.id);
        await assert.rejects(
          restarted.reconcile(command.id, actor, {
            expectedAttempt: result.attempts,
            acceptanceStatus: 'accepted',
            actionApplied: true,
            evidence: 'Synthetic stale receipt must not revive a cancellation',
          }),
          { code: 'PROVIDER_CANCELLED' },
        );
      },
    );
  },
);
