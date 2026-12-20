import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

// Synthetic orders never alter an operational customer's queue position.
const simulated = `(EXISTS(SELECT 1 FROM channel_events e WHERE e.conversation_id=o.conversation_id AND e.mode='simulated')
  AND NOT EXISTS(SELECT 1 FROM channel_events e WHERE e.conversation_id=o.conversation_id AND e.mode<>'simulated'))`;
export const waitingQueueSql = `SELECT o.id,row_number() OVER (PARTITION BY ${simulated}
  ORDER BY o.payment_confirmed_at,o.confirmed_at NULLS LAST,o.id)::integer AS position
  FROM orders o WHERE o.status='confirmado' AND o.payment_confirmed_at IS NOT NULL`;

// Always acquire settings -> queue -> order -> conversation. Every kitchen
// transition uses this lock, so two transitions cannot publish conflicting ranks.
export async function lockKitchenQueue(client: PoolClient) {
  await client.query('SELECT id FROM app_settings WHERE id=1 FOR SHARE');
  await client.query('SELECT pg_advisory_xact_lock(2701041)');
}

export function progressText(order: {id:string;status:string;delivery_mode:string}, position:number|null) {
  const title='Pedido #'+order.id.slice(0,8).toUpperCase()+'\n\n';
  const messages:Record<string,string>={
    confirmado:position === null
      ? 'Tu pedido está confirmado y queda pendiente de pago. Entrará a la fila de cocina cuando Atención confirme la recepción del dinero.'
      : `Tu pago está confirmado. Tu pedido ocupa el puesto ${position} en la fila de espera de cocina. Te avisaremos cuando comience su preparación.`,
    preparando:'Ya estamos preparando tu pedido en cocina. Te avisaremos cuando esté listo.',
    listo:order.delivery_mode==='delivery'?'Tu pedido está listo y espera su salida con el repartidor. Te avisaremos cuando vaya en camino.':'Tu pedido está listo para retirar en el local.',
    en_reparto:'Tu pedido salió con el repartidor y va en camino a tu dirección de entrega.',
    entregado:order.delivery_mode==='delivery'?'Tu pedido fue marcado como entregado. ¡Gracias por tu compra!':'Tu pedido fue retirado en el local. ¡Gracias por tu compra!',
    cancelado:'Tu pedido fue cancelado. Si necesitas más información, contacta al equipo del local.',
    rechazado:'El local no pudo aceptar tu pedido. Contacta al equipo para revisar alternativas.',
  };
  return messages[order.status]?title+messages[order.status]:null;
}

export async function notifyOrderProgress(client:PoolClient, changedId:string) {
  // These are local simulated deliveries, not provider calls. Live/manual chats
  // cannot enter this path. Persisting state and message in the order transaction
  // gives retry/restart durability without depending on a browser or worker.
  if((await client.query('SELECT assistant_paused FROM app_settings WHERE id=1')).rows[0]?.assistant_paused)return;
  const rows=(await client.query(`SELECT o.id,o.status,o.delivery_mode,o.conversation_id,
    o.customer_notification_status,o.customer_notification_position,q.position
    FROM orders o LEFT JOIN (${waitingQueueSql}) q ON q.id=o.id
    WHERE o.channel='whatsapp' AND o.conversation_id IS NOT NULL AND ${simulated}
      AND (o.status='confirmado' OR o.id=$1) ORDER BY o.conversation_id,o.id`,[changedId])).rows;
  for(const order of rows){
    const position=order.position??null;
    if(order.customer_notification_status===order.status&&order.customer_notification_position===position)continue;
    const body=progressText(order,position);if(!body)continue;
    const conversation=(await client.query('SELECT mode FROM conversations WHERE id=$1 FOR UPDATE',[order.conversation_id])).rows[0];
    if(conversation?.mode!=='automatic')continue;
    await client.query(`INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
      VALUES($1,'whatsapp',$2,'outbound',$3)`,[order.conversation_id,'outbound:order-status:'+randomUUID(),body]);
    await client.query('UPDATE orders SET customer_notification_status=$2,customer_notification_position=$3 WHERE id=$1',[order.id,order.status,position]);
    await client.query('UPDATE conversations SET updated_at=now() WHERE id=$1',[order.conversation_id]);
  }
}
