import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { readChannelConfig } from '../src/channels/config.js';
import { readMarketplaceConfig } from '../src/marketplaces/config.js';

test(
  'business attack payloads preserve SQL data boundaries, strict fields and kitchen permissions',
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async (t) => {
    const administrative = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 5000,
    });
    const database = 'copiloto_securitydata_' + randomUUID().replaceAll('-', '');
    const databaseUrl = new URL(process.env.TEST_DATABASE_URL!);
    databaseUrl.pathname = '/' + database;
    let created = false,
      pool: pg.Pool | undefined,
      app: ReturnType<typeof createApp> | undefined;
    try {
      await administrative.query(`CREATE DATABASE "${database}"`);
      created = true;
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../scripts/database.mjs', import.meta.url)), 'migrate'],
        {
          env: { ...process.env, DATABASE_URL: databaseUrl.href },
          windowsHide: true,
          stdio: 'pipe',
        },
      );
      pool = new pg.Pool({ connectionString: databaseUrl.href });
      app = createApp({
        pool,
        channels: { config: readChannelConfig({}) },
        marketplaces: { config: readMarketplaceConfig({}), workerEnabled: false },
      });
      const password = 'Synthetic-security-data-' + randomUUID(),
        passwordHash = await hashPassword(password);
      const tokens = {} as Record<string, string>;
      const actorIds = {} as Record<string, string>;
      for (const role of ['admin', 'atencion', 'cocina']) {
        const id = randomUUID(),
          username = 'security-' + role;
        actorIds[role] = id;
        await pool.query(
          'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
          [id, username, 'Synthetic security ' + role, passwordHash, role],
        );
        const response = await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { username, password },
        });
        assert.equal(response.statusCode, 200);
        tokens[role] = response.json().token;
      }
      const headers = (role = 'atencion') => ({ authorization: 'Bearer ' + tokens[role] });
      const originalUserCount = (await pool.query('SELECT count(*)::int AS count FROM users'))
        .rows[0].count;
      const attack = "'); DROP TABLE products CASCADE; SELECT pg_sleep(10);--";
      const product = await app.inject({
        method: 'POST',
        url: '/products',
        headers: headers('admin'),
        payload: { sku: 'SECURITY-FIXTURE', name: attack, priceClp: 1000, available: true },
      });
      assert.equal(product.statusCode, 201);
      const productId = product.json().id;
      const conversation = await app.inject({
        method: 'POST',
        url: '/conversations',
        headers: headers(),
        payload: { channel: 'manual', externalCustomerId: attack },
      });
      assert.equal(conversation.statusCode, 201);
      const conversationId = conversation.json().id;
      const draft = {
        idempotencyKey: randomUUID(),
        channel: 'manual',
        deliveryMode: 'retiro',
        items: [{ productId, quantity: 1 }],
        notes: attack,
      };
      const order = await app.inject({
        method: 'POST',
        url: '/orders',
        headers: headers(),
        payload: draft,
      });
      assert.equal(order.statusCode, 201);
      const orderId = order.json().id;

      await t.test(
        'SQL metacharacters remain literal data in catalog, conversations, messages and order notes',
        async () => {
          const products = await app!.inject({ url: '/products', headers: headers() });
          assert.equal(products.json()[0].name, attack);
          const conversations = await app!.inject({ url: '/conversations', headers: headers() });
          assert.equal(conversations.json()[0].externalCustomerId, attack);
          const message = await app!.inject({
            method: 'POST',
            url: `/conversations/${conversationId}/messages`,
            headers: headers(),
            payload: { externalMessageId: 'security-message', body: attack },
          });
          assert.equal(message.statusCode, 201);
          assert.equal(message.json().body, attack);
          const saved = await app!.inject({ url: '/orders/' + orderId, headers: headers() });
          assert.equal(saved.json().notes, attack);
          assert.equal(saved.json().items[0].productName, attack);
          assert.equal(
            (await pool!.query('SELECT count(*)::int AS count FROM products')).rows[0].count,
            1,
          );
          assert.equal((await app!.inject({ url: '/ready' })).statusCode, 200);
        },
      );
      await t.test(
        'identifier, filter and pagination injection payloads cannot reach a wider SQL result',
        async () => {
          const query = new URLSearchParams({ status: "borrador' OR '1'='1" });
          for (const url of [
            '/orders/' + encodeURIComponent("x' OR '1'='1"),
            '/orders?' + query,
            '/orders?limit=10%3BDROP%20TABLE%20users',
            '/metrics?from=SELECT%20pg_sleep(10)',
          ]) {
            const response = await app!.inject({ url, headers: headers() });
            assert.equal(response.statusCode, 422);
          }
          assert.equal(
            (await pool!.query('SELECT count(*)::int AS count FROM users')).rows[0].count,
            originalUserCount,
          );
        },
      );
      await t.test(
        'mass assignment cannot override money, confirmation or caller identity',
        async () => {
          for (const extra of [
            { totalClp: 1 },
            { status: 'confirmado' },
            { createdBy: actorIds.admin },
            { confirmedBy: actorIds.admin },
            { role: 'admin' },
          ]) {
            const response = await app!.inject({
              method: 'POST',
              url: '/orders',
              headers: headers(),
              payload: { ...draft, idempotencyKey: randomUUID(), ...extra },
            });
            assert.equal(response.statusCode, 422);
          }
          const saved = await app!.inject({ url: '/orders/' + orderId, headers: headers() });
          assert.equal(saved.json().totalClp, 1000);
          assert.equal(saved.json().status, 'borrador');
          assert.equal(saved.json().createdBy, actorIds.atencion);
          assert.equal(saved.json().confirmedBy, null);
          assert.equal(
            (await pool!.query('SELECT count(*)::int AS count FROM orders')).rows[0].count,
            1,
          );
        },
      );
      await t.test(
        'guessing existing IDs does not let kitchen read drafts or perform attention and administration actions',
        async () => {
          for (const url of [
            '/orders/' + orderId,
            '/orders/' + orderId + '/history',
            '/conversations',
            '/conversations/' + conversationId + '/messages',
            '/metrics',
            '/pilot-runs',
          ]) {
            assert.equal((await app!.inject({ url, headers: headers('cocina') })).statusCode, 403);
          }
          assert.equal(
            (
              await app!.inject({
                method: 'POST',
                url: '/orders/' + orderId + '/confirm',
                headers: headers('cocina'),
                payload: { expectedVersion: 1, idempotencyKey: randomUUID() },
              })
            ).statusCode,
            403,
          );
          assert.equal(
            (
              await app!.inject({
                method: 'PATCH',
                url: '/orders/' + orderId,
                headers: headers('cocina'),
                payload: { expectedVersion: 1, deliveryMode: 'retiro', items: draft.items },
              })
            ).statusCode,
            403,
          );
          assert.equal(
            (
              await app!.inject({
                method: 'POST',
                url: '/products',
                headers: headers(),
                payload: { sku: 'ESCALATION', name: 'Synthetic', priceClp: 1, available: true },
              })
            ).statusCode,
            403,
          );
          assert.equal(
            (await app!.inject({ url: '/orders', headers: headers('cocina') })).json().length,
            0,
          );
        },
      );
    } finally {
      await app?.close();
      await pool?.end();
      assert.match(database, /^copiloto_securitydata_[a-f0-9]{32}$/);
      if (created) await administrative.query(`DROP DATABASE "${database}"`);
      await administrative.end();
    }
  },
);
