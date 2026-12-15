import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type {
  AssistantSettingsUpdate,
  ConversationCreate,
  MessageCreate,
  SimulatedReply,
} from '@copiloto/contracts';
import type { Actor } from './auth.js';
import { fingerprint, transaction } from './database.js';
import { ApiError, expectVersion, notFound } from './errors.js';
import { prepareResumedOrder } from './channels/resume-order.js';

interface ConversationRow {
  id: string;
  channel: string;
  external_customer_id: string;
  mode: 'automatic' | 'human';
  assigned_to: string | null;
  created_at: Date;
  updated_at: Date;
  simulation?: boolean;
  pending_order?: unknown;
  pending_order_at?: Date | string | null;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  channel: string;
  external_message_id: string;
  direction: string;
  body: string;
  received_at: Date;
  first_useful_response_at: Date | null;
  useful_response_message_id: string | null;
  useful_response_marked_by: string | null;
  useful_response_marked_at: Date | null;
  created_at: Date;
}

interface SettingsRow {
  assistant_paused: boolean;
  estimated_minutes: number | null;
  version: number;
  updated_at: Date;
}

const conversation = (row: ConversationRow) => ({
  id: row.id,
  channel: row.channel,
  externalCustomerId: row.external_customer_id,
  mode: row.mode,
  assignedTo: row.assigned_to,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  ...(row.simulation === true ? { simulation: true } : {}),
});
const conversationSelect = `SELECT c.*,
  (c.channel='whatsapp' AND EXISTS(SELECT 1 FROM channel_events e WHERE e.conversation_id=c.id AND e.mode='simulated')
    AND NOT EXISTS(SELECT 1 FROM channel_events e WHERE e.conversation_id=c.id AND e.mode<>'simulated')) AS simulation
  FROM conversations c`;
export const messageDto = (row: MessageRow) => ({
  id: row.id,
  conversationId: row.conversation_id,
  channel: row.channel,
  externalMessageId: row.external_message_id,
  direction: row.direction,
  body: row.body,
  receivedAt: row.received_at.toISOString(),
  firstUsefulResponseAt: row.first_useful_response_at?.toISOString() ?? null,
  usefulResponse: row.useful_response_message_id
    ? {
        messageId: row.useful_response_message_id,
        markedBy: row.useful_response_marked_by!,
        markedAt: row.useful_response_marked_at!.toISOString(),
      }
    : null,
  createdAt: row.created_at.toISOString(),
});
const settings = (row: SettingsRow) => ({
  assistantPaused: row.assistant_paused,
  estimatedMinutes: row.estimated_minutes,
  version: row.version,
  updatedAt: row.updated_at.toISOString(),
});

export async function listConversations(pool: Pool, limit: number, offset: number) {
  const result = await pool.query(
    conversationSelect + ' ORDER BY c.updated_at DESC,c.id LIMIT $1 OFFSET $2',
    [limit, offset],
  );
  return result.rows.map(conversation);
}

export async function createConversation(pool: Pool, input: ConversationCreate) {
  return transaction(pool, async (client) => {
    const result = await client.query(
      `INSERT INTO conversations(channel,external_customer_id) VALUES($1,$2)
      ON CONFLICT(channel,external_customer_id) DO NOTHING RETURNING *`,
      [input.channel, input.externalCustomerId],
    );
    if (result.rowCount) return { data: conversation(result.rows[0]), replayed: false };
    const existing = await client.query(
      conversationSelect + ' WHERE c.channel=$1 AND c.external_customer_id=$2',
      [input.channel, input.externalCustomerId],
    );
    return { data: conversation(existing.rows[0]), replayed: true };
  });
}

