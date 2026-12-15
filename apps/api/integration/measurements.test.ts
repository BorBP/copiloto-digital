import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const start = new Date('2021-06-15T10:00:00.000Z');
const at = (seconds: number) => new Date(start.getTime() + seconds * 1000).toISOString();
const metricsUrl = (from: string, to: string) => `/metrics?${new URLSearchParams({ from, to })}`;
type Role = 'admin' | 'atencion' | 'cocina';

test(
  'traceability and useful-response measurements preserve evidence and PostgreSQL constraints',
  {
    skip:
      !databaseUrl && 'Define TEST_DATABASE_URL and apply migration 003 before running this suite.',
  },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const app = createApp({ pool, logger: false });
    const run = randomUUID();
    const userIds: string[] = [];
    const productIds: string[] = [];
    const conversationIds: string[] = [];
    const messageIds: string[] = [];
    const actors = {} as Record<Role, string>;
    const tokens = {} as Record<Role, string>;

    t.after(async () => {
      try {
        await app.close();
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [
            userIds,
          ]);
          await client.query(
            'DELETE FROM order_status_history WHERE order_id IN (SELECT id FROM orders WHERE created_by=ANY($1::uuid[]))',
            [userIds],
          );
          await client.query(
            'DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE created_by=ANY($1::uuid[]))',
            [userIds],
          );
          await client.query('DELETE FROM orders WHERE created_by=ANY($1::uuid[])', [userIds]);
          // Clear only this fixture's links before deleting self-referenced messages.
          await client.query(
            `UPDATE messages SET first_useful_response_at=NULL,useful_response_message_id=NULL,
          useful_response_marked_by=NULL,useful_response_marked_at=NULL WHERE id=ANY($1::uuid[])`,
            [messageIds],
          );
          await client.query('DELETE FROM messages WHERE id=ANY($1::uuid[])', [messageIds]);
          await client.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])', [
            conversationIds,
          ]);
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

    const migration = await pool.query(
      "SELECT name FROM schema_migrations WHERE name='003_traceability.sql'",
    );
    assert.equal(migration.rowCount, 1, 'Apply migration 003_traceability.sql first.');
    const password = `Measurements-${run}-only`;
    for (const role of ['admin', 'atencion', 'cocina'] as const) {
      const id = randomUUID();
      userIds.push(id);
      actors[role] = id;
      const username = `measure-${run}-${role}`;
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [id, username, `Measurements ${role}`, await hashPassword(password), role],
      );
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username, password },
      });
      status(login, 200);
      tokens[role] = login.json().token as string;
    }
    const headers = (role: Role = 'atencion') => ({ authorization: `Bearer ${tokens[role]}` });
    const product = randomUUID();
    productIds.push(product);
    await pool.query('INSERT INTO products(id,sku,name,price_clp) VALUES($1,$2,$3,1550)', [
      product,
      `measure-${run}`,
      'Producto ficticio de medición',
    ]);

    async function conversation(channel: 'whatsapp' | 'manual') {
      const id = randomUUID();
      conversationIds.push(id);
      await pool.query(
        'INSERT INTO conversations(id,channel,external_customer_id) VALUES($1,$2,$3)',
        [id, channel, `measure-${run}-${id}`],
      );
      return id;
    }
    const origin = await conversation('whatsapp');
    const other = await conversation('whatsapp');

    async function message(
      conversationId: string,
      direction: 'inbound' | 'outbound',
      seconds: number,
    ) {
      const id = randomUUID();
      messageIds.push(id);
      await pool.query(
        `INSERT INTO messages(id,conversation_id,channel,external_message_id,direction,body,received_at)
      VALUES($1,$2,'whatsapp',$3,$4,$5,$6)`,
        [
          id,
          conversationId,
          `measure-${run}-${id}`,
          direction,
          'Mensaje ficticio de medición',
          at(seconds),
        ],
      );
      return id;
    }

    // Fixed historic window isolates these samples from other suites running now.
    const firstQuery = await message(origin, 'inbound', 0);
    const secondQuery = await message(origin, 'inbound', 10);
    const unmatchedQuery = await message(origin, 'inbound', 100);
    const firstResponse = await message(origin, 'outbound', 30);
    const secondResponse = await message(origin, 'outbound', 70);
    const earlyResponse = await message(origin, 'outbound', -1);
    const crossResponse = await message(other, 'outbound', 300);
    const raceQuery = await message(origin, 'inbound', 250);
    const raceResponseA = await message(origin, 'outbound', 260);
    const raceResponseB = await message(origin, 'outbound', 270);

    const mark = (
      queryId: string,
      responseId: string,
      role: Role = 'atencion',
      conversationId = origin,
    ) =>
      app.inject({
        method: 'POST',
        url: `/conversations/${conversationId}/messages/${queryId}/useful-response`,
        headers: headers(role),
        payload: { responseMessageId: responseId },
      });

    await t.test(
      'only attention and administration can assess responses or inspect metrics',
      async () => {
        status(await mark(firstQuery, firstResponse, 'cocina'), 403);
        status(
          await app.inject({ method: 'GET', url: '/metrics', headers: headers('cocina') }),
          403,
        );
        status(
          await app.inject({
            method: 'POST',
            url: `/conversations/${origin}/messages/${firstQuery}/useful-response`,
            payload: { responseMessageId: firstResponse },
          }),
          401,
        );
      },
    );

    await t.test(
      'assessment rejects wrong direction, conversation, chronology and unknown messages',
      async () => {
        status(await mark(firstQuery, secondQuery), 422);
        status(await mark(firstResponse, secondResponse), 422);
        status(await mark(firstQuery, earlyResponse), 422);
        status(await mark(firstQuery, crossResponse), 422);
        status(await mark(firstQuery, firstResponse, 'atencion', other), 404);
        status(await mark(firstQuery, randomUUID()), 404);
        const saved = await pool.query(
          'SELECT first_useful_response_at FROM messages WHERE id=$1',
          [firstQuery],
        );
        assert.equal(saved.rows[0].first_useful_response_at, null);
      },
    );

    await t.test(
      'assessment keeps response time, original evaluator and original assessment date on replay',
      async () => {
        const first = await mark(firstQuery, firstResponse);
        status(first, 200);
        const original = first.json<MessageDto>();
        assert.equal(original.firstUsefulResponseAt, at(30));
        assert.equal(original.usefulResponse?.messageId, firstResponse);
        assert.equal(original.usefulResponse?.markedBy, actors.atencion);
        assert.ok(Number.isFinite(Date.parse(original.usefulResponse!.markedAt)));
        assert.notEqual(original.usefulResponse?.markedAt, original.firstUsefulResponseAt);
        const replay = await mark(firstQuery, firstResponse, 'admin');
        status(replay, 200);
        assert.deepEqual(replay.json<MessageDto>().usefulResponse, original.usefulResponse);
        const upperCase = await mark(
          firstQuery.toUpperCase(),
          firstResponse.toUpperCase(),
          'atencion',
          origin.toUpperCase(),
        );
        status(upperCase, 200);
        assert.deepEqual(upperCase.json<MessageDto>().usefulResponse, original.usefulResponse);
        status(await mark(firstQuery, secondResponse, 'admin'), 409);
        const saved = await pool.query(
          'SELECT useful_response_message_id,useful_response_marked_by FROM messages WHERE id=$1',
          [firstQuery],
        );
        assert.equal(saved.rows[0].useful_response_message_id, firstResponse);
        assert.equal(saved.rows[0].useful_response_marked_by, actors.atencion);
        const second = await mark(secondQuery, secondResponse, 'admin');
        status(second, 200);
        assert.equal(second.json<MessageDto>().firstUsefulResponseAt, at(70));
      },
    );

    await t.test(
      'concurrent different response links accept one immutable assessment',
      async () => {
        const responses = await Promise.all([
          mark(raceQuery, raceResponseA),
          mark(raceQuery, raceResponseB, 'admin'),
        ]);
        assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
        const winner = responses
          .find((response) => response.statusCode === 200)!
          .json<MessageDto>();
        const saved = await pool.query(
          'SELECT useful_response_message_id,useful_response_marked_by FROM messages WHERE id=$1',
          [raceQuery],
        );
        assert.equal(saved.rows[0].useful_response_message_id, winner.usefulResponse?.messageId);
        assert.equal(saved.rows[0].useful_response_marked_by, winner.usefulResponse?.markedBy);
      },
    );

    await t.test(
      'PostgreSQL rejects incomplete, negative-duration and cross-conversation evidence',
      async () => {
        await assert.rejects(
          pool.query('UPDATE messages SET first_useful_response_at=$2 WHERE id=$1', [
            unmatchedQuery,
            at(110),
          ]),
          { code: '23514' },
        );
        const update = `UPDATE messages SET first_useful_response_at=$2,useful_response_message_id=$3,
      useful_response_marked_by=$4,useful_response_marked_at=now() WHERE id=$1`;
        await assert.rejects(
          pool.query(update, [unmatchedQuery, at(30), firstResponse, actors.atencion]),
          { code: '23514' },
        );
        await assert.rejects(
          pool.query(update, [unmatchedQuery, at(300), crossResponse, actors.atencion]),
          { code: '23503' },
        );
      },
    );

    await t.test(
      'orders link only to a conversation from the same channel and legacy drafts still work',
      async () => {
        const body = {
          channel: 'whatsapp',
          conversationId: origin.toUpperCase(),
          idempotencyKey: randomUUID().toUpperCase(),
          deliveryMode: 'retiro',
          items: [{ productId: product.toUpperCase(), quantity: 2 }],
        };
        const create = (payload: Record<string, unknown>) =>
          app.inject({ method: 'POST', url: '/orders', headers: headers(), payload });
        const linked = await create(body);
        status(linked, 201);
        const linkedId = linked.json().id as string;
        assert.equal(linked.json().conversationId, origin);
        const read = await app.inject({
          method: 'GET',
          url: `/orders/${linkedId}`,
          headers: headers(),
        });
        status(read, 200);
        assert.equal(read.json().conversationId, origin);
        const legacy = await create({
          channel: 'manual',
          idempotencyKey: randomUUID(),
          deliveryMode: 'retiro',
          items: body.items,
        });
        status(legacy, 201);
        assert.equal(legacy.json().conversationId, null);
        status(await create({ ...body, channel: 'manual', idempotencyKey: randomUUID() }), 422);
        status(
          await create({ ...body, conversationId: randomUUID(), idempotencyKey: randomUUID() }),
          422,
        );
        await assert.rejects(
          pool.query(
            `INSERT INTO orders(channel,conversation_id,idempotency_key,delivery_mode,created_by)
      VALUES('manual',$1,$2,'retiro',$3)`,
            [origin, randomUUID(), actors.atencion],
          ),
          { code: '23503' },
        );
        // Establish creation times after API assertions, preserving the same historic test window.
        await pool.query('UPDATE orders SET created_at=$2 WHERE id=$1', [linkedId, at(30)]);
        await pool.query('UPDATE orders SET created_at=$2 WHERE id=$1', [
          legacy.json().id,
          at(120),
        ]);
      },
    );

    await t.test(
      'metrics distinguish unmeasured queries and compute median and strict under-60 percentage',
      async () => {
        const response = await app.inject({
          method: 'GET',
          url: metricsUrl(at(0), at(120)),
          headers: headers(),
        });
        status(response, 200);
        const metrics = response.json<MetricsDto>();
        assert.equal(metrics.ordersTotal, 1);
        assert.equal(metrics.messagesTotal, 5);
        assert.equal(metrics.usefulResponse.samples, 2);
        assert.equal(metrics.usefulResponse.medianSeconds, 45);
        assert.equal(metrics.usefulResponse.percentUnder60, 50);
        assert.equal(metrics.usefulResponse.inboundQueries, 3);
        assert.equal(metrics.usefulResponse.unmeasuredQueries, 1);
        assert.ok(Math.abs(metrics.usefulResponse.measurementCoveragePercent! - 200 / 3) < 1e-9);
        assert.equal(metrics.usefulResponse.timingSource, 'local_message_receipt');
        assert.deepEqual(metrics.period, { from: at(0), to: at(120), endExclusive: true });
      },
    );

    await t.test(
      'assessment preserves PostgreSQL microseconds when both receipts fall within one millisecond',
      async () => {
        const queryId = await message(origin, 'inbound', 400);
        const responseId = await message(origin, 'outbound', 400);
        await pool.query(
          "UPDATE messages SET received_at='2021-06-15T10:06:40.123456Z' WHERE id=ANY($1::uuid[])",
          [[queryId, responseId]],
        );
        status(await mark(queryId, responseId), 200);
        const precision = await pool.query(
          `SELECT q.first_useful_response_at=r.received_at AS exact,
      q.first_useful_response_at >= q.received_at AS chronological
      FROM messages q JOIN messages r ON r.id=$2 WHERE q.id=$1`,
          [queryId, responseId],
        );
        assert.equal(precision.rows[0].exact, true);
        assert.equal(precision.rows[0].chronological, true);
      },
    );

    await t.test(
      'metrics use inbound receipt and exclusive upper boundaries rather than assessment dates',
      async () => {
        const response = await app.inject({
          method: 'GET',
          url: metricsUrl(at(0), at(70)),
          headers: headers(),
        });
        status(response, 200);
        const metrics = response.json<MetricsDto>();
        assert.equal(
          metrics.messagesTotal,
          3,
          'The outbound at the exact upper boundary is excluded.',
        );
        assert.equal(metrics.usefulResponse.inboundQueries, 2);
        assert.equal(
          metrics.usefulResponse.samples,
          2,
          'The second query belongs to the period even though its useful response is recorded later.',
        );
        assert.equal(metrics.usefulResponse.measurementCoveragePercent, 100);
      },
    );

    await t.test('an empty historic window reports zero samples and null statistics', async () => {
      const response = await app.inject({
        method: 'GET',
        url: metricsUrl('2020-06-15T00:00:00.000Z', '2020-06-15T01:00:00.000Z'),
        headers: headers(),
      });
      status(response, 200);
      const metrics = response.json<MetricsDto>();
      assert.equal(metrics.ordersTotal, 0);
      assert.equal(metrics.messagesTotal, 0);
      assert.equal(metrics.usefulResponse.samples, 0);
      assert.equal(metrics.usefulResponse.inboundQueries, 0);
      assert.equal(metrics.usefulResponse.unmeasuredQueries, 0);
      assert.equal(metrics.usefulResponse.medianSeconds, null);
      assert.equal(metrics.usefulResponse.percentUnder60, null);
      assert.equal(metrics.usefulResponse.measurementCoveragePercent, null);
    });

    await t.test('metrics reject malformed, reversed and unknown query parameters', async () => {
      for (const url of [
        '/metrics?from=not-a-date',
        metricsUrl(at(20), at(10)),
        metricsUrl(at(10), at(10)),
        '/metrics?unexpected=true',
      ]) {
        status(await app.inject({ method: 'GET', url, headers: headers() }), 422);
      }
    });
  },
);

interface MessageDto {
  firstUsefulResponseAt: string | null;
  usefulResponse: { messageId: string; markedBy: string; markedAt: string } | null;
}
interface MetricsDto {
  ordersTotal: number;
  messagesTotal: number;
  period: { from: string | null; to: string | null; endExclusive: boolean };
  usefulResponse: {
    samples: number;
    medianSeconds: number | null;
    percentUnder60: number | null;
    inboundQueries: number;
    unmeasuredQueries: number;
    measurementCoveragePercent: number | null;
    timingSource: string;
  };
}
function status(response: { statusCode: number; body: string }, expected: number) {
  assert.equal(
    response.statusCode,
    expected,
    `Expected HTTP ${expected}, received ${response.statusCode}: ${response.body}`,
  );
}
