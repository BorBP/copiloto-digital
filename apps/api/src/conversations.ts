import type { Pool } from 'pg';
import type { AssistantSettingsUpdate, ConversationCreate, MessageCreate } from '@copiloto/contracts';
import type { Actor } from './auth.js';
import { transaction } from './database.js';
import { ApiError, expectVersion, notFound } from './errors.js';

type Row = Record<string, any>;
const conversation = (row: Row) => ({ id: row.id as string, channel: row.channel as string,
  externalCustomerId: row.external_customer_id as string, mode: row.mode as 'automatic' | 'human',
  assignedTo: row.assigned_to as string | null, createdAt: row.created_at.toISOString() as string,
  updatedAt: row.updated_at.toISOString() as string });
const message = (row: Row) => ({ id: row.id as string, conversationId: row.conversation_id as string,
  channel: row.channel as string, externalMessageId: row.external_message_id as string,
  direction: row.direction as string, body: row.body as string, receivedAt: row.received_at.toISOString() as string,
  firstUsefulResponseAt: row.first_useful_response_at?.toISOString() ?? null, createdAt: row.created_at.toISOString() as string });
const settings = (row: Row) => ({ assistantPaused: row.assistant_paused as boolean,
  estimatedMinutes: row.estimated_minutes as number | null, version: row.version as number,
  updatedAt: row.updated_at.toISOString() as string });

export async function listConversations(pool: Pool, limit: number, offset: number) {
  const result = await pool.query('SELECT * FROM conversations ORDER BY updated_at DESC,id LIMIT $1 OFFSET $2', [limit, offset]);
  return result.rows.map(conversation);
}

export async function createConversation(pool: Pool, input: ConversationCreate) {
  return transaction(pool, async (client) => {
    const result = await client.query(`INSERT INTO conversations(channel,external_customer_id) VALUES($1,$2)
      ON CONFLICT(channel,external_customer_id) DO NOTHING RETURNING *`, [input.channel, input.externalCustomerId]);
    if (result.rowCount) return { data: conversation(result.rows[0]), replayed: false };
    const existing = await client.query('SELECT * FROM conversations WHERE channel=$1 AND external_customer_id=$2', [input.channel, input.externalCustomerId]);
    return { data: conversation(existing.rows[0]), replayed: true };
  });
}

export async function setConversationMode(pool: Pool, actor: Actor, id: string, mode: 'automatic' | 'human') {
  const result = await pool.query('UPDATE conversations SET mode=$2,assigned_to=$3,updated_at=now() WHERE id=$1 RETURNING *',
    [id, mode, mode === 'human' ? actor.id : null]);
  if (!result.rowCount) notFound('Conversación');
  return conversation(result.rows[0]);
}

export async function listMessages(pool: Pool, id: string, limit: number, offset: number) {
  return transaction(pool, async (client) => {
    const exists = await client.query('SELECT id FROM conversations WHERE id=$1', [id]);
    if (!exists.rowCount) notFound('Conversación');
    const result = await client.query('SELECT * FROM messages WHERE conversation_id=$1 ORDER BY received_at DESC,id LIMIT $2 OFFSET $3', [id, limit, offset]);
    return result.rows.map(message);
  });
}

export async function createMessage(pool: Pool, id: string, input: MessageCreate) {
  return transaction(pool, async (client) => {
    const parent = await client.query('SELECT channel FROM conversations WHERE id=$1 FOR UPDATE', [id]);
    if (!parent.rowCount) notFound('Conversación');
    const channel = parent.rows[0].channel;
    const result = await client.query(`INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(channel,external_message_id) DO NOTHING RETURNING *`,
      [id, channel, input.externalMessageId, input.direction, input.body]);
    if (result.rowCount) {
      await client.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [id]);
      return { data: message(result.rows[0]), replayed: false };
    }
    const existing = await client.query('SELECT * FROM messages WHERE channel=$1 AND external_message_id=$2', [channel, input.externalMessageId]);
    const saved = existing.rows[0];
    if (saved.conversation_id !== id || saved.body !== input.body || saved.direction !== input.direction) {
      throw new ApiError(409, 'MESSAGE_ID_CONFLICT', 'El identificador del mensaje ya fue usado con otros datos.');
    }
    return { data: message(saved), replayed: true };
  });
}

export async function getSettings(pool: Pool) {
  const result = await pool.query('SELECT * FROM app_settings WHERE id=1');
  if (!result.rowCount) throw new ApiError(503, 'DATABASE_NOT_INITIALIZED', 'Aplica las migraciones para inicializar la configuración.');
  return settings(result.rows[0]);
}

export async function updateSettings(pool: Pool, input: AssistantSettingsUpdate) {
  return transaction(pool, async (client) => {
    const current = await client.query('SELECT * FROM app_settings WHERE id=1 FOR UPDATE');
    if (!current.rowCount) throw new ApiError(503, 'DATABASE_NOT_INITIALIZED', 'Aplica las migraciones antes de continuar.');
    expectVersion(current.rows[0].version, input.expectedVersion);
    const updated = await client.query(`UPDATE app_settings SET assistant_paused=$1,estimated_minutes=$2,
      version=version+1,updated_at=now() WHERE id=1 RETURNING *`,
      [input.assistantPaused, input.estimatedMinutes === undefined ? current.rows[0].estimated_minutes : input.estimatedMinutes]);
    return settings(updated.rows[0]);
  });
}

export async function getMetrics(pool: Pool) {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const orders = await client.query('SELECT status,count(*)::int AS count FROM orders GROUP BY status ORDER BY status');
    const counts = await client.query(`SELECT (SELECT count(*)::int FROM messages) AS messages,
      (SELECT count(*)::int FROM conversations WHERE mode='human') AS human_conversations`);
    const response = await client.query(`SELECT count(*)::int AS samples,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_useful_response_at-received_at)) AS median_seconds,
      100.0*count(*) FILTER(WHERE first_useful_response_at-received_at < interval '60 seconds')/nullif(count(*),0) AS percent_under_60
      FROM messages WHERE direction='inbound' AND first_useful_response_at IS NOT NULL`);
    return {
      ordersTotal: orders.rows.reduce((sum: number, row: Row) => sum + row.count, 0),
      ordersByStatus: orders.rows.map((row: Row) => ({ status: row.status, count: row.count })),
      messagesTotal: counts.rows[0].messages as number, conversationsAwaitingHuman: counts.rows[0].human_conversations as number,
      usefulResponse: { samples: response.rows[0].samples as number,
        medianSeconds: response.rows[0].median_seconds === null ? null : Number(response.rows[0].median_seconds),
        percentUnder60: response.rows[0].percent_under_60 === null ? null : Number(response.rows[0].percent_under_60) },
      evaluationNote: 'El registro de mensajes no certifica respuesta útil. Ahorro, errores comparativos, costos y ROI requieren medición del piloto.',
    };
  });
}
