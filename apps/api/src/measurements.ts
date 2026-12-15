import type { Pool } from 'pg';
import type { MetricsQuery, UsefulResponse } from '@copiloto/contracts';
import type { Actor } from './auth.js';
import { transaction } from './database.js';
import { ApiError, notFound } from './errors.js';
import { messageDto } from './conversations.js';

// Mismo criterio que conversations.ts y order-progress.ts: una conversación es simulada
// solo si tiene eventos simulated y ninguno live/manual mezclado.
const simulatedConversationSql = (conversationColumn: string) =>
  `(EXISTS(SELECT 1 FROM channel_events ce WHERE ce.conversation_id=${conversationColumn} AND ce.mode='simulated')
    AND NOT EXISTS(SELECT 1 FROM channel_events ce WHERE ce.conversation_id=${conversationColumn} AND ce.mode<>'simulated'))`;

export async function markUsefulResponse(
  pool: Pool,
  actor: Actor,
  conversationId: string,
  id: string,
  input: UsefulResponse,
) {
  conversationId = conversationId.toLowerCase();
  id = id.toLowerCase();
  const responseId = input.responseMessageId.toLowerCase();
  return transaction(pool, async (client) => {
    // Global row order also covers two operators attempting different links concurrently.
    const result = await client.query(
      `SELECT * FROM messages WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[id, responseId]],
    );
    const query = result.rows.find((row) => row.id === id);
    const response = result.rows.find((row) => row.id === responseId);
    if (!query || query.conversation_id !== conversationId || !response) notFound('Mensaje');
    if (
      query.direction !== 'inbound' ||
      response.direction !== 'outbound' ||
      response.conversation_id !== conversationId
    ) {
      throw new ApiError(
        422,
        'INVALID_USEFUL_RESPONSE',
        'Vincula una consulta entrante con una respuesta saliente de la misma conversación.',
      );
    }
    const time = await client.query(
      `SELECT r.received_at >= q.received_at AS chronological
      FROM messages q JOIN messages r ON r.id=$2 WHERE q.id=$1`,
      [id, responseId],
    );
    if (!time.rows[0].chronological) {
      throw new ApiError(
        422,
        'INVALID_RESPONSE_TIME',
        'La respuesta no puede ser anterior a la consulta.',
      );
    }
    if (query.useful_response_message_id) {
      if (query.useful_response_message_id !== responseId) {
        throw new ApiError(
          409,
          'RESPONSE_ALREADY_ASSESSED',
          'La consulta ya tiene una respuesta útil evaluada.',
        );
      }
      return messageDto(query);
    }
    const updated = await client.query(
      `UPDATE messages SET
      first_useful_response_at=(SELECT received_at FROM messages WHERE id=$2),
      useful_response_message_id=$2,useful_response_marked_by=$3,useful_response_marked_at=now()
      WHERE id=$1 RETURNING *`,
      [id, responseId, actor.id],
    );
    return messageDto(updated.rows[0]);
  });
}

export async function getMetrics(pool: Pool, window: MetricsQuery = {}) {
  const from = window.from ? new Date(window.from).toISOString() : null;
  const to = window.to ? new Date(window.to).toISOString() : null;
  const scope = window.scope ?? 'operational';
  const messageScope = `($3='all' OR (($3='simulated')=${simulatedConversationSql('m.conversation_id')}))`;
  const orderScope = `($3='all' OR (($3='simulated')=(EXISTS(SELECT 1 FROM marketplace_orders mp WHERE mp.order_id=o.id AND mp.environment='sandbox')
    OR EXISTS(SELECT 1 FROM channel_events ce WHERE ce.order_id=o.id AND ce.mode='simulated')
    OR (o.conversation_id IS NOT NULL AND ${simulatedConversationSql('o.conversation_id')}))))`;
  const eventScope = `($3='all' OR (($3='simulated')=(e.mode='simulated')))`;
  const args = [from, to, scope];
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const orders = await client.query(
      `SELECT status,count(*)::int AS count FROM orders o
      WHERE ($1::timestamptz IS NULL OR created_at >= $1) AND ($2::timestamptz IS NULL OR created_at < $2) AND ${orderScope}
      GROUP BY status ORDER BY status`,
      args,
    );
    const orderAnalytics = (
      await client.query(
        `SELECT
      count(*)::int AS total_orders,
      count(*) FILTER (WHERE o.status='cancelado')::int AS cancelled_orders,
      count(*) FILTER (WHERE o.status='entregado')::int AS delivered_orders,
      COALESCE(sum(o.total_clp) FILTER (WHERE o.status='entregado'),0)::bigint AS delivered_revenue_clp,
      count(*) FILTER (WHERE o.confirmed_at IS NOT NULL AND o.preparing_at IS NOT NULL AND o.preparing_at >= o.confirmed_at)::int AS kitchen_wait_samples,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM o.preparing_at - o.confirmed_at))
        FILTER (WHERE o.confirmed_at IS NOT NULL AND o.preparing_at IS NOT NULL AND o.preparing_at >= o.confirmed_at) AS kitchen_wait_median_seconds,
      count(*) FILTER (WHERE o.preparing_at IS NOT NULL AND o.ready_at IS NOT NULL AND o.ready_at >= o.preparing_at)::int AS prep_samples,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM o.ready_at - o.preparing_at))
        FILTER (WHERE o.preparing_at IS NOT NULL AND o.ready_at IS NOT NULL AND o.ready_at >= o.preparing_at) AS prep_median_seconds,
      count(*) FILTER (WHERE o.ready_at IS NOT NULL AND o.delivered_at IS NOT NULL AND o.delivered_at >= o.ready_at)::int AS delivery_samples,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM o.delivered_at - o.ready_at))
        FILTER (WHERE o.ready_at IS NOT NULL AND o.delivered_at IS NOT NULL AND o.delivered_at >= o.ready_at) AS delivery_median_seconds
      FROM orders o
      WHERE ($1::timestamptz IS NULL OR o.created_at >= $1) AND ($2::timestamptz IS NULL OR o.created_at < $2) AND ${orderScope}`,
        args,
      )
    ).rows[0];
    const messages = await client.query(
      `SELECT count(*)::int AS total FROM messages m
      WHERE ($1::timestamptz IS NULL OR received_at >= $1) AND ($2::timestamptz IS NULL OR received_at < $2) AND ${messageScope}`,
      args,
    );
    // Filtra la cola humana actual según scope para no mezclar chats simulados en el tablero operativo.
    const currentQueue = await client.query(
      `SELECT count(*)::int AS count FROM conversations c
      WHERE c.mode='human' AND ($1='all' OR (($1='simulated')=${simulatedConversationSql('c.id')}))`,
      [scope],
    );
    const response = await client.query(
      `SELECT count(*)::int AS inbound,
      count(first_useful_response_at)::int AS samples,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_useful_response_at-received_at)) AS median_seconds,
      100.0*count(*) FILTER(WHERE first_useful_response_at-received_at < interval '60 seconds')/
        nullif(count(first_useful_response_at),0) AS percent_under_60
      FROM messages m WHERE direction='inbound' AND ($1::timestamptz IS NULL OR received_at >= $1)
        AND ($2::timestamptz IS NULL OR received_at < $2) AND ${messageScope}`,
      args,
    );
    const marketplaces = (
      await client.query(
        `SELECT count(*)::int AS total,count(order_id)::int AS imported,
      count(*) FILTER(WHERE status IN ('review','changed','failed'))::int AS review,
      count(*) FILTER(WHERE status='cancelled')::int AS cancelled,
      count(*) FILTER(WHERE environment='production')::int AS production,
      count(*) FILTER(WHERE environment='sandbox')::int AS sandbox
      FROM marketplace_orders WHERE ($1::timestamptz IS NULL OR created_at >= $1) AND ($2::timestamptz IS NULL OR created_at < $2)
      AND ($3='all' OR (($3='simulated')=(environment='sandbox')))`,
        args,
      )
    ).rows[0];
    const assistant = (
      await client.query(
        `SELECT count(*)::int AS received,
      count(*) FILTER(WHERE e.status='human_required')::int AS human,
      count(*) FILTER(WHERE e.status='failed')::int AS failed,
      count(o.id)::int AS prepared,
      count(*) FILTER(WHERE o.mode='simulated' AND o.status='simulated')::int AS simulated,
      count(*) FILTER(WHERE o.mode='live' AND o.status='sent')::int AS accepted,
      count(*) FILTER(WHERE o.mode='live' AND EXISTS(SELECT 1 FROM channel_receipts r WHERE r.channel=o.channel AND r.provider_message_id=o.provider_message_id AND r.status IN ('delivered','read')))::int AS delivered,
      count(*) FILTER(WHERE o.mode='live' AND EXISTS(SELECT 1 FROM channel_receipts r WHERE r.channel=o.channel AND r.provider_message_id=o.provider_message_id AND r.status='read'))::int AS read
      FROM channel_events e LEFT JOIN outbound_messages o ON o.event_id=e.id
      WHERE ($1::timestamptz IS NULL OR e.created_at >= $1) AND ($2::timestamptz IS NULL OR e.created_at < $2) AND ${eventScope}`,
        args,
      )
    ).rows[0];
    const stats = response.rows[0];
    const totalOrders = Number(orderAnalytics.total_orders);
    return {
      ordersTotal: orders.rows.reduce((sum: number, row) => sum + row.count, 0),
      ordersByStatus: orders.rows.map((row) => ({
        status: row.status as string,
        count: row.count as number,
      })),
      deliveredRevenueClp: Number(orderAnalytics.delivered_revenue_clp),
      cancellationRate:
        totalOrders === 0 ? null : Number(orderAnalytics.cancelled_orders) / totalOrders,
      orderSla: {
        kitchenWaitSeconds: {
          median:
            orderAnalytics.kitchen_wait_median_seconds === null
              ? null
              : Number(orderAnalytics.kitchen_wait_median_seconds),
          samples: orderAnalytics.kitchen_wait_samples as number,
        },
        prepSeconds: {
          median:
            orderAnalytics.prep_median_seconds === null
              ? null
              : Number(orderAnalytics.prep_median_seconds),
          samples: orderAnalytics.prep_samples as number,
        },
        deliverySeconds: {
          median:
            orderAnalytics.delivery_median_seconds === null
              ? null
              : Number(orderAnalytics.delivery_median_seconds),
          samples: orderAnalytics.delivery_samples as number,
        },
      },
      messagesTotal: messages.rows[0].total as number,
      conversationsAwaitingHuman: currentQueue.rows[0].count as number,
      scope,
      marketplaces: {
        recordsTotal: marketplaces.total,
        ordersAutoEntered: marketplaces.imported,
        reviewRecords: marketplaces.review,
        cancelledRecords: marketplaces.cancelled,
        productionRecords: marketplaces.production,
        sandboxRecords: marketplaces.sandbox,
        note: 'Registros y borradores importados; no acreditan aceptación comercial, entrega ni ahorro. Cohorte por recepción local.',
      },
      assistant: {
        receivedEvents: assistant.received,
        preparedResponses: assistant.prepared,
        humanRequiredEvents: assistant.human,
        failedEvents: assistant.failed,
        simulatedResponses: assistant.simulated,
        providerAcceptedResponses: assistant.accepted,
        providerDeliveredResponses: assistant.delivered,
        providerReadResponses: assistant.read,
        note: 'Preparada, aceptada por adaptador, entrega informada y resolución útil son medidas distintas. Contadores por evento recibido; no certifican resolución automática.',
      },
      usefulResponse: {
        samples: stats.samples as number,
        medianSeconds: stats.median_seconds === null ? null : Number(stats.median_seconds),
        percentUnder60: stats.percent_under_60 === null ? null : Number(stats.percent_under_60),
        inboundQueries: stats.inbound as number,
        unmeasuredQueries: stats.inbound - stats.samples,
        measurementCoveragePercent:
          stats.inbound === 0 ? null : (100 * stats.samples) / stats.inbound,
        timingSource: 'local_message_receipt',
      },
      period: { from, to, endExclusive: true },
      currentQueueScope:
        scope === 'all' ? 'all_current_conversations' : `${scope}_current_conversations`,
      evaluationNote:
        'Respuesta útil evaluada por el personal; tiempo entre registros locales, sin certificar entrega al proveedor. Automatización, ahorro, costos y ROI requieren evaluación del piloto.',
    };
  });
}
