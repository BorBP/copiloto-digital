import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

// Synthetic orders never alter an operational customer's queue position.
const simulated = `(EXISTS(SELECT 1 FROM channel_events e WHERE e.conversation_id=o.conversation_id AND e.mode='simulated')
  AND NOT EXISTS(SELECT 1 FROM channel_events e WHERE e.conversation_id=o.conversation_id AND e.mode<>'simulated'))`;
export const waitingQueueSql = `SELECT o.id,row_number() OVER (PARTITION BY ${simulated}
  ORDER BY o.confirmed_at NULLS LAST,o.id)::integer AS position FROM orders o WHERE o.status='confirmado'`;

// Llaves consultivas separadas para evitar que tráfico simulado bloquee cocina operativa.
const OPERATIONAL_QUEUE_LOCK = 2701041;
const SIMULATED_QUEUE_LOCK = 2701042;

// Orden estricto: app_settings -> candado consultivo por cola -> orders (ORDER BY id) -> conversations (ORDER BY id).
export async function lockKitchenQueue(
  client: PoolClient,
  orderId: string,
): Promise<{ simulated: boolean }> {
  await client.query('SELECT id FROM app_settings WHERE id=1 FOR SHARE');
  const result = await client.query(
    `SELECT (o.conversation_id IS NOT NULL AND ${simulated}) AS is_simulated FROM orders o WHERE o.id=$1`,
    [orderId],
  );
  if (!result.rowCount) return { simulated: false };
  const isSimulated = Boolean(result.rows[0].is_simulated);
  await client.query('SELECT pg_advisory_xact_lock($1)', [
    isSimulated ? SIMULATED_QUEUE_LOCK : OPERATIONAL_QUEUE_LOCK,
  ]);
  return { simulated: isSimulated };
}

export function progressText(
  order: { id: string; status: string; delivery_mode: string },
  position: number | null,
) {
  const title = 'Pedido #' + order.id.slice(0, 8).toUpperCase() + '\n\n';
  const messages: Record<string, string> = {
    confirmado: `Tu pedido está confirmado. Ocupa el puesto ${position} en la fila de espera de cocina. Te avisaremos cuando comience su preparación.`,
    preparando: 'Ya estamos preparando tu pedido en cocina. Te avisaremos cuando esté listo.',
    listo:
      order.delivery_mode === 'delivery'
        ? 'Tu pedido está listo y espera su salida con el repartidor. Te avisaremos cuando vaya en camino.'
        : 'Tu pedido está listo para retirar en el local.',
    en_reparto: 'Tu pedido salió con el repartidor y va en camino a tu dirección de entrega.',
    entregado:
      order.delivery_mode === 'delivery'
        ? 'Tu pedido fue marcado como entregado. ¡Gracias por tu compra!'
        : 'Tu pedido fue retirado en el local. ¡Gracias por tu compra!',
    cancelado:
      'Tu pedido fue cancelado. Si necesitas más información, contacta al equipo del local.',
    rechazado: 'El local no pudo aceptar tu pedido. Contacta al equipo para revisar alternativas.',
  };
  return messages[order.status] ? title + messages[order.status] : null;
}

export async function notifyOrderProgress(client: PoolClient, changedId: string) {
  // Son avisos simulados locales; las conversaciones reales o manuales nunca entran aquí.
  // Se confirman en la misma transacción del pedido para preservar atomicidad ante fallos.
  if (
    (await client.query('SELECT assistant_paused FROM app_settings WHERE id=1')).rows[0]
      ?.assistant_paused
  )
    return;
  const rows = (
    await client.query(
      `SELECT o.id,o.status,o.delivery_mode,o.conversation_id,
    o.customer_notification_status,o.customer_notification_position,q.position
    FROM orders o LEFT JOIN (${waitingQueueSql}) q ON q.id=o.id
    WHERE o.channel='whatsapp' AND o.conversation_id IS NOT NULL AND ${simulated}
      AND (o.status='confirmado' OR o.id=$1) ORDER BY o.id`,
      [changedId],
    )
  ).rows;
  const pending = rows
    .map((order) => {
      const position = order.position ?? null;
      const body = progressText(order, position);
      return { order, position, body };
    })
    .filter(
      ({ order, position, body }) =>
        Boolean(body) &&
        (order.customer_notification_status !== order.status ||
          order.customer_notification_position !== position),
    );
  if (!pending.length) return;
  // Bloquear siempre orders ORDER BY id antes de conversations ORDER BY id para eliminar riesgo de deadlock.
  const orderIds = [...new Set(pending.map(({ order }) => order.id as string))].sort();
  await client.query('SELECT id FROM orders WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [
    orderIds,
  ]);
  const conversationIds = [
    ...new Set(pending.map(({ order }) => order.conversation_id as string)),
  ].sort();
  const conversations = (
    await client.query(
      'SELECT id,mode FROM conversations WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [conversationIds],
    )
  ).rows;
  const conversationMode = new Map<string, string>(
    conversations.map((row) => [row.id as string, row.mode as string]),
  );
  for (const { order, position, body } of pending) {
    if (conversationMode.get(order.conversation_id) !== 'automatic') continue;
    await client.query(
      `INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
      VALUES($1,'whatsapp',$2,'outbound',$3)`,
      [order.conversation_id, 'outbound:order-status:' + randomUUID(), body],
    );
    await client.query(
      'UPDATE orders SET customer_notification_status=$2,customer_notification_position=$3 WHERE id=$1',
      [order.id, order.status, position],
    );
    await client.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [
      order.conversation_id,
    ]);
  }
}
