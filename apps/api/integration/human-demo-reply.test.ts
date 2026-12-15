import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { hashPassword, hashSessionToken } from '../src/auth.js';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];

test(
  'human replies are authenticated, durable and confined to synthetic WhatsApp threads',
  {
    skip:
      !databaseUrl &&
      'Define TEST_DATABASE_URL and apply migrations before running this integration.',
  },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const config = readChannelConfig({});
    const app = createApp({ pool, channels: { config }, logger: false });
    const channels = new ChannelService(pool, { config });
    const run = randomUUID();
    const users: string[] = [];
    const conversations = new Set<string>();
    const tokens = {} as Record<'atencion' | 'admin' | 'cocina', string>;
    const actors = {} as Record<'atencion' | 'admin' | 'cocina', string>;
    t.after(async () => {
      await app.close();
      try {
        const ids = [...conversations];
        await pool.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [users]);
        await pool.query('DELETE FROM channel_events WHERE conversation_id=ANY($1::uuid[])', [ids]);
        await pool.query('DELETE FROM messages WHERE conversation_id=ANY($1::uuid[])', [ids]);
        await pool.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])', [ids]);
        await pool.query('DELETE FROM auth_sessions WHERE user_id=ANY($1::uuid[])', [users]);
        await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
      } finally {
        await pool.end();
      }
    });
    const passwordHash = await hashPassword(`Fixture-${run}`);
    for (const role of ['atencion', 'admin', 'cocina'] as const) {
      const id = randomUUID();
      users.push(id);
      actors[role] = id;
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [id, `human-${run}-${role}`, `Fixture ${role}`, passwordHash, role],
      );
      tokens[role] = randomBytes(32).toString('base64url');
      await pool.query(
        "INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [hashSessionToken(tokens[role]), id],
      );
    }
    const headers = (role: 'atencion' | 'admin' | 'cocina' = 'atencion') => ({
      authorization: `Bearer ${tokens[role]}`,
    });
    async function incoming(
      mode: 'simulated' | 'manual' | 'live' = 'simulated',
      customer = `fixture-${randomUUID()}`,
    ) {
      const saved = await channels.ingest({
        channel: 'whatsapp',
        mode,
        externalEventId: `human-event-${randomUUID()}`,
        externalCustomerId: customer,
        occurredAt: new Date().toISOString(),
        text: 'Necesito atención de una persona.',
      });
      conversations.add(saved.event.conversationId);
      return saved.event.conversationId;
    }
    const takeover = async (id: string) => {
      const response = await app.inject({
        method: 'POST',
        url: `/conversations/${id}/takeover`,
        headers: headers(),
      });
      assert.equal(response.statusCode, 200);
      return response.json();
    };
    const payload = () => ({
      externalMessageId: `human-sim:${randomUUID()}`,
      body: 'Hola, te atiende una persona del local.',
    });
    const reply = (
      id: string,
      body = payload(),
      role: 'atencion' | 'admin' | 'cocina' = 'atencion',
    ) =>
      app.inject({
        method: 'POST',
        url: `/conversations/${id}/reply-simulated`,
        headers: headers(role),
        payload: body,
      });

    await t.test(
      'requires human takeover, persists one response and records its authenticated author',
      async () => {
        const id = await incoming();
        const body = payload();
        const automated = await reply(id, body);
        assert.equal(automated.statusCode, 409);
        assert.equal(automated.json().code, 'HUMAN_TAKEOVER_REQUIRED');
        assert.equal((await takeover(id)).simulation, true);
        const first = await reply(id, body);
        assert.equal(first.statusCode, 201);
        assert.equal(first.json().delivery, 'simulated');
        assert.equal(first.json().data.authoredBy.id, actors.atencion);
        const retries = await Promise.all(Array.from({ length: 4 }, () => reply(id, body)));
        for (const retry of retries) {
          assert.equal(retry.statusCode, 200);
          assert.equal(retry.json().replayed, true);
          assert.equal(retry.json().data.id, first.json().data.id);
        }
        // Replaying a completed operation must remain safe even after the operator
        // reactivates automation: it returns evidence and cannot emit another reply.
        await app.inject({
          method: 'POST',
          url: `/conversations/${id}/resume`,
          headers: headers(),
        });
        assert.equal((await reply(id, body)).json().data.id, first.json().data.id);
        const saved = await pool.query(
          'SELECT count(*)::int AS count FROM messages WHERE conversation_id=$1 AND direction=$2',
          [id, 'outbound'],
        );
        assert.equal(saved.rows[0].count, 2);
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM messages WHERE conversation_id=$1 AND external_message_id LIKE 'outbound:resume:%'",
              [id],
            )
          ).rows[0].count,
          1,
        );
        const audit = await pool.query(
          'SELECT actor_id,response FROM api_operations WHERE actor_id=$1 AND idempotency_key=$2',
          [actors.atencion, body.externalMessageId.slice(10)],
        );
        assert.equal(audit.rowCount, 1);
        assert.equal(audit.rows[0].response.id, first.json().data.id);
        assert.equal(
          (
            await pool.query(
              'SELECT count(*)::int AS count FROM outbound_messages WHERE conversation_id=$1',
              [id],
            )
          ).rows[0].count,
          0,
        );
      },
    );

    await t.test(
      'rejects identity reuse, another conversation and a different actor claiming the same reply',
      async () => {
        const id = await incoming();
        await takeover(id);
        const body = payload();
        assert.equal((await reply(id, body)).statusCode, 201);
        assert.equal((await reply(id, { ...body, body: 'Otro contenido' })).statusCode, 409);
        assert.equal((await reply(id, body, 'admin')).json().code, 'MESSAGE_ID_CONFLICT');
        const other = await incoming();
        await takeover(other);
        assert.equal((await reply(other, body)).json().code, 'IDEMPOTENCY_CONFLICT');
      },
    );

    await t.test(
      'denies manual/live/no-event threads even when their names look simulated',
      async () => {
        for (const mode of ['manual', 'live'] as const) {
          const id = await incoming(mode);
          await takeover(id);
          assert.equal((await reply(id)).json().code, 'SIMULATED_CONVERSATION_REQUIRED');
        }
        const forged = await app.inject({
          method: 'POST',
          url: '/conversations',
          headers: headers(),
          payload: { channel: 'whatsapp', externalCustomerId: `Simulación · forged-${run}` },
        });
        const id = forged.json().id as string;
        conversations.add(id);
        await takeover(id);
        assert.equal((await reply(id)).json().code, 'SIMULATED_CONVERSATION_REQUIRED');
        const simulated = await incoming();
        await takeover(simulated);
        const row = (
          await pool.query('SELECT external_customer_id FROM conversations WHERE id=$1', [
            simulated,
          ])
        ).rows[0];
        assert.equal(await incoming('live', row.external_customer_id), simulated);
        assert.equal((await reply(simulated)).json().code, 'SIMULATED_CONVERSATION_REQUIRED');
        const list = await app.inject({
          method: 'GET',
          url: '/conversations?limit=100',
          headers: headers(),
        });
        assert.ok(
          !list.json().find((c: { id: string; simulation?: boolean }) => c.id === simulated)
            .simulation,
        );
      },
    );

    await t.test('enforces authenticated roles and strict reply contract', async () => {
      const id = await incoming();
      await takeover(id);
      assert.equal((await reply(id, payload(), 'cocina')).statusCode, 403);
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: `/conversations/${id}/reply-simulated`,
            payload: payload(),
          })
        ).statusCode,
        401,
      );
      for (const body of [
        { ...payload(), actorId: actors.admin },
        { ...payload(), body: '' },
        { ...payload(), body: 'x'.repeat(4001) },
        { ...payload(), externalMessageId: 'arbitrary' },
        { ...payload(), direction: 'inbound' },
      ]) {
        assert.equal(
          (
            await app.inject({
              method: 'POST',
              url: `/conversations/${id}/reply-simulated`,
              headers: headers(),
              payload: body,
            })
          ).statusCode,
          422,
        );
      }
    });
  },
);
