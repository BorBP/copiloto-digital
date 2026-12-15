import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { AssistantOutput, NormalizedInbound } from '@copiloto/contracts';
import { createApp } from '../src/app.js';
import { hashPassword, hashSessionToken, type Actor } from '../src/auth.js';
import { ApiError } from '../src/errors.js';
import { ChannelAdapterError, type ChannelTransport } from '../src/channels/adapters.js';
import { type AssistantProvider } from '../src/channels/assistant.js';
import { readChannelConfig, type ChannelConfig } from '../src/channels/config.js';
import { ChannelService, type ChannelOptions } from '../src/channels/service.js';

const databaseUrl = process.env['TEST_DATABASE_URL'];
const technicalId = '00000000-0000-4000-8000-000000000004';
const faq: AssistantOutput = {
  intent: 'faq',
  items: [],
  deliveryMode: null,
  deliveryAddress: null,
  missingFields: [],
  requiresHuman: false,
  reason: '',
  replyDraft: 'Respuesta propuesta para validar.',
};

// This file intentionally exercises global pause/budget gates. The integration
// command runs files sequentially (--test-concurrency=1), with selective cleanup.
test(
  'channel inbox, assistant controls and outbox preserve PostgreSQL integrity',
  {
    skip:
      !databaseUrl &&
      'Define TEST_DATABASE_URL and apply migration 004 before running channel integration.',
  },
  async (t) => {
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    const config: ChannelConfig = {
      ...readChannelConfig({}),
      dailyCallLimit: 10000,
      dailyTokenLimit: 10000000,
      llmTimeoutMs: 15000,
    };
    const service = new ChannelService(pool, { config });
    const app = createApp({ pool, logger: false, channels: { config } });
    const apps = [app];
    const run = randomUUID();
    const userIds: string[] = [];
    const productIds: string[] = [];
    const eventIds = new Set<string>();
    const conversationIds = new Set<string>();
    const technicalSessionHashes: string[] = [];
    const providerReceiptIds: string[] = [];
    const actors = {} as Record<'admin' | 'atencion' | 'cocina', Actor>;
    const tokens = {} as Record<'admin' | 'atencion' | 'cocina', string>;
    const settingsBackup: {
      current?: { assistant_paused: boolean; estimated_minutes: number | null };
    } = {};
    let sequence = 0;

    t.after(async () => {
      try {
        for (const instance of apps) await instance.close();
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          if (settingsBackup.current)
            await client.query(
              `UPDATE app_settings SET assistant_paused=$1,estimated_minutes=$2,
          version=version+1,updated_at=now() WHERE id=1`,
              [settingsBackup.current.assistant_paused, settingsBackup.current.estimated_minutes],
            );
          const events = [...eventIds];
          const conversations = [...conversationIds];
          const orders = await client.query(
            `SELECT id FROM orders WHERE conversation_id=ANY($1::uuid[])
          OR id IN (SELECT order_id FROM channel_events WHERE id=ANY($2::uuid[]))`,
            [conversations, events],
          );
          const orderIds = orders.rows.map((row) => row.id as string);
          await client.query(
            'DELETE FROM channel_receipts WHERE provider_message_id=ANY($1::text[])',
            [providerReceiptIds],
          );
          await client.query('DELETE FROM outbound_messages WHERE event_id=ANY($1::uuid[])', [
            events,
          ]);
          await client.query('DELETE FROM llm_runs WHERE event_id=ANY($1::uuid[])', [events]);
          await client.query('DELETE FROM channel_events WHERE id=ANY($1::uuid[])', [events]);
          await client.query('DELETE FROM api_operations WHERE actor_id=ANY($1::uuid[])', [
            userIds,
          ]);
          await client.query('DELETE FROM order_status_history WHERE order_id=ANY($1::uuid[])', [
            orderIds,
          ]);
          await client.query('DELETE FROM order_items WHERE order_id=ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
          await client.query(
            `UPDATE messages SET first_useful_response_at=NULL,useful_response_message_id=NULL,
          useful_response_marked_by=NULL,useful_response_marked_at=NULL WHERE conversation_id=ANY($1::uuid[])`,
            [conversations],
          );
          await client.query('DELETE FROM messages WHERE conversation_id=ANY($1::uuid[])', [
            conversations,
          ]);
          await client.query('DELETE FROM conversations WHERE id=ANY($1::uuid[])', [conversations]);
          await client.query('DELETE FROM products WHERE id=ANY($1::uuid[])', [productIds]);
          await client.query(
            'DELETE FROM auth_sessions WHERE user_id=ANY($1::uuid[]) OR token_hash=ANY($2::text[])',
            [userIds, technicalSessionHashes],
          );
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
      "SELECT name FROM schema_migrations WHERE name='004_channels_assistant.sql'",
    );
    assert.equal(migration.rowCount, 1, 'Apply migration 004_channels_assistant.sql first.');
    const initialSettings = (
      await pool.query<{ assistant_paused: boolean; estimated_minutes: number | null }>(
        'SELECT assistant_paused,estimated_minutes FROM app_settings WHERE id=1',
      )
    ).rows[0];
    assert.ok(initialSettings);
    settingsBackup.current = initialSettings;
    if (initialSettings.assistant_paused)
      await pool.query(
        'UPDATE app_settings SET assistant_paused=false,version=version+1,updated_at=now() WHERE id=1',
      );

    const password = `Channels-${run}-only`;
    for (const role of ['admin', 'atencion', 'cocina'] as const) {
      const id = randomUUID();
      const username = `channel-${run}-${role}`;
      userIds.push(id);
      actors[role] = { id, username, displayName: `Test canales ${role}`, role };
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [id, username, actors[role].displayName, await hashPassword(password), role],
      );
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username, password },
      });
      status(login, 200);
      tokens[role] = login.json().token as string;
    }
    const headers = (role: 'admin' | 'atencion' | 'cocina' = 'atencion') => ({
      authorization: `Bearer ${tokens[role]}`,
    });
    const product = randomUUID();
    const unavailable = randomUUID();
    productIds.push(product, unavailable);
    await pool.query(
      `INSERT INTO products(id,sku,name,price_clp,available) VALUES
    ($1,$2,'Producto fixture canal',2500,true),($3,$4,'Agotado fixture canal',1800,false)`,
      [product, `channel-${run}-available`, unavailable, `channel-${run}-unavailable`],
    );

    function input(overrides: Partial<NormalizedInbound> = {}): NormalizedInbound {
      sequence++;
      return {
        channel: 'whatsapp',
        mode: 'simulated',
        externalEventId: `channel-${run}-${sequence}`,
        externalCustomerId: `customer-${run}-${sequence}`,
        occurredAt: '2026-10-30T12:00:00.000Z',
        text: 'menú',
        ...overrides,
      };
    }
    function remember(event: EventDto) {
      eventIds.add(event.id);
      conversationIds.add(event.conversationId);
      return event;
    }
    async function ingest(target: ChannelService, raw: NormalizedInbound) {
      const result = await target.ingest(raw, actors.atencion);
      remember(result.event);
      return result;
    }
    async function process(target: ChannelService, raw: NormalizedInbound) {
      const recorded = await ingest(target, raw);
      return remember(await target.process(recorded.event.id));
    }
    async function outbox(event: EventDto) {
      const rows = await pool.query('SELECT * FROM outbound_messages WHERE event_id=$1', [
        event.id,
      ]);
      assert.equal(rows.rowCount, 1);
      return rows.rows[0];
    }
    const options = (extra: ChannelOptions = {}) => new ChannelService(pool, { config, ...extra });
    const mockProvider = (
      generate: AssistantProvider['generate'],
      name = 'rules',
    ): AssistantProvider => ({ name, model: `fixture-${run}`, generate });
    function structured(
      channel: 'pedidosya' | 'uber_eats' | 'whatsapp',
      overrides: Partial<NormalizedInbound> = {},
    ) {
      return input({
        channel,
        text: 'Pedido estructurado',
        order: {
          externalOrderId: `order-${randomUUID()}`,
          externalStatus: 'accepted',
          deliveryMode: 'retiro',
          items: [{ productId: product, quantity: 2, notes: '' }],
          notes: '',
        },
        ...overrides,
      });
    }

    await t.test(
      'authenticated simulator persists exact replays and rejects identity reuse with changed content',
      async () => {
        const raw = input();
        const first = await app.inject({
          method: 'POST',
          url: '/channels/simulate',
          headers: headers(),
          payload: raw,
        });
        status(first, 202);
        const saved = remember(first.json().event as EventDto);
        const replay = await app.inject({
          method: 'POST',
          url: '/channels/simulate',
          headers: headers(),
          payload: raw,
        });
        status(replay, 202);
        assert.equal(replay.json().event.id, saved.id);
        assert.equal(replay.json().replayed, true);
        status(
          await app.inject({
            method: 'POST',
            url: '/channels/simulate',
            headers: headers(),
            payload: { ...raw, text: 'Otro contenido' },
          }),
          409,
        );
        const counts = await pool.query('SELECT count(*)::int AS count FROM messages WHERE id=$1', [
          saved.messageId,
        ]);
        assert.equal(counts.rows[0].count, 1);
        status(
          await app.inject({
            method: 'POST',
            url: '/channels/simulate',
            headers: headers(),
            payload: { ...raw, mode: 'live' },
          }),
          422,
        );
      },
    );

    await t.test(
      'concurrent ingestion stores one event and the same message, while modes have separate identities',
      async () => {
        const raw = input();
        const results = await Promise.all([ingest(service, raw), ingest(service, raw)]);
        assert.equal(results[0]!.event.id, results[1]!.event.id);
        assert.deepEqual(results.map((result) => result.replayed).sort(), [false, true]);
        const event = results[0]!.event;
        const counts = await pool.query(
          'SELECT count(*)::int AS count FROM channel_events WHERE message_id=$1',
          [event.messageId],
        );
        assert.equal(counts.rows[0].count, 1);
        const manual = await ingest(service, { ...raw, mode: 'manual' });
        const live = await ingest(service, { ...raw, mode: 'live' });
        assert.equal(
          new Set([event.conversationId, manual.event.conversationId, live.event.conversationId])
            .size,
          3,
        );
        assert.equal(
          new Set([event.messageId, manual.event.messageId, live.event.messageId]).size,
          3,
        );
      },
    );

    let sampleDraftId: string | undefined;
    await t.test(
      'structured marketplaces bypass the LLM, use database prices and keep external-order retries as one draft',
      async () => {
        let calls = 0;
        const target = options({
          provider: mockProvider(async () => {
            calls++;
            throw new Error('Must not call LLM for marketplace fields');
          }, 'fixture-remote'),
        });
        for (const channel of ['pedidosya', 'uber_eats'] as const) {
          const raw = structured(channel);
          const first = await process(target, raw);
          assert.equal(first.status, 'completed');
          assert.ok(first.orderId);
          sampleDraftId ??= first.orderId!;
          const duplicate = await process(target, {
            ...raw,
            externalEventId: `second-${raw.externalEventId}`,
          });
          assert.equal(duplicate.orderId, first.orderId);
          const replay = await target.process(first.id);
          assert.equal(replay.orderId, first.orderId);
          const saved = (
            await pool.query(
              'SELECT status,total_clp,created_by,confirmed_by FROM orders WHERE id=$1',
              [first.orderId],
            )
          ).rows[0];
          assert.equal(saved.status, 'borrador');
          assert.equal(Number(saved.total_clp), 5000);
          assert.equal(saved.created_by, technicalId);
          assert.equal(saved.confirmed_by, null);
          const rows = await pool.query('SELECT id FROM orders WHERE conversation_id=$1', [
            first.conversationId,
          ]);
          assert.equal(rows.rowCount, 1);
          const lines = await pool.query(
            'SELECT unit_price_clp,quantity FROM order_items WHERE order_id=$1',
            [first.orderId],
          );
          assert.equal(lines.rows[0].unit_price_clp, 2500);
          assert.equal(lines.rows[0].quantity, 2);
          const llm = await pool.query('SELECT id FROM llm_runs WHERE event_id=ANY($1::uuid[])', [
            [first.id, duplicate.id],
          ]);
          assert.equal(llm.rowCount, 0);
        }
        assert.equal(calls, 0);
      },
    );

    await t.test(
      'the technical actor cannot authenticate or confirm even when a synthetic session row exists',
      async () => {
        const technical = (
          await pool.query('SELECT username,active FROM users WHERE id=$1', [technicalId])
        ).rows[0];
        assert.equal(technical.active, false);
        status(
          await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { username: technical.username, password },
          }),
          401,
        );
        const token = randomBytes(32).toString('base64url');
        const hash = hashSessionToken(token);
        technicalSessionHashes.push(hash);
        await pool.query(
          "INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')",
          [hash, technicalId],
        );
        status(
          await app.inject({
            method: 'GET',
            url: '/auth/me',
            headers: { authorization: `Bearer ${token}` },
          }),
          401,
        );
        assert.ok(sampleDraftId);
        status(
          await app.inject({
            method: 'POST',
            url: `/orders/${sampleDraftId}/confirm`,
            headers: { authorization: `Bearer ${token}` },
            payload: { expectedVersion: 1, idempotencyKey: randomUUID() },
          }),
          401,
        );
        assert.equal(
          (await pool.query('SELECT status FROM orders WHERE id=$1', [sampleDraftId])).rows[0]
            .status,
          'borrador',
        );
      },
    );

    await t.test(
      'manual output stays suggested and simulated dispatch keeps clean text and simulation metadata',
      async () => {
        const manual = await process(service, input({ mode: 'manual' }));
        const suggestion = await outbox(manual);
        assert.equal(suggestion.status, 'suggested');
        await assert.rejects(service.dispatch(suggestion.id), apiError(409, 'MANUAL_SUGGESTION'));
        assert.equal(
          (
            await pool.query(
              "SELECT id FROM messages WHERE conversation_id=$1 AND direction='outbound'",
              [manual.conversationId],
            )
          ).rowCount,
          0,
        );
        const simulated = await process(service, input());
        const pending = await outbox(simulated);
        assert.equal(pending.status, 'pending');
        const sent = await service.dispatch(pending.id);
        assert.equal(sent.status, 'simulated');
        const replay = await service.dispatch(pending.id);
        assert.equal(replay.status, 'simulated');
        assert.equal(replay.attempts, 1);
        const messages = await pool.query(
          "SELECT body FROM messages WHERE conversation_id=$1 AND direction='outbound'",
          [simulated.conversationId],
        );
        assert.equal(messages.rowCount, 1);
        assert.equal(messages.rows[0].body, pending.body);
        assert.equal(sent.mode, 'simulated');
      },
    );

    await t.test(
      'takeover followed by resume invalidates an assistant result already in flight',
      async () => {
        const pending = deferred<{ output: unknown }>();
        const started = deferred<void>();
        const target = options({
          provider: mockProvider(async () => {
            started.resolve();
            return pending.promise;
          }),
        });
        const saved = (await ingest(target, input())).event;
        const processing = target.process(saved.id);
        try {
          await Promise.race([
            started.promise,
            processing.then(() => {
              throw new Error('The provider was not entered before processing ended.');
            }),
          ]);
          status(
            await app.inject({
              method: 'POST',
              url: `/conversations/${saved.conversationId}/takeover`,
              headers: headers(),
            }),
            200,
          );
          status(
            await app.inject({
              method: 'POST',
              url: `/conversations/${saved.conversationId}/resume`,
              headers: headers(),
            }),
            200,
          );
        } finally {
          pending.resolve({ output: faq });
        }
        const result = await processing;
        assert.equal(result.status, 'cancelled');
        assert.equal(
          (await pool.query('SELECT id FROM outbound_messages WHERE event_id=$1', [saved.id]))
            .rowCount,
          0,
        );
        assert.equal(
          (await pool.query('SELECT status FROM llm_runs WHERE event_id=$1', [saved.id])).rows[0]
            .status,
          'cancelled',
        );
        assert.equal(
          (await pool.query('SELECT id FROM messages WHERE id=$1', [saved.messageId])).rowCount,
          1,
        );
      },
    );

    await t.test(
      'global pause invalidates a deferred assistant result and preserves the received message',
      async () => {
        const pending = deferred<{ output: unknown }>();
        const started = deferred<void>();
        const target = options({
          provider: mockProvider(async () => {
            started.resolve();
            return pending.promise;
          }),
        });
        const saved = (await ingest(target, input())).event;
        const processing = target.process(saved.id);
        try {
          await Promise.race([
            started.promise,
            processing.then(() => {
              throw new Error('The provider was not entered before processing ended.');
            }),
          ]);
          const settings = await app.inject({
            method: 'GET',
            url: '/settings/assistant',
            headers: headers(),
          });
          status(settings, 200);
          status(
            await app.inject({
              method: 'PATCH',
              url: '/settings/assistant',
              headers: headers(),
              payload: { assistantPaused: true, expectedVersion: settings.json().version },
            }),
            200,
          );
          pending.resolve({ output: faq });
          assert.equal((await processing).status, 'cancelled');
          assert.equal(
            (await pool.query('SELECT id FROM outbound_messages WHERE event_id=$1', [saved.id]))
              .rowCount,
            0,
          );
          assert.equal(
            (await pool.query('SELECT id FROM messages WHERE id=$1', [saved.messageId])).rowCount,
            1,
          );
        } finally {
          pending.resolve({ output: faq });
          await processing;
          await pool.query(
            'UPDATE app_settings SET assistant_paused=false,version=version+1,updated_at=now() WHERE id=1',
          );
        }
      },
    );

    await t.test(
      'provider timeout aborts its signal and falls back to human review without losing input',
      async () => {
        let providerSignal: AbortSignal | undefined;
        const target = options({
          config: { ...config, llmTimeoutMs: 30 },
          provider: mockProvider(async (_input, signal) => {
            providerSignal = signal;
            return new Promise<never>(() => {});
          }),
        });
        const result = await process(target, input());
        assert.equal(result.status, 'human_required');
        assert.equal(result.reason, 'ASSISTANT_TIMEOUT');
        assert.equal(providerSignal?.aborted, true);
        assert.equal(result.orderId, null);
        const runRow = (
          await pool.query('SELECT status FROM llm_runs WHERE event_id=$1', [result.id])
        ).rows[0];
        assert.equal(runRow.status, 'timeout');
        assert.equal(
          (await pool.query('SELECT id FROM messages WHERE id=$1', [result.messageId])).rowCount,
          1,
        );
        assert.equal((await outbox(result)).status, 'suggested');
      },
    );

    await t.test(
      'invalid model fields, fabricated prices, unknown products and exhausted products create no orders',
      async () => {
        const order = {
          ...faq,
          intent: 'order',
          deliveryMode: 'retiro',
          items: [{ productId: product, quantity: 1, notes: '' }],
        };
        for (const output of [
          { ...order, totalClp: 1 },
          { ...order, items: [{ productId: product, quantity: 1, notes: '', unitPriceClp: 1 }] },
          { ...order, items: [{ productId: randomUUID(), quantity: 1, notes: '' }] },
          { ...order, items: [{ productId: unavailable, quantity: 1, notes: '' }] },
        ]) {
          const target = options({ provider: mockProvider(async () => ({ output })) });
          const result = await process(target, input({ text: 'Quiero hacer un pedido' }));
          assert.equal(result.status, 'human_required');
          assert.equal(result.orderId, null);
          assert.equal(
            (
              await pool.query('SELECT id FROM orders WHERE conversation_id=$1', [
                result.conversationId,
              ])
            ).rowCount,
            0,
          );
          assert.equal((await outbox(result)).status, 'suggested');
        }
      },
    );

    await t.test(
      'zero budgets persist denied runs across service instances without invoking the remote provider',
      async () => {
        let calls = 0;
        const provider = mockProvider(async () => {
          calls++;
          return { output: faq };
        }, 'fixture-remote');
        const deniedConfig = { ...config, dailyCallLimit: 0, dailyTokenLimit: 0 };
        const firstService = options({ config: deniedConfig, provider });
        const first = await process(firstService, input());
        assert.equal(first.status, 'human_required');
        assert.equal(first.reason, 'BUDGET_EXCEEDED');
        await firstService.process(first.id);
        const second = await process(options({ config: deniedConfig, provider }), input());
        assert.equal(second.status, 'human_required');
        assert.equal(calls, 0);
        const runs = await pool.query(
          'SELECT status,reserved_tokens FROM llm_runs WHERE event_id=ANY($1::uuid[])',
          [[first.id, second.id]],
        );
        assert.equal(runs.rowCount, 2);
        assert.ok(
          runs.rows.every((row) => row.status === 'budget_exceeded' && row.reserved_tokens === 0),
        );
      },
    );

    await t.test(
      'uncertain delivery requires explicit acknowledgement and retries never recreate a draft',
      async () => {
        for (const failure of ['DELIVERY_UNCERTAIN', 'DELIVERY_RESPONSE_INVALID']) {
          let calls = 0;
          const keys: string[] = [];
          const transport: ChannelTransport = {
            async send(delivery) {
              keys.push(delivery.operationKey);
              calls++;
              if (calls === 1)
                throw new ChannelAdapterError(failure, 'Synthetic uncertain provider outcome');
              return { state: 'sent', providerMessageId: `provider-${run}-${failure}` };
            },
          };
          const target = options({ transport });
          const event = await process(target, structured('whatsapp', { mode: 'live' }));
          assert.equal(event.status, 'completed');
          assert.ok(event.orderId);
          const pending = await outbox(event);
          assert.equal((await target.dispatch(pending.id)).status, 'uncertain');
          await assert.rejects(target.dispatch(pending.id), apiError(409, 'DELIVERY_UNCERTAIN'));
          assert.equal(calls, 1);
          assert.equal((await target.dispatch(pending.id, true)).status, 'sent');
          assert.equal((await target.dispatch(pending.id, true)).status, 'sent');
          assert.equal(calls, 2);
          assert.equal(keys[0], keys[1]);
          assert.equal(
            (
              await pool.query('SELECT id FROM orders WHERE conversation_id=$1', [
                event.conversationId,
              ])
            ).rowCount,
            1,
          );
          assert.equal(
            (
              await pool.query(
                "SELECT id FROM messages WHERE conversation_id=$1 AND direction='outbound'",
                [event.conversationId],
              )
            ).rowCount,
            1,
          );
        }
      },
    );

    await t.test(
      'an explicit provider rejection can be retried with the same outbox operation and no second order',
      async () => {
        let calls = 0;
        const target = options({
          transport: {
            async send() {
              if (++calls === 1)
                throw new ChannelAdapterError('DELIVERY_FAILED', 'Synthetic provider rejection');
              return { state: 'simulated', providerMessageId: null };
            },
          },
        });
        const event = await process(target, structured('whatsapp'));
        const pending = await outbox(event);
        assert.equal((await target.dispatch(pending.id)).status, 'failed');
        assert.equal((await target.dispatch(pending.id)).status, 'simulated');
        assert.equal(calls, 2);
        assert.equal(
          (
            await pool.query('SELECT id FROM orders WHERE conversation_id=$1', [
              event.conversationId,
            ])
          ).rowCount,
          1,
        );
      },
    );

    await t.test(
      'staff endpoints permit attention/admin and deny kitchen, including unsafe retry flags',
      async () => {
        status(
          await app.inject({ method: 'GET', url: '/channels/status', headers: headers('admin') }),
          200,
        );
        status(
          await app.inject({ method: 'GET', url: '/channels/events', headers: headers() }),
          200,
        );
        status(
          await app.inject({ method: 'GET', url: '/channels/status', headers: headers('cocina') }),
          403,
        );
        status(
          await app.inject({
            method: 'POST',
            url: '/channels/simulate',
            headers: headers('cocina'),
            payload: input(),
          }),
          403,
        );
        const event = (await ingest(service, input())).event;
        status(
          await app.inject({
            method: 'POST',
            url: `/channels/events/${event.id}/process`,
            headers: headers('cocina'),
          }),
          403,
        );
        status(
          await app.inject({
            method: 'POST',
            url: `/channels/events/${event.id}/process`,
            headers: headers(),
          }),
          200,
        );
        const pending = await outbox(event);
        status(
          await app.inject({
            method: 'GET',
            url: `/conversations/${event.conversationId}/outbound`,
            headers: headers(),
          }),
          200,
        );
        status(
          await app.inject({
            method: 'GET',
            url: `/conversations/${event.conversationId}/outbound`,
            headers: headers('cocina'),
          }),
          403,
        );
        status(
          await app.inject({
            method: 'POST',
            url: `/channels/outbound/${pending.id}/dispatch`,
            headers: headers(),
            payload: { acknowledgeUncertain: 'true' },
          }),
          422,
        );
        status(
          await app.inject({
            method: 'POST',
            url: `/channels/outbound/${pending.id}/dispatch`,
            headers: headers('cocina'),
          }),
          403,
        );
      },
    );

    await t.test(
      'interrupted processing is routed to review and interrupted sending is never blindly resent',
      async () => {
        const interrupted = (await ingest(service, input())).event;
        await pool.query(
          "UPDATE channel_events SET status='processing',processing_token=$2,lease_until=now()-interval '1 second',attempts=1 WHERE id=$1",
          [interrupted.id, randomUUID()],
        );
        await pool.query(
          "INSERT INTO llm_runs(event_id,provider,model,status) VALUES($1,'rules','fixture-recovery','running')",
          [interrupted.id],
        );
        const recovered = await service.process(interrupted.id);
        assert.equal(recovered.status, 'human_required');
        assert.equal(recovered.reason, 'PROCESSING_INTERRUPTED');
        assert.equal(
          (await pool.query('SELECT status FROM llm_runs WHERE event_id=$1', [interrupted.id]))
            .rows[0].status,
          'cancelled',
        );
        const event = await process(service, input());
        const pending = await outbox(event);
        await pool.query("UPDATE outbound_messages SET status='sending',attempts=1 WHERE id=$1", [
          pending.id,
        ]);
        await assert.rejects(service.dispatch(pending.id), apiError(409, 'DELIVERY_IN_PROGRESS'));
        await pool.query(
          "UPDATE outbound_messages SET updated_at=now()-interval '36 seconds' WHERE id=$1",
          [pending.id],
        );
        // tick() is intentionally global: first require no unrelated queued work,
        // and only cancel received fixture events that earlier tests did not process.
        const foreign = await pool.query(
          `SELECT id FROM channel_events WHERE id<>ALL($1::uuid[])
      AND (status='received' OR (status='processing' AND lease_until<now())) LIMIT 1`,
          [[...eventIds]],
        );
        assert.equal(
          foreign.rowCount,
          0,
          'Use an isolated test database without unrelated queued channel work.',
        );
        await pool.query(
          "UPDATE channel_events SET status='cancelled',reason='fixture_not_processed' WHERE id=ANY($1::uuid[]) AND status='received'",
          [[...eventIds]],
        );
        const sends: string[] = [];
        const recovery = options({
          transport: {
            async send(delivery) {
              sends.push(delivery.id);
              return { state: 'simulated', providerMessageId: null };
            },
          },
        });
        await recovery.tick();
        const row = (
          await pool.query('SELECT status,last_error FROM outbound_messages WHERE id=$1', [
            pending.id,
          ])
        ).rows[0];
        assert.equal(row.status, 'uncertain');
        assert.equal(row.last_error, 'DISPATCH_INTERRUPTED');
        assert.equal(sends.includes(pending.id), false);
        assert.equal(
          (
            await pool.query(
              "SELECT id FROM messages WHERE conversation_id=$1 AND direction='outbound'",
              [event.conversationId],
            )
          ).rowCount,
          0,
        );
      },
    );

    await t.test(
      'a catalog change during generation rebuilds the FAQ from current server prices',
      async () => {
        const started = deferred<void>();
        const response = deferred<{ output: AssistantOutput }>();
        const target = options({
          provider: mockProvider(async () => {
            started.resolve();
            return response.promise;
          }),
        });
        const event = (
          await ingest(target, input({ text: '¿Cuál es el precio de Producto fixture canal?' }))
        ).event;
        const work = target.process(event.id);
        await started.promise;
        try {
          await pool.query(
            'UPDATE products SET price_clp=3100,version=version+1,updated_at=now() WHERE id=$1',
            [product],
          );
          response.resolve({ output: faq });
          assert.equal((await work).status, 'completed');
          const prepared = await outbox(event);
          assert.match(prepared.body, /3\.100 CLP/);
          assert.doesNotMatch(prepared.body, /2\.500 CLP/);
        } finally {
          response.resolve({ output: faq });
          await work;
          await pool.query(
            'UPDATE products SET price_clp=2500,version=version+1,updated_at=now() WHERE id=$1',
            [product],
          );
        }
      },
    );

    await t.test(
      'a catalog change after preparation cancels dispatch without contacting a transport',
      async () => {
        let calls = 0;
        const target = options({
          transport: {
            async send() {
              calls++;
              return { state: 'simulated', providerMessageId: null };
            },
          },
        });
        const event = await process(target, input());
        const prepared = await outbox(event);
        try {
          await pool.query(
            'UPDATE products SET available=false,version=version+1,updated_at=now() WHERE id=$1',
            [product],
          );
          const cancelled = await target.dispatch(prepared.id);
          assert.equal(cancelled.status, 'cancelled');
          assert.equal(cancelled.lastError, 'CATALOG_CHANGED');
          assert.equal(calls, 0);
        } finally {
          await pool.query(
            'UPDATE products SET available=true,version=version+1,updated_at=now() WHERE id=$1',
            [product],
          );
        }
      },
    );

    await t.test(
      'a receipt arriving before the send response persists and reconciles without another callback',
      async () => {
        const providerId = `wamid.fixture.${randomUUID()}`;
        providerReceiptIds.push(providerId);
        const target = options({
          transport: {
            async send() {
              await target.recordProviderStatus(providerId, 'read');
              return { state: 'sent', providerMessageId: providerId };
            },
          },
        });
        const event = await process(
          target,
          input({ mode: 'live', externalCustomerId: `receipt-${run}` }),
        );
        const prepared = await outbox(event);
        const sent = await target.dispatch(prepared.id);
        assert.equal(sent.status, 'sent');
        assert.equal(sent.providerStatus, 'read');
        assert.equal((await target.outbound(event.conversationId))[0]!.providerStatus, 'read');
        await target.recordProviderStatus(providerId, 'sent');
        assert.equal(
          (await target.outbound(event.conversationId))[0]!.providerStatus,
          'read',
          'A late sent callback cannot regress a read receipt.',
        );
        assert.equal(
          (
            await pool.query('SELECT id FROM channel_receipts WHERE provider_message_id=$1', [
              providerId,
            ])
          ).rowCount,
          2,
        );
      },
    );

    await t.test(
      'WhatsApp callback verifies original bytes, configured phone and exact replay before ingesting live events',
      async () => {
        const secret = `synthetic-${run}`;
        const phone = '123456789012345';
        const enabled = createApp({
          pool,
          logger: false,
          channels: {
            config: {
              ...config,
              whatsappEnabled: true,
              whatsappAppSecret: secret,
              whatsappVerifyToken: 'synthetic-verify-token',
              whatsappPhoneNumberId: phone,
            },
          },
        });
        apps.push(enabled);
        status(
          await app.inject({
            method: 'GET',
            url: '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123',
          }),
          503,
        );
        const verify = await enabled.inject({
          method: 'GET',
          url: '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=synthetic-verify-token&hub.challenge=12345',
        });
        status(verify, 200);
        assert.equal(verify.body, '12345');
        const externalId = `wamid.${randomUUID()}`;
        const payload = {
          object: 'whatsapp_business_account',
          entry: [
            {
              changes: [
                {
                  field: 'messages',
                  value: {
                    metadata: { phone_number_id: phone },
                    messages: [
                      {
                        id: externalId,
                        from: `fixture-${run}`,
                        timestamp: '1700000000',
                        type: 'text',
                        text: { body: 'Hola' },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        };
        const raw = JSON.stringify(payload);
        const signed = (body: string) => ({
          'content-type': 'application/json',
          'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
        });
        status(
          await enabled.inject({
            method: 'POST',
            url: '/webhooks/whatsapp',
            headers: signed('different-bytes'),
            payload: raw,
          }),
          401,
        );
        const accepted = await enabled.inject({
          method: 'POST',
          url: '/webhooks/whatsapp',
          headers: signed(raw),
          payload: raw,
        });
        status(accepted, 200);
        const saved = await pool.query(
          "SELECT id FROM channel_events WHERE channel='whatsapp' AND mode='live' AND external_event_id=$1",
          [externalId],
        );
        assert.equal(saved.rowCount, 1);
        remember(await service.event(saved.rows[0].id));
        status(
          await enabled.inject({
            method: 'POST',
            url: '/webhooks/whatsapp',
            headers: signed(raw),
            payload: raw,
          }),
          200,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT id FROM channel_events WHERE channel='whatsapp' AND mode='live' AND external_event_id=$1",
              [externalId],
            )
          ).rowCount,
          1,
        );
        const wrongPhone = raw.replace(phone, '999999999');
        status(
          await enabled.inject({
            method: 'POST',
            url: '/webhooks/whatsapp',
            headers: signed(wrongPhone),
            payload: wrongPhone,
          }),
          422,
        );
        const state = await enabled.inject({
          method: 'GET',
          url: '/channels/status',
          headers: headers(),
        });
        status(state, 200);
        assert.equal(state.body.includes(secret), false);
        assert.equal(state.body.includes('synthetic-verify-token'), false);
      },
    );
  },
);

type EventDto = Awaited<ReturnType<ChannelService['event']>>;
function apiError(expectedStatus: number, expectedCode: string) {
  return (error: unknown) =>
    error instanceof ApiError && error.status === expectedStatus && error.code === expectedCode;
}
function status(response: { statusCode: number; body: string }, expected: number) {
  assert.equal(
    response.statusCode,
    expected,
    `Expected HTTP ${expected}, received ${response.statusCode}: ${response.body}`,
  );
}
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve,
  };
}