export async function setConversationMode(
  pool: Pool,
  actor: Actor,
  id: string,
  mode: 'automatic' | 'human',
) {
  return transaction(pool, async (client) => {
    const settings = (
      await client.query('SELECT id,assistant_paused FROM app_settings WHERE id=1 FOR SHARE')
    ).rows[0];
    const before = (await client.query('SELECT * FROM conversations WHERE id=$1 FOR UPDATE', [id]))
      .rows[0];
    if (!before) notFound('Conversación');
    if (before.mode === mode && (mode === 'automatic' || before.assigned_to === actor.id))
      return conversation(
        (await client.query(conversationSelect + ' WHERE c.id=$1', [id])).rows[0],
      );
    const result = await client.query(
      'UPDATE conversations SET mode=$2,assigned_to=$3,automation_epoch=automation_epoch+1,updated_at=now() WHERE id=$1 RETURNING *',
      [id, mode, mode === 'human' ? actor.id : null],
    );
    if (!result.rowCount) notFound('Conversación');
    await client.query(
      "UPDATE outbound_messages SET status='cancelled',last_error='CONVERSATION_MODE_CHANGED',updated_at=now() WHERE conversation_id=$1 AND status IN ('pending','sending')",
      [id],
    );
    const data = conversation(
      (await client.query(conversationSelect + ' WHERE c.id=$1', [id])).rows[0],
    );
    if (mode === 'automatic' && data.simulation && !settings.assistant_paused) {
      const pending = await prepareResumedOrder(client, result.rows[0]);
      await client.query(
        `UPDATE conversations SET pending_order=$2::jsonb,pending_order_at=CASE WHEN $2::jsonb IS NULL THEN NULL ELSE now() END,
        pending_order_epoch=automation_epoch,pending_order_version=pending_order_version+1 WHERE id=$1`,
        [id, pending ? JSON.stringify(pending) : null],
      );
      await client.query(
        `INSERT INTO messages(conversation_id,channel,external_message_id,direction,body) VALUES($1,'whatsapp',$2,'outbound',$3)`,
        [
          id,
          'outbound:resume:' + randomUUID(),
          pending?.replyDraft ??
            'La atención automática está activa nuevamente. No se creó un pedido al reactivar. Para continuar, envíame el pedido completo con productos, cantidades y retiro o delivery.',
        ],
      );
    }
    return data;
  });
}

export async function listMessages(pool: Pool, id: string, limit: number, offset: number) {
  return transaction(pool, async (client) => {
    const exists = await client.query('SELECT id FROM conversations WHERE id=$1', [id]);
    if (!exists.rowCount) notFound('Conversación');
    const result = await client.query(
      'SELECT * FROM messages WHERE conversation_id=$1 ORDER BY received_at DESC,id LIMIT $2 OFFSET $3',
      [id, limit, offset],
    );
    return result.rows.map(messageDto);
  });
}

export async function createMessage(pool: Pool, id: string, input: MessageCreate) {
  return transaction(pool, async (client) => {
    const parent = await client.query('SELECT channel FROM conversations WHERE id=$1 FOR UPDATE', [
      id,
    ]);
    if (!parent.rowCount) notFound('Conversación');
    const channel = parent.rows[0].channel;
    const result = await client.query(
      `INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(channel,external_message_id) DO NOTHING RETURNING *`,
      [id, channel, input.externalMessageId, input.direction, input.body],
    );
    if (result.rowCount) {
      await client.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [id]);
      return { data: messageDto(result.rows[0]), replayed: false };
    }
    const existing = await client.query(
      'SELECT * FROM messages WHERE channel=$1 AND external_message_id=$2',
      [channel, input.externalMessageId],
    );
    const saved = existing.rows[0];
    if (
      saved.conversation_id !== id ||
      saved.body !== input.body ||
      saved.direction !== input.direction
    ) {
      throw new ApiError(
        409,
        'MESSAGE_ID_CONFLICT',
        'El identificador del mensaje ya fue usado con otros datos.',
      );
    }
    return { data: messageDto(saved), replayed: true };
  });
}

