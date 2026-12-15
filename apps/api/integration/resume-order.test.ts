import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';
import { setConversationMode } from '../src/conversations.js';
import type { Actor } from '../src/auth.js';

const source = process.env['TEST_DATABASE_URL'];
test(
  'reactivating a simulated conversation recovers only a safe unhandled cart and asks fresh confirmation',
  { skip: !source },
  async (t) => {
    const name = 'copiloto_resume_' + randomUUID().replaceAll('-', '');
    const maintenance = new pg.Pool({ connectionString: source });
    let pool: pg.Pool | undefined;
    try {
      await maintenance.query('CREATE DATABASE "' + name + '"');
      const url = new URL(source!);
      url.pathname = '/' + name;
      pool = new pg.Pool({ connectionString: url.href });
      const directory = new URL('../../../db/migrations/', import.meta.url);
      for (const file of (await readdir(directory)).filter((f) => /^\d+_.*\.sql$/.test(f)).sort())
        await pool.query(await readFile(new URL(file, directory), 'utf8'));
      await pool.query(
        await readFile(new URL('../../../db/seeds/001_demo.sql', import.meta.url), 'utf8'),
      );
      const actor: Actor = {
        id: randomUUID(),
        username: 'resume_attention',
        displayName: 'Atención prueba',
        role: 'atencion',
      };
      await pool.query(
        'INSERT INTO users(id,username,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',
        [actor.id, actor.username, actor.displayName, actor.role, 'x'.repeat(64)],
      );
      let service = new ChannelService(pool, { config: readChannelConfig({}) });
      const incoming = async (
        text: string,
        customer: string,
        mode: 'simulated' | 'live' | 'manual' = 'simulated',
      ) => {
        const saved = await service.ingest({
          channel: 'whatsapp',
          mode,
          externalEventId: randomUUID(),
          externalCustomerId: customer,
          occurredAt: new Date().toISOString(),
          text,
        });
        const event = await service.process(saved.event.id);
        return {
          event,
          output: (await service.outbound(event.conversationId)).find(
            (o) => o.eventId === event.id,
          ),
        };
      };
      const toggle = (id: string, mode: 'human' | 'automatic') =>
        setConversationMode(pool!, actor, id, mode);
      const count = async (id: string) =>
        Number(
          (await pool!.query('SELECT count(*) FROM orders WHERE conversation_id=$1', [id])).rows[0]
            .count,
        );
      const notice = async (id: string) =>
        (
          await pool!.query(
            "SELECT body FROM messages WHERE conversation_id=$1 AND external_message_id LIKE 'outbound:resume:%' ORDER BY created_at DESC,id DESC",
            [id],
          )
        ).rows;
      const context = async (id: string) =>
        (await pool!.query('SELECT * FROM conversations WHERE id=$1', [id])).rows[0];

      await t.test(
        'exact reported pin and clarification remain automatic and create one draft only after yes',
        async () => {
          const customer = randomUUID();
          const first = await incoming('2 🌭, 2 🍟 y 2🥤 📍retiro', customer);
          assert.equal(first.event.status, 'completed');
          assert.equal(first.event.orderId, null);
          const clarified = await incoming(
            'solo era para referenciar el pedido a retiro',
            customer,
          );
          assert.equal(clarified.event.status, 'completed');
          const question = await incoming('tomaron entonces mi pedido', customer);
          assert.equal(question.event.status, 'completed');
          assert.equal(await count(first.event.conversationId), 0);
          const yes = await incoming('sip', customer);
          assert.ok(yes.event.orderId);
          assert.equal((await context(first.event.conversationId)).mode, 'automatic');
          assert.equal(
            Number(
              (await pool!.query('SELECT total_clp FROM orders WHERE id=$1', [yes.event.orderId]))
                .rows[0].total_clp,
            ),
            13000,
          );
          assert.equal(await count(first.event.conversationId), 1);
        },
      );
      await t.test(
        'manual handover preserves partial lines; concurrent resume emits once and invalidates old outbox',
        async () => {
          const customer = randomUUID();
          const first = await incoming(
            'quiero dos handrolls de pollo y unas papas ademas de 3 bebidas',
            customer,
          );
          const id = first.event.conversationId;
          await toggle(id, 'human');
          const blocked = await incoming('una porcion para retiro', customer);
          assert.equal(blocked.event.reason, 'HUMAN_TAKEOVER');
          await Promise.all([toggle(id, 'automatic'), toggle(id, 'automatic')]);
          assert.equal((await notice(id)).length, 1);
          assert.equal(await count(id), 0);
          const pending = await context(id);
          assert.equal(String(pending.pending_order_epoch), String(pending.automation_epoch));
          assert.ok(pending.pending_order.missingFields.includes('resumeConfirmation'));
          assert.deepEqual(pending.pending_order.missingFields, ['resumeConfirmation']);
          assert.equal(pending.pending_order.items.length, 3);
          assert.equal(
            (await service.outbound(id)).find((o) => o.id === first.output!.id)?.status,
            'cancelled',
          );
          // The blocked clarification is reflected in the proposal, but cannot
          // create the order until a new confirmation after resume.
          service = new ChannelService(pool!, { config: readChannelConfig({}) });
          const yes = await incoming('sí, confirmo', customer);
          assert.ok(yes.event.orderId);
          await service.process(yes.event.id);
          assert.equal(await count(id), 1);
          assert.equal(
            Number(
              (await pool!.query('SELECT total_clp FROM orders WHERE id=$1', [yes.event.orderId]))
                .rows[0].total_clp,
            ),
            13100,
          );
        },
      );
      await t.test(
        'a complete order typed during human mode becomes a proposal rather than an automatic draft on resume',
        async () => {
          const customer = randomUUID();
          const greeting = await incoming('hola', customer);
          const id = greeting.event.conversationId;
          await toggle(id, 'human');
          const blocked = await incoming('quiero 2 completos italianos para retiro', customer);
          assert.equal(blocked.event.status, 'human_required');
          const runsBefore = Number(
            (await pool!.query('SELECT count(*) FROM llm_runs')).rows[0].count,
          );
          await toggle(id, 'automatic');
          assert.equal(await count(id), 0);
          assert.match((await notice(id))[0].body, /2 x Completo italiano/);
          assert.equal(
            Number((await pool!.query('SELECT count(*) FROM llm_runs')).rows[0].count),
            runsBefore,
          );
          assert.equal((await service.process(blocked.event.id)).status, 'human_required');
          const yes = await incoming('confirmo', customer);
          assert.ok(yes.event.orderId);
          assert.equal(await count(id), 1);
        },
      );
      await t.test(
        'noncritical handoff retains the full cart; legacy lost context can be recovered without replaying messages',
        async () => {
          for (const legacy of [false, true]) {
            const customer = randomUUID();
            const first = await incoming('2 🌭, 2 🍟 y 2🥤 📍retiro', customer);
            const id = first.event.conversationId;
            const unknown = await incoming('detalle no reconocido', customer);
            assert.equal(unknown.event.status, 'human_required');
            if (legacy)
              await pool!.query(
                'UPDATE conversations SET pending_order=NULL,pending_order_at=NULL WHERE id=$1',
                [id],
              );
            else assert.equal((await context(id)).pending_order.items.length, 3);
            const eventsBefore = Number(
              (
                await pool!.query('SELECT count(*) FROM channel_events WHERE conversation_id=$1', [
                  id,
                ])
              ).rows[0].count,
            );
            await toggle(id, 'automatic');
            assert.equal((await context(id)).pending_order.items.length, 3);
            assert.match((await notice(id))[0].body, /13\.000 CLP/);
            assert.equal(await count(id), 0);
            assert.equal(
              Number(
                (
                  await pool!.query(
                    'SELECT count(*) FROM channel_events WHERE conversation_id=$1',
                    [id],
                  )
                ).rows[0].count,
              ),
              eventsBefore,
            );
            assert.equal(
              (await incoming('tomaron entonces mi pedido', customer)).event.status,
              'completed',
            );
            assert.ok((await incoming('sí', customer)).event.orderId);
            assert.equal(await count(id), 1);
          }
        },
      );
      await t.test(
        'expired carts and already-created orders cannot be recreated by resume or yes',
        async () => {
          for (const handled of [false, true]) {
            const customer = randomUUID();
            const first = await incoming(
              handled ? 'quiero 2 completos italianos para retiro' : '2 🌭 para retiro',
              customer,
            );
            const id = first.event.conversationId;
            await toggle(id, 'human');
            if (!handled) {
              await pool!.query(
                "UPDATE conversations SET pending_order_at=now()-interval '31 minutes' WHERE id=$1",
                [id],
              );
              await pool!.query(
                "UPDATE channel_events SET created_at=now()-interval '31 minutes' WHERE conversation_id=$1",
                [id],
              );
            }
            await toggle(id, 'automatic');
            assert.equal((await context(id)).pending_order, null);
            assert.equal((await incoming('sí, confirmo', customer)).event.orderId, null);
            assert.equal(await count(id), handled ? 1 : 0);
          }
        },
      );
      await t.test(
        'allergies and unavailable products block automatic recovery of a previous proposal',
        async () => {
          const customer = randomUUID();
          const first = await incoming('2 🌭 para retiro', customer);
          const id = first.event.conversationId;
          await incoming('soy alérgico al maní', customer);
          await toggle(id, 'automatic');
          assert.equal((await context(id)).pending_order, null);
          assert.equal(await count(id), 0);
          const other = randomUUID();
          const cart = await incoming('2 🌭 para retiro', other);
          await toggle(cart.event.conversationId, 'human');
          await pool!.query("UPDATE products SET available=false WHERE sku='DEMO-COMPLETO'");
          await toggle(cart.event.conversationId, 'automatic');
          assert.equal((await context(cart.event.conversationId)).pending_order, null);
          await pool!.query("UPDATE products SET available=true WHERE sku='DEMO-COMPLETO'");
          const changed = randomUUID();
          const original = await incoming('2 🌭 para retiro', changed);
          await incoming('quiero 2 handroll de camarón para retiro', changed);
          await toggle(original.event.conversationId, 'automatic');
          assert.equal(
            (await context(original.event.conversationId)).pending_order,
            null,
            'Do not substitute an older cart after a newer unavailable selection',
          );
        },
      );
      await t.test(
        'global pause and live/manual identities never emit a local resume delivery',
        async () => {
          for (const mode of ['simulated', 'live', 'manual'] as const) {
            const customer = randomUUID();
            const greeting = await incoming('hola', customer, mode);
            const id = greeting.event.conversationId;
            await toggle(id, 'human');
            if (mode === 'simulated')
              await pool!.query('UPDATE app_settings SET assistant_paused=true WHERE id=1');
            await toggle(id, 'automatic');
            assert.equal((await notice(id)).length, 0);
            assert.equal(await count(id), 0);
            await pool!.query('UPDATE app_settings SET assistant_paused=false WHERE id=1');
          }
        },
      );
    } finally {
      if (pool) await pool.end();
      assert.match(name, /^copiloto_resume_[a-f0-9]{32}$/);
      await maintenance.query('DROP DATABASE IF EXISTS "' + name + '"');
      await maintenance.end();
    }
  },
);
