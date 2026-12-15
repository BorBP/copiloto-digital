import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Actor } from '../src/auth.js';
import { listOrders, readOrder } from '../src/orders.js';

// Explicit test database only. This exercises real PostgreSQL grouping and
// pagination without invoking providers, resetting tables or changing live data.
const databaseUrl = process.env.TEST_DATABASE_URL;
test(
  'batched order lists preserve 336 multi-line orders, pagination and kitchen visibility',
  {
    skip: !databaseUrl && 'Define TEST_DATABASE_URL and migrate that test database first.',
  },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const run = randomUUID();
    const actor: Actor = {
      id: randomUUID(),
      username: 'volume-' + run,
      displayName: 'Synthetic volume fixture',
      role: 'admin',
    };
    const kitchen: Actor = { ...actor, role: 'cocina' };
    const statuses = [
      'borrador',
      'pendiente_revision',
      'confirmado',
      'preparando',
      'listo',
      'entregado',
      'rechazado',
      'cancelado',
    ] as const;
    const kitchenStatuses = new Set(['confirmado', 'preparando', 'listo', 'entregado']);
    const productIds = Array.from({ length: 3 }, () => randomUUID());
    const fixture = Array.from({ length: 336 }, (_, index) => ({
      id: randomUUID(),
      key: randomUUID(),
      index,
      status: statuses[index % statuses.length],
    }));
    const orderIds = fixture.map((row) => row.id);
    const expected = fixture.toReversed();

    t.after(async () => {
      try {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('DELETE FROM marketplace_orders WHERE order_id=ANY($1::uuid[])', [
            orderIds,
          ]);
          await client.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM products WHERE id=ANY($1::uuid[])', [productIds]);
          await client.query('DELETE FROM users WHERE id=$1', [actor.id]);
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

    await pool.query(
      `INSERT INTO users(id,username,display_name,password_hash,role,active)
    VALUES($1,$2,$3,'!disabled-volume-fixture-without-valid-password-hash!','admin',false)`,
      [actor.id, actor.username, actor.displayName],
    );
    for (let index = 0; index < productIds.length; index++) {
      await pool.query('INSERT INTO products(id,sku,name,price_clp) VALUES($1,$2,$3,$4)', [
        productIds[index],
        'volume-' + run + '-' + index,
        'Producto sintético ' + index,
        1000 + index * 500,
      ]);
    }
    // A relative future anchor makes these fixtures the first records without
    // altering existing timestamps. Serial integration execution avoids unrelated
    // fixtures racing this deterministic order; every inserted row is removed.
    await pool.query(
      `WITH input AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS f(id uuid,key uuid,index integer,status text)
    ), anchor AS (
      SELECT greatest(coalesce(max(created_at),now()),now()) + interval '1 day' AS value FROM orders
    ) INSERT INTO orders(id,idempotency_key,channel,status,delivery_mode,notes,total_clp,created_by,created_at,updated_at)
    SELECT f.id,f.key,CASE WHEN f.index%11=0 THEN 'uber_eats' ELSE 'manual' END,f.status,'retiro',$3,
      1000*(f.index%3+1)+1500*(f.index%5+1)+2000,$2,
      anchor.value+f.index*interval '1 second',anchor.value+f.index*interval '1 second'
    FROM input f CROSS JOIN anchor`,
      [JSON.stringify(fixture), actor.id, 'Synthetic batching fixture ' + run],
    );
    await pool.query(
      `WITH input AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS f(id uuid,index integer)
    ) INSERT INTO order_items(order_id,product_id,product_name,unit_price_clp,quantity,notes)
    SELECT f.id,p.id,p.name,p.price_clp,
      CASE p.id WHEN $2::uuid THEN f.index%3+1 WHEN $3::uuid THEN f.index%5+1 ELSE 1 END,
      'Synthetic line for order ' || f.index::text
    FROM input f CROSS JOIN products p WHERE p.id=ANY($4::uuid[])`,
      [JSON.stringify(fixture), productIds[0], productIds[1], productIds],
    );
    // Include marketplace DTOs as well as ordinary orders in each batched page.
    await pool.query(
      `INSERT INTO marketplace_orders(channel,environment,store_id,external_order_id,order_id,
      snapshot,snapshot_hash,external_status,acceptance_status,status,last_occurred_at)
    SELECT 'uber_eats','sandbox',$2,o.id::text,o.id,
      jsonb_build_object('currency','CLP','moneyScale',100,'totalAmount',o.total_clp*100),
      repeat('a',64),'CREATED','pending','imported',o.created_at
    FROM orders o WHERE o.id=ANY($1::uuid[]) AND o.channel='uber_eats'`,
      [orderIds, 'volume-' + run],
    );

    // Count only data SELECTs through the real acquired client. This catches a
    // return of per-order detail reads while leaving transaction setup alone.
    async function measuredPage(actorForPage: Actor, limit: number, offset: number) {
      const selects: string[] = [];
      const instrumented = {
        connect: async () => {
          const client = await pool.connect();
          return {
            query: (sql: string, values?: unknown[]) => {
              if (/^SELECT\b/i.test(sql.trim())) selects.push(sql);
              return client.query(sql, values);
            },
            release: () => client.release(),
          };
        },
      } as unknown as pg.Pool;
      const started = performance.now();
      const rows = await listOrders(instrumented, actorForPage, { limit, offset });
      const elapsed = Math.round((performance.now() - started) * 100) / 100;
      t.diagnostic(
        `${actorForPage.role}: ${rows.length} orders, offset ${offset}, ${selects.length} data SELECTs, ${elapsed} ms`,
      );
      assert.equal(
        selects.length,
        3,
        'Nonempty order pages require only order/item/marketplace SELECTs regardless of size.',
      );
      return rows;
    }

    await t.test(
      'pages of 100 retain ordering, distinct identities and all three lines',
      async () => {
        const collected = [];
        for (const [offset, limit] of [
          [0, 100],
          [100, 100],
          [200, 100],
          [300, 36],
        ]) {
          const page = await measuredPage(actor, limit, offset);
          assert.deepEqual(
            page.map((row) => row.id),
            expected.slice(offset, offset + limit).map((row) => row.id),
          );
          for (const row of page) {
            assert.equal(row.createdBy, actor.id);
            assert.equal(row.items.length, 3);
            assert.equal(new Set(row.items.map((item) => item.productId)).size, 3);
            assert.equal(
              row.items.reduce((sum, item) => sum + item.quantity * item.unitPriceClp, 0),
              row.totalClp,
            );
          }
          collected.push(...page);
        }
        assert.equal(collected.length, 336);
        assert.equal(new Set(collected.map((row) => row.id)).size, 336);
        // Samples cover the first/middle/last pages and a marketplace-linked order.
        for (const index of [0, 5, 100, 200, 300, 335]) {
          assert.deepEqual(collected[index], await readOrder(pool, actor, collected[index].id));
        }
        assert.ok(collected.some((row) => row.marketplace));
        assert.ok(collected.some((row) => !row.marketplace));
      },
    );

    await t.test(
      'kitchen pages and explicit filters never reveal draft or cancelled orders',
      async () => {
        const visible = expected.filter((row) => kitchenStatuses.has(row.status));
        assert.equal(visible.length, 168);
        const first = await measuredPage(kitchen, 100, 0);
        const second = await measuredPage(kitchen, 68, 100);
        assert.deepEqual(
          [...first, ...second].map((row) => row.id),
          visible.map((row) => row.id),
        );
        assert.ok([...first, ...second].every((row) => kitchenStatuses.has(row.status)));
        for (const status of [
          'borrador',
          'pendiente_revision',
          'rechazado',
          'cancelado',
        ] as const) {
          await assert.rejects(listOrders(pool, kitchen, { status, limit: 100, offset: 0 }), {
            status: 403,
            code: 'FORBIDDEN',
          });
        }
        const cancelled = await listOrders(pool, actor, {
          status: 'cancelado',
          limit: 42,
          offset: 0,
        });
        assert.deepEqual(
          cancelled.map((row) => row.id),
          expected.filter((row) => row.status === 'cancelado').map((row) => row.id),
        );
        const preparing = await listOrders(pool, kitchen, {
          status: 'preparando',
          limit: 42,
          offset: 0,
        });
        assert.deepEqual(
          preparing.map((row) => row.id),
          expected.filter((row) => row.status === 'preparando').map((row) => row.id),
        );
        await assert.rejects(readOrder(pool, kitchen, fixture[0].id), {
          status: 403,
          code: 'FORBIDDEN',
        });
      },
    );
  },
);
