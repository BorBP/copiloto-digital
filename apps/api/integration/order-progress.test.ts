import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';
import { confirmOrder, transitionOrder, createOrder, getOrder } from '../src/orders.js';
import { setConversationMode } from '../src/conversations.js';
import type { Actor } from '../src/auth.js';

const source = process.env['TEST_DATABASE_URL'];
test(
  'local order progress reaches the right customer atomically without provider calls',
  { skip: !source },
  async (t) => {
    const name = 'copiloto_progress_' + randomUUID().replaceAll('-', '');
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
      const attention: Actor = {
        id: randomUUID(),
        username: 'progress_att',
        displayName: 'Atención test',
        role: 'atencion',
      };
      const kitchen: Actor = {
        id: randomUUID(),
        username: 'progress_kit',
        displayName: 'Cocina test',
        role: 'cocina',
      };
      for (const actor of [attention, kitchen])
        await pool.query(
          'INSERT INTO users(id,username,display_name,role,password_hash) VALUES($1,$2,$3,$4,$5)',
          [actor.id, actor.username, actor.displayName, actor.role, 'x'.repeat(64)],
        );
      const service = new ChannelService(pool, { config: readChannelConfig({}) });
      const incoming = async (mode = 'retiro') => {
        const saved = await service.ingest({
          channel: 'whatsapp',
          mode: 'simulated',
          externalEventId: randomUUID(),
          externalCustomerId: randomUUID(),
          occurredAt: new Date().toISOString(),
          text: 'Quiero 1 completo italiano para ' + mode,
        });
        const event = await service.process(saved.event.id);
        assert.ok(event.orderId);
        return getOrder(pool!, event.orderId!);
      };
      const confirm = async (order: Awaited<ReturnType<typeof getOrder>>) =>
        (
          await confirmOrder(pool!, attention, order.id, {
            idempotencyKey: randomUUID(),
            expectedVersion: order.version,
          })
        ).data;
      const move = async (
        id: string,
        status: 'preparando' | 'listo' | 'en_reparto' | 'entregado' | 'cancelado',
        actor = attention,
      ) => {
        const order = await getOrder(pool!, id);
        return (
          await transitionOrder(pool!, actor, id, {
            idempotencyKey: randomUUID(),
            expectedVersion: order.version,
            status,
            reason: status === 'cancelado' ? 'Prueba cancelación' : '',
          })
        ).data;
      };
      const notices = async (id: string) =>
        (
          await pool!.query(
            "SELECT body,external_message_id FROM messages WHERE conversation_id=$1 AND external_message_id LIKE 'outbound:order-status:%' ORDER BY created_at,id",
            [id],
          )
        ).rows;
      let first = await incoming('delivery a Calle Ficticia 123'),
        second = await incoming();
      await t.test(
        'confirmation and FIFO rank exclude operational orders and replay does not repeat notices',
        async () => {
          const manual = (
            await createOrder(pool!, attention, {
              channel: 'manual',
              idempotencyKey: randomUUID(),
              deliveryMode: 'retiro',
              items: [
                { productId: '10000000-0000-4000-8000-000000000007', quantity: 1, notes: '' },
              ],
              notes: '',
            })
          ).data;
          await confirm(manual);
          first = await confirm(first);
          second = await confirm(second);
          assert.equal(first.kitchenPosition, 1);
          assert.equal(second.kitchenPosition, 2);
          assert.match((await notices(second.conversationId!)).at(-1).body, /puesto 2/);
          const input = {
            idempotencyKey: randomUUID(),
            expectedVersion: first.version,
            status: 'preparando' as const,
            reason: '',
          };
          first = (await transitionOrder(pool!, kitchen, first.id, input)).data;
          assert.equal((await transitionOrder(pool!, kitchen, first.id, input)).replayed, true);
          assert.equal((await notices(first.conversationId!)).length, 2);
          assert.equal((await getOrder(pool!, second.id)).kitchenPosition, 1);
          assert.match((await notices(second.conversationId!)).at(-1).body, /puesto 1/);
          assert.ok(
            (await notices(first.conversationId!)).every((r) =>
              r.body.includes(first.id.slice(0, 8).toUpperCase()),
            ),
          );
        },
      );
      await t.test(
        'ready is distinct from departure; kitchen and pickup cannot dispatch',
        async () => {
          first = await move(first.id, 'listo', kitchen);
          assert.match((await notices(first.conversationId!)).at(-1).body, /espera su salida/);
          await assert.rejects(move(first.id, 'en_reparto', kitchen), { code: 'FORBIDDEN' });
          second = await move(second.id, 'preparando', kitchen);
          second = await move(second.id, 'listo', kitchen);
          await assert.rejects(move(second.id, 'en_reparto'), { code: 'DELIVERY_REQUIRED' });
          assert.match((await notices(second.conversationId!)).at(-1).body, /retirar en el local/);
          await move(second.id, 'entregado');
        },
      );
      await t.test(
        'a notification failure rolls back departure; retry commits one message and timestamp',
        async () => {
          const before = (await notices(first.conversationId!)).length;
          await pool!
            .query(`CREATE FUNCTION test_notice_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.external_message_id LIKE 'outbound:order-status:%' AND NEW.body LIKE '%salió con el repartidor%' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_notice_failure BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION test_notice_failure()`);
          await assert.rejects(move(first.id, 'en_reparto'));
          assert.equal((await getOrder(pool!, first.id)).status, 'listo');
          assert.equal((await notices(first.conversationId!)).length, before);
          await pool!.query(
            'DROP TRIGGER test_notice_failure ON messages; DROP FUNCTION test_notice_failure()',
          );
          const row = await getOrder(pool!, first.id);
          const input = {
            idempotencyKey: randomUUID(),
            expectedVersion: row.version,
            status: 'en_reparto' as const,
            reason: '',
          };
          first = (await transitionOrder(pool!, attention, first.id, input)).data;
          assert.ok(first.dispatchedAt);
          assert.equal(first.status, 'en_reparto');
          assert.equal((await transitionOrder(pool!, attention, first.id, input)).replayed, true);
          assert.equal((await notices(first.conversationId!)).length, before + 1);
          first = await move(first.id, 'entregado');
          assert.match(
            (await notices(first.conversationId!)).at(-1).body,
            /marcado como entregado/,
          );
          assert.deepEqual(
            (
              await pool!.query(
                'SELECT to_status FROM order_status_history WHERE order_id=$1 ORDER BY created_at,id',
                [first.id],
              )
            ).rows.map((r) => r.to_status),
            ['borrador', 'confirmado', 'preparando', 'listo', 'en_reparto', 'entregado'],
          );
        },
      );
      await t.test(
        'human takeover and global pause suppress automatic updates without stale replay',
        async () => {
          let human = await incoming();
          await setConversationMode(pool!, attention, human.conversationId!, 'human');
          human = await confirm(human);
          assert.equal((await notices(human.conversationId!)).length, 0);
          await setConversationMode(pool!, attention, human.conversationId!, 'automatic');
          await move(human.id, 'preparando', kitchen);
          assert.equal((await notices(human.conversationId!)).length, 1);
          assert.match((await notices(human.conversationId!))[0].body, /preparando/);
          let paused = await incoming();
          await pool!.query('UPDATE app_settings SET assistant_paused=true WHERE id=1');
          paused = await confirm(paused);
          await move(paused.id, 'preparando', kitchen);
          assert.equal((await notices(paused.conversationId!)).length, 0);
          await pool!.query('UPDATE app_settings SET assistant_paused=false WHERE id=1');
          await move(paused.id, 'listo', kitchen);
          assert.equal((await notices(paused.conversationId!)).length, 1);
          assert.match((await notices(paused.conversationId!))[0].body, /listo/);
        },
      );
      await t.test(
        'cancellation advances the next waiting customer and concurrent confirmations have distinct ranks',
        async () => {
          const a = await incoming(),
            b = await incoming();
          await Promise.all([confirm(a), confirm(b)]);
          const orders = await Promise.all([getOrder(pool!, a.id), getOrder(pool!, b.id)]);
          assert.deepEqual(orders.map((o) => o.kitchenPosition).sort(), [1, 2]);
          const head = orders.find((o) => o.kitchenPosition === 1)!,
            tail = orders.find((o) => o.kitchenPosition === 2)!;
          await move(head.id, 'cancelado');
          assert.match((await notices(head.conversationId!)).at(-1).body, /cancelado/);
          assert.equal((await getOrder(pool!, tail.id)).kitchenPosition, 1);
          assert.match((await notices(tail.conversationId!)).at(-1).body, /puesto 1/);
        },
      );
      await t.test(
        'live and mixed-source chats never receive a simulated status message',
        async () => {
          for (const mixed of [false, true]) {
            const live = await service.ingest({
              channel: 'whatsapp',
              mode: 'live',
              externalEventId: randomUUID(),
              externalCustomerId: randomUUID(),
              occurredAt: new Date().toISOString(),
              text: 'Synthetic live-shaped input; no provider contacted',
            });
            let order = (
              await createOrder(pool!, attention, {
                channel: 'whatsapp',
                conversationId: live.event.conversationId,
                idempotencyKey: randomUUID(),
                deliveryMode: 'retiro',
                items: [
                  { productId: '10000000-0000-4000-8000-000000000007', quantity: 1, notes: '' },
                ],
                notes: '',
              })
            ).data;
            if (mixed) {
              const saved = await service.ingest({
                channel: 'whatsapp',
                mode: 'simulated',
                externalEventId: randomUUID(),
                externalCustomerId: randomUUID(),
                occurredAt: new Date().toISOString(),
                text: 'menú',
              });
              const message = (
                await pool!.query(
                  "INSERT INTO messages(conversation_id,channel,external_message_id,direction,body) VALUES($1,'whatsapp',$2,'inbound','Synthetic mixed-source fixture') RETURNING id",
                  [order.conversationId, randomUUID()],
                )
              ).rows[0];
              await pool!.query(
                'UPDATE channel_events SET conversation_id=$1,message_id=$2 WHERE id=$3',
                [order.conversationId, message.id, saved.event.id],
              );
              assert.equal(
                (
                  await pool!.query(
                    'SELECT count(DISTINCT mode)::integer AS n FROM channel_events WHERE conversation_id=$1',
                    [order.conversationId],
                  )
                ).rows[0].n,
                2,
              );
            }
            order = await confirm(order);
            assert.equal((await notices(order.conversationId!)).length, 0);
          }
        },
      );
      await t.test(
        'schema hardening enforces pending_order invariants, notification statuses and hot-path indexes',
        async () => {
          const convId = (await pool!.query('SELECT id FROM conversations LIMIT 1')).rows[0]
            .id as string;
          const orderId = (await pool!.query('SELECT id FROM orders LIMIT 1')).rows[0].id as string;
          await assert.rejects(
            pool!.query(
              "UPDATE conversations SET pending_order='[]'::jsonb,pending_order_at=now() WHERE id=$1",
              [convId],
            ),
          );
          await assert.rejects(
            pool!.query(
              "UPDATE conversations SET pending_order='{}'::jsonb,pending_order_at=NULL WHERE id=$1",
              [convId],
            ),
          );
          await assert.rejects(
            pool!.query('UPDATE conversations SET pending_order_version=-1 WHERE id=$1', [convId]),
          );
          await assert.rejects(
            pool!.query(
              "UPDATE orders SET customer_notification_status='estado_invalido' WHERE id=$1",
              [orderId],
            ),
          );
          const indexes = (
            await pool!.query(
              "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname IN ('orders_confirmed_queue','channel_events_conversation_created_at')",
            )
          ).rows
            .map((r) => r.indexname)
            .sort();
          assert.deepEqual(indexes, [
            'channel_events_conversation_created_at',
            'orders_confirmed_queue',
          ]);
        },
      );
    } finally {
      if (pool) await pool.end();
      assert.match(name, /^copiloto_progress_[a-f0-9]{32}$/);
      await maintenance.query('DROP DATABASE IF EXISTS "' + name + '"');
      await maintenance.end();
    }
  },
);