export async function replySimulated(pool: Pool, actor: Actor, id: string, input: SimulatedReply) {
  const key = input.externalMessageId.slice('human-sim:'.length);
  const operation = `reply-simulated:${id}`;
  return transaction(pool, async (client) => {
    // A waiting lifecycle/ingestion lock must not freeze an old snapshot when
    // the cluster's default isolation has been changed by an administrator.
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [actor.id, key]);
    const hash = fingerprint(input);
    const previous = await client.query(
      'SELECT operation,request_hash,response FROM api_operations WHERE actor_id=$1 AND idempotency_key=$2',
      [actor.id, key],
    );
    if (previous.rowCount) {
      const prior = previous.rows[0];
      if (prior.operation !== operation || prior.request_hash !== hash)
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'La clave de respuesta ya fue usada con otros datos.',
        );
      return { data: prior.response, replayed: true, delivery: 'simulated' as const };
    }
    // Match the settings -> conversation order used by channel processing and
    // takeover. Ingest also locks this conversation before appending its event.
    await client.query('SELECT id FROM app_settings WHERE id=1 FOR SHARE');
    const parent = await client.query(
      'SELECT channel,mode FROM conversations WHERE id=$1 FOR UPDATE',
      [id],
    );
    if (!parent.rowCount) notFound('Conversación');
    const events = await client.query(
      `SELECT
      EXISTS(SELECT 1 FROM channel_events WHERE conversation_id=$1 AND channel='whatsapp' AND mode='simulated') AS simulated,
      EXISTS(SELECT 1 FROM channel_events WHERE conversation_id=$1 AND mode<>'simulated') AS other`,
      [id],
    );
    if (parent.rows[0].channel !== 'whatsapp' || !events.rows[0].simulated || events.rows[0].other)
      throw new ApiError(
        409,
        'SIMULATED_CONVERSATION_REQUIRED',
        'Esta entrega sólo está disponible para una conversación de WhatsApp simulada.',
      );
    if (parent.rows[0].mode !== 'human')
      throw new ApiError(
        409,
        'HUMAN_TAKEOVER_REQUIRED',
        'Toma la conversación antes de responder al cliente virtual.',
      );
    const inserted = await client.query(
      `INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
      VALUES($1,'whatsapp',$2,'outbound',$3) ON CONFLICT(channel,external_message_id) DO NOTHING RETURNING *`,
      [id, input.externalMessageId, input.body],
    );
    // Only this actor's durable operation may replay a prior message. A UUID
    // collision from another conversation/actor cannot claim its authorship.
    if (!inserted.rowCount)
      throw new ApiError(
        409,
        'MESSAGE_ID_CONFLICT',
        'El identificador de respuesta ya fue utilizado.',
      );
    await client.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [id]);
    const data = {
      ...messageDto(inserted.rows[0]),
      delivery: 'simulated' as const,
      authoredBy: { id: actor.id, displayName: actor.displayName },
    };
    await client.query(
      'INSERT INTO api_operations(actor_id,idempotency_key,operation,request_hash,response) VALUES($1,$2,$3,$4,$5::jsonb)',
      [actor.id, key, operation, hash, JSON.stringify(data)],
    );
    return { data, replayed: false, delivery: 'simulated' as const };
  });
}

export async function getSettings(pool: Pool) {
  const result = await pool.query('SELECT * FROM app_settings WHERE id=1');
  if (!result.rowCount)
    throw new ApiError(
      503,
      'DATABASE_NOT_INITIALIZED',
      'Aplica las migraciones para inicializar la configuración.',
    );
  return settings(result.rows[0]);
}

export async function updateSettings(pool: Pool, input: AssistantSettingsUpdate) {
  return transaction(pool, async (client) => {
    const current = await client.query('SELECT * FROM app_settings WHERE id=1 FOR UPDATE');
    if (!current.rowCount)
      throw new ApiError(
        503,
        'DATABASE_NOT_INITIALIZED',
        'Aplica las migraciones antes de continuar.',
      );
    expectVersion(current.rows[0].version, input.expectedVersion);
    const updated = await client.query(
      `UPDATE app_settings SET assistant_paused=$1,estimated_minutes=$2,
      version=version+1,updated_at=now() WHERE id=1 RETURNING *`,
      [
        input.assistantPaused,
        input.estimatedMinutes === undefined
          ? current.rows[0].estimated_minutes
          : input.estimatedMinutes,
      ],
    );
    await client.query(
      "UPDATE outbound_messages SET status='cancelled',last_error='SETTINGS_CHANGED',updated_at=now() WHERE status IN ('pending','sending')",
    );
    return settings(updated.rows[0]);
  });
}
