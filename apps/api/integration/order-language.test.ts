import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';
const source = process.env['TEST_DATABASE_URL'];
test(
  'natural WhatsApp orders survive clarification, restart and replay without duplicate drafts',
  { skip: !source },
  async (t) => {
    const name = 'copiloto_language_' + randomUUID().replaceAll('-', '');
    if (!/^copiloto_language_[a-f0-9]{32}$/.test(name)) throw Error('Unexpected database name');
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
      const config = readChannelConfig({});
      let service = new ChannelService(pool, { config });
      const customer = randomUUID();
      const events: string[] = [];
      const incoming = async (text: string, client = customer) => {
        const saved = await service.ingest({
          channel: 'whatsapp',
          mode: 'simulated',
          externalEventId: randomUUID(),
          externalCustomerId: client,
          occurredAt: new Date().toISOString(),
          text,
        });
        events.push(saved.event.id);
        const event = await service.process(saved.event.id);
        const responses = await service.outbound(event.conversationId);
        const output = responses.find((r) => r.eventId === event.id)!;
        return { event, output };
      };
      await t.test(
        'exact reported messages collect every product without sending the menu',
        async () => {
          const first = await incoming(
            'quiero dos handrolls de pollo y unas papas ademas de 3 bebidas',
          );
          assert.equal(first.event.status, 'completed');
          assert.equal(first.event.orderId, null);
          assert.equal(first.output.status, 'pending');
          assert.match(first.output.body, /Cuántas porciones/);
          assert.doesNotMatch(first.output.body, /Nuestra carta/);
          assert.equal(
            (
              await pool!.query('SELECT mode FROM conversations WHERE id=$1', [
                first.event.conversationId,
              ])
            ).rows[0].mode,
            'automatic',
          );
          // A new service instance demonstrates that context is in PostgreSQL.
          service = new ChannelService(pool!, { config });
          await incoming('3 bebidas de 350');
          const third = await incoming('3 bebidas de 350 ml');
          assert.equal(third.event.orderId, null);
          const final = await incoming('una porcion para retiro');
          assert.ok(final.event.orderId);
          const rows = await pool!.query(
            'SELECT quantity,product_id FROM order_items WHERE order_id=$1',
            [final.event.orderId],
          );
          assert.equal(rows.rowCount, 3);
          assert.equal(rows.rows.find((r) => r.product_id.endsWith('000000000005')).quantity, 3);
          const order = (
            await pool!.query('SELECT status,total_clp FROM orders WHERE id=$1', [
              final.event.orderId,
            ])
          ).rows[0];
          assert.equal(order.status, 'borrador');
          assert.equal(Number(order.total_clp), 13100);
          await service.process(final.event.id);
          await service.dispatch(final.output.id);
          await service.dispatch(final.output.id);
          assert.equal(
            (
              await pool!.query('SELECT count(*)::int AS n FROM orders WHERE conversation_id=$1', [
                final.event.conversationId,
              ])
            ).rows[0].n,
            1,
          );
          assert.equal(
            (
              await pool!.query('SELECT pending_order FROM conversations WHERE id=$1', [
                final.event.conversationId,
              ])
            ).rows[0].pending_order,
            null,
          );
        },
      );
      await t.test(
        'a second customer supplies delivery data without inheriting the first cart',
        async () => {
          const client = randomUUID();
          await incoming('3 bebidas de 350 ml', client);
          const missing = await incoming('delivery', client);
          assert.match(missing.output.body, /dirección completa/);
          const final = await incoming('delivery a Calle Ficticia 123', client);
          assert.ok(final.event.orderId);
          assert.equal(
            (
              await pool!.query('SELECT count(*)::int AS n FROM order_items WHERE order_id=$1', [
                final.event.orderId,
              ])
            ).rows[0].n,
            1,
          );
        },
      );
      await t.test(
        'reported typo/vegetarian/ellipsis order stays automatic and completes after clarification',
        async () => {
          const client = randomUUID();
          const first = await incoming(
            'quuero do hanrroll vegetarianos, 2 de pollo, 3 completos italianos y 7 bebidas, ademas cada orden con su porcion de papas para delivery',
            client,
          );
          assert.equal(first.event.status, 'completed');
          assert.equal(first.event.orderId, null);
          assert.equal(first.output.status, 'pending');
          assert.equal(
            (
              await pool!.query('SELECT mode FROM conversations WHERE id=$1', [
                first.event.conversationId,
              ])
            ).rows[0].mode,
            'automatic',
          );
          assert.match(first.output.body, /porciones de Papas fritas quieres en total/);
          const repeated = await incoming(
            'quiero do hanrroll vegetarianos, 2 de pollo, 3 completos italianos y 7 bebidas, ademas cada orden con su porcion de papas para delivery',
            client,
          );
          assert.equal(repeated.event.orderId, null);
          const final = await incoming('7 papas para delivery a Calle Ficticia 123', client);
          assert.ok(final.event.orderId);
          assert.equal(final.event.status, 'completed');
          const order = (
            await pool!.query('SELECT status,total_clp FROM orders WHERE id=$1', [
              final.event.orderId,
            ])
          ).rows[0];
          assert.equal(order.status, 'borrador');
          assert.equal(Number(order.total_clp), 47900);
          await service.process(final.event.id);
          assert.equal(
            (
              await pool!.query('SELECT count(*)::int AS n FROM orders WHERE conversation_id=$1', [
                first.event.conversationId,
              ])
            ).rows[0].n,
            1,
          );
        },
      );
      await t.test(
        'emoji proposal survives restart, waits for customer confirmation and creates only one draft',
        async () => {
          const client = randomUUID();
          const proposal = await incoming('2 🌭 y 1 🍟 y 3 🥤 para retiro', client);
          assert.equal(proposal.event.status, 'completed');
          assert.equal(proposal.event.orderId, null);
          assert.match(proposal.output.body, /sí, confirmo/);
          assert.equal(
            (
              await pool!.query(
                'SELECT count(*)::integer AS n FROM orders WHERE conversation_id=$1',
                [proposal.event.conversationId],
              )
            ).rows[0].n,
            0,
          );
          service = new ChannelService(pool!, { config });
          const menu = await incoming('menú', client);
          assert.equal(menu.event.orderId, null);
          assert.match(menu.output.body, /Nuestra carta/);
          const confirmed = await incoming('sí, confirmo', client);
          assert.ok(confirmed.event.orderId);
          const order = (
            await pool!.query('SELECT status,total_clp,confirmed_by FROM orders WHERE id=$1', [
              confirmed.event.orderId,
            ])
          ).rows[0];
          assert.equal(order.status, 'borrador');
          assert.equal(Number(order.total_clp), 11700);
          assert.equal(order.confirmed_by, null);
          await service.process(confirmed.event.id);
          await service.dispatch(confirmed.output.id);
          await service.dispatch(confirmed.output.id);
          assert.equal(
            (
              await pool!.query(
                'SELECT count(*)::integer AS n FROM orders WHERE conversation_id=$1',
                [proposal.event.conversationId],
              )
            ).rows[0].n,
            1,
          );
        },
      );
      await t.test(
        'ambiguous emoji variant is clarified automatically and expired confirmations cannot create orders',
        async () => {
          const client = randomUUID();
          const first = await incoming('2 🍣 y 1 🍟 para retiro', client);
          assert.equal(first.event.status, 'completed');
          assert.equal(first.event.orderId, null);
          const clarified = await incoming('Handroll de pollo', client);
          assert.equal(clarified.event.status, 'completed');
          assert.equal(clarified.event.orderId, null);
          assert.match(clarified.output.body, /sí, confirmo/);
          await pool!.query(
            "UPDATE conversations SET pending_order_at=now()-interval '31 minutes' WHERE id=$1",
            [first.event.conversationId],
          );
          const expired = await incoming('sí, confirmo', client);
          assert.equal(expired.event.orderId, null);
        },
      );
      await t.test('expired context does not resurrect a cart', async () => {
        const client = randomUUID();
        const first = await incoming('3 bebidas', client);
        await pool!.query(
          "UPDATE conversations SET pending_order_at=now()-interval '31 minutes' WHERE id=$1",
          [first.event.conversationId],
        );
        const next = await incoming('retiro', client);
        assert.equal(next.event.orderId, null);
        assert.equal(
          (
            await pool!.query('SELECT count(*)::int AS n FROM orders WHERE conversation_id=$1', [
              first.event.conversationId,
            ])
          ).rows[0].n,
          0,
        );
      });
      await t.test(
        'concurrent pending_order_version change cancels event with CONVERSATION_CHANGED without forcing human mode',
        async () => {
          const client = randomUUID();
          const saved = await service.ingest({
            channel: 'whatsapp',
            mode: 'simulated',
            externalEventId: randomUUID(),
            externalCustomerId: client,
            occurredAt: new Date().toISOString(),
            text: 'Quiero 1 completo italiano para retiro',
          });
          const racingService = new ChannelService(pool!, {
            config,
            provider: {
              name: 'rules',
              model: 'rules-v1',
              async generate() {
                await pool!.query(
                  'UPDATE conversations SET pending_order_version=pending_order_version+1 WHERE id=$1',
                  [saved.event.conversationId],
                );
                return {
                  output: {
                    intent: 'order',
                    items: [
                      { productId: '10000000-0000-4000-8000-000000000007', quantity: 1, notes: '' },
                    ],
                    deliveryMode: 'retiro',
                    deliveryAddress: null,
                    missingFields: [],
                    requiresHuman: false,
                    reason: 'draft_ready',
                    replyDraft: 'Borrador listo.',
                  },
                };
              },
            },
          });
          const processed = await racingService.process(saved.event.id);
          assert.equal(processed.status, 'cancelled');
          assert.equal(processed.reason, 'CONVERSATION_CHANGED');
          const conv = (
            await pool!.query('SELECT mode FROM conversations WHERE id=$1', [
              saved.event.conversationId,
            ])
          ).rows[0];
          assert.equal(conv.mode, 'automatic');
          const run = (
            await pool!.query('SELECT status,error_code FROM llm_runs WHERE event_id=$1', [
              saved.event.id,
            ])
          ).rows[0];
          assert.equal(run.status, 'cancelled');
          assert.equal(run.error_code, 'CONVERSATION_CHANGED');
        },
      );
    } finally {
      if (pool) await pool.end();
      if (/^copiloto_language_[a-f0-9]{32}$/.test(name))
        await maintenance.query('DROP DATABASE IF EXISTS "' + name + '"');
      await maintenance.end();
    }
  },
);
