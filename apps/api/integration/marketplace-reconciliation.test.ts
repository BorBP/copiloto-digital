import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import pg from 'pg';
import type { ExternalOrderInput } from '@copiloto/contracts';
import { createApp } from '../src/app.js';
import { hashPassword, type Actor } from '../src/auth.js';
import { readChannelConfig } from '../src/channels/config.js';
import { MarketplaceService } from '../src/marketplaces/service.js';
import {
  MarketplaceProviderError,
  readMarketplaceConfig,
  type MarketplaceTransport,
} from '../src/marketplaces/providers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
test(
  'marketplace reconciliation replays a lost acknowledgement per actor and send attempt',
  {
    skip: !databaseUrl && 'Define TEST_DATABASE_URL and apply migration 007 first.',
    timeout: 20000,
  },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const run = randomUUID();
    const store = 'reconciliation-' + run;
    const productId = randomUUID();
    const actors: Actor[] = [0, 1].map((index) => ({
      id: randomUUID(),
      username: 'reconcile-' + run + '-' + index,
      displayName: 'Synthetic reconciliation admin',
      role: 'admin',
    }));
    const actor = actors[0]!;
    const password = 'Synthetic-reconciliation-' + run;
    const config = readMarketplaceConfig({
      UBER_EATS_ENABLED: 'true',
      UBER_EATS_CLIENT_ID: 'fixture',
      UBER_EATS_CLIENT_SECRET: 'synthetic-secret',
      UBER_EATS_STORE_ID: store,
    });
    let providerCalls = 0;
    let loseAcknowledgement = false;
    let reconcilePath = '';
    const transport: MarketplaceTransport = {
      fetchOrder: async () => {
        throw new Error('This offline fixture embeds its snapshot.');
      },
      command: async () => {
        providerCalls++;
        throw new MarketplaceProviderError('NETWORK_FAILURE', 'Synthetic uncertain receipt', true);
      },
    };
    const service = new MarketplaceService(pool, { config, transport, workerEnabled: false });
    const app = createApp({
      pool,
      channels: { config: readChannelConfig({}) },
      marketplaces: { config, transport, workerEnabled: false },
    });
    app.addHook('onSend', async (request, reply, payload) => {
      if (loseAcknowledgement && request.url === reconcilePath && reply.statusCode === 200) {
        loseAcknowledgement = false;
        // The SQL transaction committed; the HTTP client cannot observe its ACK.
        reply.raw.destroy();
      }
      return payload;
    });
    t.after(async () => {
      try {
        await app.close();
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const saved = (
            await client.query('SELECT id,order_id FROM marketplace_orders WHERE store_id=$1', [
              store,
            ])
          ).rows;
          const marketIds = saved.map((row) => row.id);
          const orderIds = saved.map((row) => row.order_id).filter(Boolean);
          await client.query(
            'DELETE FROM marketplace_audit WHERE marketplace_order_id=ANY($1::uuid[])',
            [marketIds],
          );
          // Reconciliation receipts belong to their command and cascade here.
          await client.query(
            'DELETE FROM marketplace_commands WHERE marketplace_order_id=ANY($1::uuid[])',
            [marketIds],
          );
          await client.query('DELETE FROM marketplace_orders WHERE id=ANY($1::uuid[])', [
            marketIds,
          ]);
          await client.query('DELETE FROM marketplace_events WHERE store_id=$1', [store]);
          await client.query('DELETE FROM marketplace_product_mappings WHERE store_id=$1', [store]);
          await client.query('DELETE FROM order_status_history WHERE order_id=ANY($1::uuid[])', [
            orderIds,
          ]);
          await client.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM products WHERE id=$1', [productId]);
          await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [
            actors.map((value) => value.id),
          ]);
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

    const passwordHash = await hashPassword(password);
    const tokens: string[] = [];
    for (const value of actors) {
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [value.id, value.username, value.displayName, passwordHash, value.role],
      );
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username: value.username, password },
      });
      assert.equal(login.statusCode, 200);
      tokens.push(login.json().token);
    }
    const headers = (index = 0) => ({ authorization: 'Bearer ' + tokens[index] });
    await pool.query('INSERT INTO products(id,sku,name,price_clp) VALUES($1,$2,$3,1000)', [
      productId,
      'reconcile-' + run,
      'Producto sintético',
    ]);
    await service.map(actor, {
      channel: 'uber_eats',
      environment: 'sandbox',
      storeId: store,
      externalProductId: 'fixture-product',
      kind: 'product',
      productId,
      asNote: false,
    });
    const snapshot: ExternalOrderInput = {
      channel: 'uber_eats',
      storeId: store,
      externalOrderId: run,
      externalStatus: 'CREATED',
      acceptanceStatus: 'pending',
      occurredAt: '2026-11-02T12:00:00Z',
      currency: 'CLP',
      moneyScale: 1,
      totalAmount: 1000,
      deliveryMode: 'retiro',
      notes: '',
      charges: [],
      items: [
        {
          externalProductId: 'fixture-product',
          name: 'Producto sintético',
          quantity: 1,
          unitAmount: 1000,
          lineAmount: 1000,
          notes: '',
          modifiers: [],
        },
      ],
    };
    const event = await service.ingest({
      channel: 'uber_eats',
      environment: 'sandbox',
      storeId: store,
      externalOrderId: run,
      externalEventId: run,
      kind: 'order',
      occurredAt: snapshot.occurredAt,
      order: snapshot,
    });
    await service.process(event.event.id);
    const parent = (
      await pool.query('SELECT id FROM marketplace_orders WHERE store_id=$1', [store])
    ).rows[0];
    const command = await service.queueCommand(parent.id, actor, {
      action: 'accept',
      idempotencyKey: randomUUID(),
      reason: '',
    });
    const firstAttempt = await service.dispatch(command.id);
    assert.equal(firstAttempt.status, 'uncertain');
    assert.equal(firstAttempt.attempts, 1);
    assert.equal(providerCalls, 1);
    reconcilePath = '/marketplaces/commands/' + command.id + '/reconcile';
    const payload = {
      expectedAttempt: 1,
      acceptanceStatus: 'pending' as const,
      actionApplied: false,
      evidence: 'Synthetic provider inspection: first attempt was not applied.',
    };
    const current = async () =>
      (await service.commands(parent.id)).find((value) => value.id === command.id)!;
    const receipts = async () =>
      (
        await pool.query(
          'SELECT * FROM marketplace_reconciliations WHERE command_id=$1 ORDER BY attempt',
          [command.id],
        )
      ).rows;
    const audits = async () =>
      (
        await pool.query(
          "SELECT * FROM marketplace_audit WHERE marketplace_order_id=$1 AND action='staff_reconciled'",
          [parent.id],
        )
      ).rows;

    await t.test(
      'an explicit attempt is mandatory and a lost HTTP ACK leaves one durable receipt',
      async () => {
        const { acceptanceStatus, actionApplied, evidence } = payload;
        const withoutAttempt = { acceptanceStatus, actionApplied, evidence };
        const invalid = await app.inject({
          method: 'POST',
          url: reconcilePath,
          headers: headers(),
          payload: withoutAttempt,
        });
        assert.equal(invalid.statusCode, 422);
        await app.listen({ host: '127.0.0.1', port: 0 });
        const address = app.server.address();
        assert.ok(address && typeof address === 'object');
        loseAcknowledgement = true;
        await assert.rejects(
          new Promise<void>((resolve, reject) => {
            const request = http.request(
              {
                hostname: '127.0.0.1',
                port: address.port,
                path: reconcilePath,
                method: 'POST',
                headers: { ...headers(), 'content-type': 'application/json' },
              },
              (response) => {
                response.resume();
                response.on('end', resolve);
                response.on('error', reject);
              },
            );
            request.setTimeout(5000, () => request.destroy(new Error('Synthetic HTTP deadline')));
            request.on('error', reject);
            request.end(JSON.stringify(payload));
          }),
          (error: unknown) => (error as { code?: string }).code === 'ECONNRESET',
        );
        const saved = await receipts();
        assert.equal(saved.length, 1);
        assert.equal(saved[0].attempt, 1);
        assert.equal(saved[0].actor_id, actor.id);
        assert.equal(saved[0].response.status, 'failed');
        assert.equal((await audits()).length, 1);
        const replay = await app.inject({
          method: 'POST',
          url: reconcilePath,
          headers: headers(),
          payload,
        });
        assert.equal(replay.statusCode, 200);
        assert.deepEqual(replay.json(), saved[0].response);
        assert.equal((await receipts()).length, 1);
        assert.equal((await audits()).length, 1);
        assert.equal(providerCalls, 1);
      },
    );

    await t.test(
      'changed evidence or a different actor cannot contradict the registered reconciliation',
      async () => {
        for (const request of [
          {
            headers: headers(),
            payload: {
              ...payload,
              evidence: 'Different synthetic receipt contradicting the original request.',
            },
          },
          {
            headers: headers(),
            payload: { ...payload, acceptanceStatus: 'accepted', actionApplied: true },
          },
          { headers: headers(1), payload },
        ]) {
          const result = await app.inject({ method: 'POST', url: reconcilePath, ...request });
          assert.equal(result.statusCode, 409);
          assert.equal(result.json().code, 'RECONCILIATION_CONFLICT');
        }
        assert.equal((await current()).status, 'failed');
        assert.equal((await audits()).length, 1);
        const restarted = new MarketplaceService(pool, { config, transport, workerEnabled: false });
        const concurrent = await Promise.all([
          restarted.reconcile(command.id, actor, payload),
          restarted.reconcile(command.id, actor, payload),
        ]);
        assert.deepEqual(concurrent[0], concurrent[1]);
        assert.equal((await receipts()).length, 1);
        assert.equal(providerCalls, 1);
      },
    );

    await t.test(
      'a new send attempt requires fresh evidence while old retries return their original result',
      async () => {
        const secondAttempt = await service.dispatch(command.id);
        assert.equal(secondAttempt.status, 'uncertain');
        assert.equal(secondAttempt.attempts, 2);
        assert.equal(providerCalls, 2);
        const originalResponse = (await receipts())[0].response;
        assert.deepEqual(await service.reconcile(command.id, actor, payload), originalResponse);
        assert.equal((await current()).status, 'uncertain');
        assert.equal((await current()).attempts, 2);
        assert.equal(
          (
            await pool.query('SELECT acceptance_status FROM marketplace_orders WHERE id=$1', [
              parent.id,
            ])
          ).rows[0].acceptance_status,
          'uncertain',
        );
        await assert.rejects(
          service.reconcile(command.id, actor, { ...payload, expectedAttempt: 0 }),
          { code: 'COMMAND_ATTEMPT_CHANGED' },
        );
        const verified = {
          expectedAttempt: 2,
          acceptanceStatus: 'accepted' as const,
          actionApplied: true,
          evidence: 'Synthetic provider inspection: second attempt was accepted.',
        };
        const concurrent = await Promise.all([
          service.reconcile(command.id, actor, verified),
          service.reconcile(command.id, actor, verified),
        ]);
        assert.deepEqual(concurrent[0], concurrent[1]);
        assert.equal(concurrent[0].status, 'sent');
        assert.equal(concurrent[0].attempts, 2);
        assert.equal((await receipts()).length, 2);
        assert.equal((await audits()).length, 2);
        assert.equal(providerCalls, 2);
        assert.deepEqual(await service.reconcile(command.id, actor, payload), originalResponse);
        assert.equal((await current()).status, 'sent');
      },
    );
  },
);
