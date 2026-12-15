import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { ChannelService } from '../src/channels/service.js';
import { readChannelConfig } from '../src/channels/config.js';
import type { AssistantProvider } from '../src/channels/assistant.js';

test('pending_order_version mismatch cancels event with CONVERSATION_CHANGED without forcing human mode', async () => {
  const eventId = '11111111-1111-4000-8000-000000000001';
  const conversationId = '22222222-2222-4000-8000-000000000002';
  const messageId = '33333333-3333-4000-8000-000000000003';
  const runId = '44444444-4444-4000-8000-000000000004';
  const now = new Date('2026-11-10T12:00:00.000Z');

  let conversationVersion = 1;
  let conversationMode: 'automatic' | 'human' = 'automatic';
  const eventState = {
    id: eventId,
    channel: 'whatsapp',
    mode: 'simulated',
    external_event_id: 'evt-concurrent-1',
    conversation_id: conversationId,
    message_id: messageId,
    status: 'received',
    processing_token: null as string | null,
    lease_until: null as Date | null,
    order_id: null as string | null,
    reason: '',
    attempts: 0,
    occurred_at: now,
    created_at: now,
    payload: {
      channel: 'whatsapp',
      mode: 'simulated',
      externalEventId: 'evt-concurrent-1',
      externalCustomerId: 'cliente-concurrente',
      occurredAt: now.toISOString(),
      text: 'Quiero 1 completo italiano para retiro',
    },
  };
  const llmRunUpdates: Array<{ sql: string; values: unknown[] }> = [];
  const humanUpdates: string[] = [];

  const runQuery = async (sql: string, values: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (
      normalized === 'BEGIN' ||
      normalized === 'COMMIT' ||
      normalized === 'ROLLBACK' ||
      normalized.startsWith('SET LOCAL ')
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('SELECT pg_advisory_xact_lock')) {
      return { rows: [{ pg_advisory_xact_lock: '' }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT * FROM channel_events WHERE id=$1')) {
      return { rows: [{ ...eventState }], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT status,processing_token FROM channel_events WHERE id=$1')) {
      return {
        rows: [{ status: eventState.status, processing_token: eventState.processing_token }],
        rowCount: 1,
      };
    }
    if (normalized.startsWith("UPDATE channel_events SET status='processing'")) {
      eventState.status = 'processing';
      eventState.processing_token = values[1] as string;
      eventState.attempts += 1;
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE channel_events SET status='cancelled'")) {
      const reasonMatch = normalized.match(/reason='([^']+)'/);
      eventState.status = 'cancelled';
      eventState.reason = reasonMatch ? reasonMatch[1] : String(values[1] ?? '');
      eventState.lease_until = null;
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE channel_events SET status='failed'")) {
      eventState.status = 'failed';
      eventState.reason = String(values[2] ?? '');
      eventState.lease_until = null;
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT * FROM app_settings WHERE id=1')) {
      return {
        rows: [{ id: 1, assistant_paused: false, estimated_minutes: 20, version: 1 }],
        rowCount: 1,
      };
    }
    if (normalized.startsWith('SELECT * FROM conversations WHERE id=$1')) {
      return {
        rows: [
          {
            id: conversationId,
            channel: 'whatsapp',
            mode: conversationMode,
            automation_epoch: 1,
            pending_order: null,
            pending_order_at: null,
            pending_order_epoch: 1,
            pending_order_version: conversationVersion,
          },
        ],
        rowCount: 1,
      };
    }
    if (normalized.includes("UPDATE conversations SET mode='human'")) {
      conversationMode = 'human';
      humanUpdates.push(normalized);
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT id,sku,name,price_clp')) {
      return {
        rows: [
          {
            id: '10000000-0000-4000-8000-000000000007',
            sku: 'DEMO-COMPLETO',
            name: 'Completo italiano',
            priceClp: 2800,
            available: true,
            version: 1,
            updatedAt: now.toISOString(),
          },
        ],
        rowCount: 1,
      };
    }
    if (normalized.startsWith('SELECT count(*)::int AS calls')) {
      return { rows: [{ calls: 0, tokens: '0' }], rowCount: 1 };
    }
    if (normalized.startsWith('INSERT INTO llm_runs')) {
      return { rows: [{ id: runId }], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE llm_runs')) {
      llmRunUpdates.push({ sql: normalized, values });
      return { rows: [], rowCount: 1 };
    }
    throw new Error('Consulta no simulada en test: ' + normalized);
  };

  const client = { query: runQuery, release: () => {} } as unknown as PoolClient;
  const pool = { query: runQuery, connect: async () => client } as unknown as Pool;

  // Simula otro evento concurrente que cambia pending_order_version mientras responde el proveedor.
  const provider: AssistantProvider = {
    name: 'rules',
    model: 'rules-v1',
    async generate() {
      conversationVersion = 2;
      return {
        output: {
          intent: 'order',
          items: [{ productId: '10000000-0000-4000-8000-000000000007', quantity: 1, notes: '' }],
          deliveryMode: 'retiro',
          deliveryAddress: null,
          missingFields: [],
          requiresHuman: false,
          reason: 'draft_ready',
          replyDraft: 'Pedido listo para revisión.',
        },
      };
    },
  };

  const service = new ChannelService(pool, { config: readChannelConfig({}), provider });
  const result = await service.process(eventId);

  assert.equal(result.status, 'cancelled');
  assert.equal(result.reason, 'CONVERSATION_CHANGED');
  assert.equal(conversationMode, 'automatic');
  assert.equal(humanUpdates.length, 0);
  assert.ok(
    llmRunUpdates.some(
      (u) =>
        u.sql.includes("status='cancelled'") && u.sql.includes("error_code='CONVERSATION_CHANGED'"),
    ),
    'Debe cancelar la corrida LLM con CONVERSATION_CHANGED igual que AUTOMATION_CHANGED.',
  );
});
