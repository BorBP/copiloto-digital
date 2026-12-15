import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';
import { MarketplaceService } from '../src/marketplaces/service.js';
import { readMarketplaceConfig } from '../src/marketplaces/providers.js';
import { fingerprint } from '../src/database.js';

test('ChannelService.dispatch executes transport.send with zero open DB connections or transactions', async () => {
  const outboundId = '11111111-1111-4000-8000-000000000010';
  const eventId = '11111111-1111-4000-8000-000000000011';
  const conversationId = '11111111-1111-4000-8000-000000000012';
  const now = new Date('2026-11-10T12:00:00.000Z');
  const product = {
    id: '10000000-0000-4000-8000-000000000007',
    sku: 'DEMO-COMPLETO',
    name: 'Completo italiano',
    priceClp: 2800,
    available: true,
    version: 1,
    updatedAt: now.toISOString(),
  };
  const validCatalogHash = fingerprint([
    {
      id: product.id,
      name: product.name,
      priceClp: product.priceClp,
      available: product.available,
      version: product.version,
    },
  ]);

  let activeClients = 0;
  let openTransactions = 0;
  let observedDuringSend: { activeClients: number; openTransactions: number } | null = null;
  const outboundRow = {
    id: outboundId,
    event_id: eventId,
    conversation_id: conversationId,
    channel: 'whatsapp',
    mode: 'live',
    recipient: '56911112222',
    body: 'Hola, tenemos completo italiano disponible.',
    status: 'pending',
    operation_key: '11111111-1111-4000-8000-000000000099',
    attempts: 0,
    provider_message_id: null as string | null,
    provider_status: null as string | null,
    receipt_status: null as string | null,
    last_error: null as string | null,
    conversation_epoch: 1,
    settings_version: 1,
    catalog_hash: validCatalogHash,
    created_at: now,
    updated_at: now,
  };

  const runQuery = async (sql: string, values: unknown[] = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN') {
      openTransactions++;
      return { rows: [], rowCount: 0 };
    }
    if (q === 'COMMIT' || q === 'ROLLBACK') {
      openTransactions--;
      return { rows: [], rowCount: 0 };
    }
    if (q.startsWith('SET LOCAL ')) return { rows: [], rowCount: 0 };
    if (q.startsWith('SELECT * FROM outbound_messages WHERE id=$1'))
      return { rows: [{ ...outboundRow }], rowCount: 1 };
    if (q.includes('FROM outbound_messages o LEFT JOIN LATERAL'))
      return { rows: [{ ...outboundRow }], rowCount: 1 };
    if (q.startsWith('SELECT * FROM app_settings WHERE id=1')) {
      return {
        rows: [{ id: 1, assistant_paused: false, version: 1, estimated_minutes: 15 }],
        rowCount: 1,
      };
    }
    if (q.startsWith('SELECT * FROM conversations WHERE id=$1')) {
      return {
        rows: [{ id: conversationId, mode: 'automatic', automation_epoch: 1 }],
        rowCount: 1,
      };
    }
    if (q.startsWith('SELECT id,sku,name,price_clp')) return { rows: [product], rowCount: 1 };
    if (q.startsWith("UPDATE outbound_messages SET status='sending'")) {
      outboundRow.status = 'sending';
      outboundRow.attempts += 1;
      outboundRow.last_error = null;
      return { rows: [{ ...outboundRow }], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO messages')) {
      return { rows: [{ id: '11111111-1111-4000-8000-000000000077' }], rowCount: 1 };
    }
    if (q.startsWith('UPDATE outbound_messages SET status=$2,provider_message_id=$3')) {
      outboundRow.status = values[1] as string;
      outboundRow.provider_message_id = values[2] as string | null;
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE conversations SET updated_at=now()')) return { rows: [], rowCount: 1 };
    throw new Error('Consulta inesperada en ChannelService.dispatch: ' + q);
  };

  const pool = {
    query: runQuery,
    connect: async () => {
      activeClients++;
      let released = false;
      return {
        query: runQuery,
        release: () => {
          if (!released) {
            released = true;
            activeClients--;
          }
        },
      } as unknown as PoolClient;
    },
  } as unknown as Pool;

  const service = new ChannelService(pool, {
    config: readChannelConfig({}),
    transport: {
      async send() {
        observedDuringSend = { activeClients, openTransactions };
        return { state: 'sent', providerMessageId: 'wamid.synthetic.1' };
      },
    },
  });

  const result = await service.dispatch(outboundId);
  assert.equal(result.status, 'sent');
  assert.deepEqual(
    observedDuringSend,
    { activeClients: 0, openTransactions: 0 },
    'transport.send no debe ejecutarse manteniendo conexiones ni transacciones PostgreSQL abiertas.',
  );
});

test('MarketplaceService.dispatch executes transport.command with zero open DB connections or transactions', async () => {
  const commandId = '22222222-2222-4000-8000-000000000010';
  const marketOrderId = '22222222-2222-4000-8000-000000000011';
  const internalOrderId = '22222222-2222-4000-8000-000000000012';
  const now = new Date('2026-11-10T12:00:00.000Z');

  let activeClients = 0;
  let openTransactions = 0;
  let observedDuringCommand: { activeClients: number; openTransactions: number } | null = null;

  const commandRow = {
    id: commandId,
    marketplace_order_id: marketOrderId,
    actor_id: '22222222-2222-4000-8000-000000000099',
    action: 'accept',
    status: 'pending',
    attempts: 0,
    last_error: null as string | null,
    reason: '',
    created_at: now,
  };
  const marketRow = {
    id: marketOrderId,
    channel: 'uber_eats',
    environment: 'sandbox',
    store_id: 'store-demo',
    external_order_id: 'ext-order-1',
    order_id: internalOrderId,
    acceptance_status: 'pending',
    status: 'imported',
    snapshot: { providerData: {} },
  };

  const runQuery = async (sql: string, values: unknown[] = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN') {
      openTransactions++;
      return { rows: [], rowCount: 0 };
    }
    if (q === 'COMMIT' || q === 'ROLLBACK') {
      openTransactions--;
      return { rows: [], rowCount: 0 };
    }
    if (q.startsWith('SET LOCAL ')) return { rows: [], rowCount: 0 };
    if (q.startsWith('SELECT marketplace_order_id FROM marketplace_commands'))
      return { rows: [{ marketplace_order_id: marketOrderId }], rowCount: 1 };
    if (q.startsWith('SELECT * FROM marketplace_commands WHERE id=$1'))
      return { rows: [{ ...commandRow }], rowCount: 1 };
    if (q.startsWith('SELECT order_id FROM marketplace_orders WHERE id=$1'))
      return { rows: [{ order_id: internalOrderId }], rowCount: 1 };
    if (q.startsWith('SELECT channel,environment,store_id FROM marketplace_orders'))
      return { rows: [{ ...marketRow }], rowCount: 1 };
    if (q.startsWith('SELECT * FROM marketplace_orders WHERE id=$1'))
      return { rows: [{ ...marketRow }], rowCount: 1 };
    if (q.startsWith('SELECT status FROM orders WHERE id=$1'))
      return { rows: [{ status: 'pendiente_revision' }], rowCount: 1 };
    if (q.startsWith("UPDATE marketplace_commands SET status='sending'")) {
      commandRow.status = 'sending';
      commandRow.attempts += 1;
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith("UPDATE marketplace_commands SET status='sent'")) {
      commandRow.status = 'sent';
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('UPDATE marketplace_orders SET acceptance_status=$2')) {
      marketRow.acceptance_status = values[1] as string;
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('INSERT INTO marketplace_audit')) return { rows: [], rowCount: 1 };
    throw new Error('Consulta inesperada en MarketplaceService.dispatch: ' + q);
  };

  const pool = {
    query: runQuery,
    connect: async () => {
      activeClients++;
      let released = false;
      return {
        query: runQuery,
        release: () => {
          if (!released) {
            released = true;
            activeClients--;
          }
        },
      } as unknown as PoolClient;
    },
  } as unknown as Pool;

  const config = readMarketplaceConfig({
    UBER_EATS_ENABLED: 'true',
    UBER_EATS_CLIENT_ID: 'synthetic-client',
    UBER_EATS_CLIENT_SECRET: 'synthetic-secret',
    UBER_EATS_STORE_ID: 'store-demo',
  });
  const service = new MarketplaceService(pool, {
    config,
    workerEnabled: false,
    transport: {
      async command() {
        observedDuringCommand = { activeClients, openTransactions };
        return { providerReference: 'ref-1' };
      },
    },
  });

  const result = await service.dispatch(commandId);
  assert.equal(result.status, 'sent');
  assert.equal(marketRow.acceptance_status, 'accepted');
  assert.deepEqual(
    observedDuringCommand,
    { activeClients: 0, openTransactions: 0 },
    'transport.command no debe ejecutarse manteniendo conexiones ni transacciones PostgreSQL abiertas.',
  );
});
