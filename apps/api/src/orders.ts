import type { Pool, PoolClient } from 'pg';
import type {
  OrderDraft,
  OrderDraftUpdate,
  OrderStatus,
  ConfirmOrder,
  OrderTransition,
} from '@copiloto/contracts';
import type { Actor } from './auth.js';
import { command, fingerprint, transaction } from './database.js';
import { ApiError, expectVersion, notFound } from './errors.js';
import { lockKitchenQueue, notifyOrderProgress, waitingQueueSql } from './order-progress.js';

type DatabaseClient = Pool | PoolClient;
interface OrderRow {
  id: string;
  channel: string;
  external_order_id: string | null;
  conversation_id: string | null;
  status: OrderStatus;
  delivery_mode: string;
  delivery_address: string | null;
  notes: string;
  total_clp: number | string;
  version: number;
  created_by: string | null;
  confirmed_by: string | null;
  estimated_minutes: number | null;
  kitchen_position?: number | null;
  created_at: Date;
  updated_at: Date;
  confirmed_at: Date | null;
  preparing_at: Date | null;
  ready_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  dispatched_at: Date | null;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_clp: number;
  quantity: number;
  notes: string;
}

interface OrderMarketRow {
  id: string;
  order_id?: string;
  store_id: string;
  external_order_id: string;
  external_status: string;
  acceptance_status: string;
  status: string;
  snapshot: { currency?: string; moneyScale?: number; totalAmount?: number } | null;
}

interface ProductPriceRow {
  id: string;
  name: string;
  available?: boolean;
  price_clp: number;
  unit_price_clp?: number;
  quantity?: number;
}

interface OrderHistoryRow {
  id: string;
  from_status: string | null;
  to_status: string;
  actor_id: string | null;
  reason: string;
  created_at: Date;
}

const kitchenStatuses: OrderStatus[] = [
  'confirmado',
  'preparando',
  'listo',
  'en_reparto',
  'entregado',
];

export function assertOrderVisible(actor: Actor, status: OrderStatus): void {
  if (actor.role === 'cocina' && !kitchenStatuses.includes(status)) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Cocina solo puede consultar pedidos confirmados y su avance.',
    );
  }
}

export async function getOrder(client: DatabaseClient, id: string) {
  const result = await client.query<OrderRow>('SELECT * FROM orders WHERE id=$1', [id]);
  if (!result.rowCount) notFound('Pedido');
  const row = result.rows[0]!;
  // Evita materializar la cola confirmada y escanear channel_events en borradores o pedidos cerrados.
  if (row.status === 'confirmado') {
    const queue = await client.query<{ position: number | null }>(
      `SELECT position FROM (${waitingQueueSql}) q WHERE q.id=$1`,
      [id],
    );
    row.kitchen_position = queue.rows[0]?.position ?? null;
  } else {
    row.kitchen_position = null;
  }
  const items = await client.query<OrderItemRow>(
    'SELECT * FROM order_items WHERE order_id=$1 ORDER BY id',
    [id],
  );
  const market = (
    await client.query<OrderMarketRow>(
      'SELECT id,store_id,external_order_id,external_status,acceptance_status,status,snapshot FROM marketplace_orders WHERE order_id=$1',
      [id],
    )
  ).rows[0];
  return orderDto(row, items.rows, market);
}

function orderDto(row: OrderRow, items: OrderItemRow[], market?: OrderMarketRow) {
  const snapshot = market?.snapshot;
  return {
    id: row.id,
    channel: row.channel,
    externalOrderId: row.external_order_id,
    conversationId: row.conversation_id ?? null,
    status: row.status,
    deliveryMode: row.delivery_mode,
    deliveryAddress: row.delivery_address,
    notes: row.notes,
    totalClp: Number(row.total_clp),
    version: row.version,
    createdBy: row.created_by,
    confirmedBy: row.confirmed_by,
    estimatedMinutes: row.estimated_minutes,
    kitchenPosition: row.kitchen_position ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    confirmedAt: row.confirmed_at?.toISOString() ?? null,
    ...(market
      ? {
          marketplace: {
            id: market.id,
            storeId: market.store_id,
            externalOrderId: market.external_order_id,
            externalStatus: market.external_status,
            acceptanceStatus: market.acceptance_status,
            currency: snapshot?.currency ?? null,
            moneyScale: snapshot?.moneyScale ?? null,
            totalAmount: snapshot?.totalAmount ?? null,
            financialMismatch:
              !!snapshot &&
              (snapshot.currency !== 'CLP' ||
                snapshot.totalAmount! / snapshot.moneyScale! !== Number(row.total_clp)),
            reviewRequired: true,
            status: market.status,
          },
        }
      : {}),
    preparingAt: row.preparing_at?.toISOString() ?? null,
    readyAt: row.ready_at?.toISOString() ?? null,
    deliveredAt: row.delivered_at?.toISOString() ?? null,
    cancelledAt: row.cancelled_at?.toISOString() ?? null,
    dispatchedAt: row.dispatched_at?.toISOString() ?? null,
    items: items.map((item) => ({
      id: item.id,
      productId: item.product_id,
      productName: item.product_name,
      unitPriceClp: item.unit_price_clp,
      quantity: item.quantity,
      notes: item.notes,
    })),
  };
}

async function lockOrder(client: PoolClient, id: string): Promise<OrderRow> {
  const result = await client.query<OrderRow>('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
  if (!result.rowCount) notFound('Pedido');
  return result.rows[0]!;
}

async function pricedItems(client: PoolClient, items: OrderDraft['items']) {
  const ids = [...new Set(items.map((item) => item.productId))].sort();
  const result = await client.query<ProductPriceRow>(
    'SELECT id,name,price_clp FROM products WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE',
    [ids],
  );
  const products = new Map<string, ProductPriceRow>(result.rows.map((p) => [p.id, p]));
  if (products.size !== ids.length)
    throw new ApiError(422, 'UNKNOWN_PRODUCT', 'El pedido contiene un producto que no existe.');
  const lines = items.map((item) => ({ ...item, product: products.get(item.productId)! }));
  const total = lines.reduce(
    (sum, item) => sum + item.quantity * Number(item.product.price_clp),
    0,
  );
  if (!Number.isSafeInteger(total))
    throw new ApiError(422, 'INVALID_TOTAL', 'El importe del pedido excede el límite admitido.');
  return { lines, total };
}

async function saveLines(
  client: PoolClient,
  orderId: string,
  lines: Awaited<ReturnType<typeof pricedItems>>['lines'],
) {
  if (!lines.length) return;
  const payload = lines.map((item) => ({
    product_id: item.productId,
    product_name: item.product.name,
    unit_price_clp: Number(item.product.price_clp),
    quantity: item.quantity,
    notes: item.notes,
  }));
  // Inserta todas las líneas del pedido en un solo round-trip dentro de la transacción.
  await client.query(
    `INSERT INTO order_items(order_id,product_id,product_name,unit_price_clp,quantity,notes)
     SELECT $1::uuid,x.product_id,x.product_name,x.unit_price_clp,x.quantity,x.notes
     FROM jsonb_to_recordset($2::jsonb) AS x(
       product_id uuid,
       product_name text,
       unit_price_clp integer,
       quantity integer,
       notes text
     )`,
    [orderId, JSON.stringify(payload)],
  );
}

async function history(
  client: PoolClient,
  id: string,
  before: string | null,
  after: string,
  actor: Actor,
  reason = '',
) {
  await client.query(
    'INSERT INTO order_status_history(order_id,from_status,to_status,actor_id,reason) VALUES($1,$2,$3,$4,$5)',
    [id, before, after, actor.id, reason],
  );
}

export function createOrder(pool: Pool, actor: Actor, input: OrderDraft) {
  return command(pool, actor, input.idempotencyKey, 'create-order', input, (client) =>
    insertDraft(client, actor, input),
  );
}

// Shared transactional insert. Channel processing supplies an inactive technical
// identity and can only reach this draft operation; confirmation stays separate.
export async function insertDraft(client: PoolClient, actor: Actor, input: OrderDraft) {
  if (input.conversationId !== undefined) {
    const origin = await client.query('SELECT channel FROM conversations WHERE id=$1 FOR SHARE', [
      input.conversationId,
    ]);
    if (!origin.rowCount)
      throw new ApiError(422, 'UNKNOWN_CONVERSATION', 'La conversación de origen no existe.');
    if (origin.rows[0].channel !== input.channel) {
      throw new ApiError(
        422,
        'CONVERSATION_CHANNEL_MISMATCH',
        'El canal del pedido debe coincidir con su conversación de origen.',
      );
    }
  }
  const priced = await pricedItems(client, input.items);
  const result = await client.query(
    `INSERT INTO orders(channel,external_order_id,idempotency_key,delivery_mode,delivery_address,notes,total_clp,created_by,request_hash,conversation_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      input.channel,
      input.externalOrderId ?? null,
      input.idempotencyKey,
      input.deliveryMode,
      input.deliveryMode === 'delivery' ? input.deliveryAddress : null,
      input.notes,
      priced.total,
      actor.id,
      fingerprint(input),
      input.conversationId ?? null,
    ],
  );
  const id = result.rows[0].id as string;
  await saveLines(client, id, priced.lines);
  await history(client, id, null, 'borrador', actor);
  return getOrder(client, id);
}

export function updateDraft(pool: Pool, actor: Actor, id: string, input: OrderDraftUpdate) {
  return transaction(pool, async (client) => {
    const row = await lockOrder(client, id);
    expectVersion(row.version, input.expectedVersion);
    if (!['borrador', 'pendiente_revision'].includes(row.status)) {
      throw new ApiError(
        409,
        'ORDER_NOT_EDITABLE',
        'Solo se puede editar un pedido pendiente de confirmación.',
      );
    }
    const priced = await pricedItems(client, input.items);
    await client.query(
      `UPDATE orders SET delivery_mode=$2,delivery_address=$3,notes=$4,total_clp=$5,version=version+1,updated_at=now() WHERE id=$1`,
      [
        id,
        input.deliveryMode,
        input.deliveryMode === 'delivery' ? input.deliveryAddress : null,
        input.notes,
        priced.total,
      ],
    );
    await client.query('DELETE FROM order_items WHERE order_id=$1', [id]);
    await saveLines(client, id, priced.lines);
    return getOrder(client, id);
  });
}

export function confirmOrder(pool: Pool, actor: Actor, id: string, input: ConfirmOrder) {
  return command(
    pool,
    actor,
    input.idempotencyKey,
    `confirm-order:${id}`,
    input,
    async (client) => {
      const queue = await lockKitchenQueue(client, id);
      const row = await lockOrder(client, id);
      expectVersion(row.version, input.expectedVersion);
      if (!['borrador', 'pendiente_revision'].includes(row.status)) {
        throw new ApiError(
          409,
          'INVALID_TRANSITION',
          'Este pedido ya no está pendiente de confirmación.',
        );
      }
      const marketplace = (
        await client.query(
          'SELECT id,acceptance_status,status FROM marketplace_orders WHERE order_id=$1 FOR SHARE',
          [id],
        )
      ).rows[0];
      if (marketplace) {
        if (marketplace.acceptance_status !== 'accepted')
          throw new ApiError(
            409,
            'MARKETPLACE_ACCEPTANCE_REQUIRED',
            'Primero comprueba la aceptación del pedido en la plataforma.',
          );
        if (marketplace.status !== 'imported')
          throw new ApiError(
            409,
            'EXTERNAL_REVIEW_REQUIRED',
            'El pedido externo fue modificado o cancelado; requiere conciliación.',
          );
        if (!input.externalReviewAcknowledged)
          throw new ApiError(
            409,
            'EXTERNAL_REVIEW_REQUIRED',
            'Revisa los productos e importes originales de la plataforma antes de confirmar cocina.',
          );
      }
      const products = await client.query<ProductPriceRow>(
        `SELECT p.id,p.name,p.available,p.price_clp,i.unit_price_clp,i.quantity
      FROM products p JOIN order_items i ON i.product_id=p.id WHERE i.order_id=$1 ORDER BY p.id FOR SHARE OF p`,
        [id],
      );
      if (!products.rowCount)
        throw new ApiError(409, 'EMPTY_ORDER', 'El pedido no tiene productos.');
      if (products.rows.some((p) => !p.available)) {
        throw new ApiError(
          409,
          'PRODUCT_UNAVAILABLE',
          'Hay productos agotados. Revisa el pedido antes de confirmarlo.',
        );
      }
      if (products.rows.some((p) => p.price_clp !== p.unit_price_clp)) {
        throw new ApiError(
          409,
          'PRICE_CHANGED',
          'Cambió un precio del catálogo. Edita y revisa el resumen para aceptar el nuevo total.',
        );
      }
      const total = products.rows.reduce(
        (sum: number, p) => sum + Number(p.price_clp) * Number(p.quantity),
        0,
      );
      if (!Number.isSafeInteger(total) || total !== Number(row.total_clp)) {
        throw new ApiError(
          409,
          'TOTAL_MISMATCH',
          'El resumen debe recalcularse antes de confirmar.',
        );
      }
      const settings = await client.query('SELECT estimated_minutes FROM app_settings WHERE id=1');
      const minutes =
        input.estimatedMinutes === undefined
          ? (settings.rows[0]?.estimated_minutes ?? null)
          : input.estimatedMinutes;
      await client.query(
        `UPDATE orders SET status='confirmado',confirmed_by=$2,confirmed_at=clock_timestamp(),estimated_minutes=$3,version=version+1,updated_at=now() WHERE id=$1`,
        [id, actor.id, minutes],
      );
      await history(client, id, row.status, 'confirmado', actor);
      if (marketplace)
        await client.query(
          "INSERT INTO marketplace_audit(marketplace_order_id,actor_id,action,detail) VALUES($1,$2,'human_confirmed','Importes externos revisados; no se modifica el snapshot del proveedor.')",
          [marketplace.id, actor.id],
        );
      if (queue.simulated) await notifyOrderProgress(client, id);
      return getOrder(client, id);
    },
  );
}

const transitions: Record<OrderStatus, OrderStatus[]> = {
  borrador: ['pendiente_revision', 'rechazado', 'cancelado'],
  pendiente_revision: ['rechazado', 'cancelado'],
  confirmado: ['preparando', 'cancelado'],
  preparando: ['listo', 'cancelado'],
  listo: ['en_reparto', 'entregado', 'cancelado'],
  en_reparto: ['entregado', 'cancelado'],
  entregado: [],
  rechazado: [],
  cancelado: [],
};

export function transitionOrder(pool: Pool, actor: Actor, id: string, input: OrderTransition) {
  if (actor.role === 'cocina' && !['preparando', 'listo'].includes(input.status)) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Cocina solo puede iniciar preparación y marcar el pedido listo.',
    );
  }
  if (['rechazado', 'cancelado'].includes(input.status) && !input.reason.trim()) {
    throw new ApiError(422, 'REASON_REQUIRED', 'Indica el motivo del rechazo o cancelación.');
  }
  return command(
    pool,
    actor,
    input.idempotencyKey,
    `transition-order:${id}`,
    input,
    async (client) => {
      const queue = await lockKitchenQueue(client, id);
      const row = await lockOrder(client, id);
      expectVersion(row.version, input.expectedVersion);
      const before = row.status as OrderStatus;
      if (input.status === 'en_reparto' && row.delivery_mode !== 'delivery')
        throw new ApiError(
          409,
          'DELIVERY_REQUIRED',
          'Sólo un pedido para delivery puede salir a reparto.',
        );
      if (['preparando', 'listo', 'en_reparto', 'entregado'].includes(input.status)) {
        const marketplace = (
          await client.query(
            'SELECT acceptance_status,status FROM marketplace_orders WHERE order_id=$1 FOR SHARE',
            [id],
          )
        ).rows[0];
        if (
          marketplace &&
          (marketplace.acceptance_status !== 'accepted' || marketplace.status !== 'imported')
        )
          throw new ApiError(
            409,
            'EXTERNAL_REVIEW_REQUIRED',
            'El pedido externo cambió; revisa su estado antes de continuar cocina.',
          );
      }
      if (!transitions[before].includes(input.status))
        throw new ApiError(409, 'INVALID_TRANSITION', 'El cambio de estado no está permitido.');
      // Column names come exclusively from this fixed map, never from request input.
      const timestamp = {
        preparando: 'preparing_at',
        listo: 'ready_at',
        en_reparto: 'dispatched_at',
        entregado: 'delivered_at',
        cancelado: 'cancelled_at',
      }[input.status as 'preparando' | 'listo' | 'en_reparto' | 'entregado' | 'cancelado'];
      await client.query(
        `UPDATE orders SET status=$2,version=version+1,updated_at=now()${timestamp ? `,${timestamp}=now()` : ''} WHERE id=$1`,
        [id, input.status],
      );
      await history(client, id, before, input.status, actor, input.reason);
      if (queue.simulated) await notifyOrderProgress(client, id);
      return getOrder(client, id);
    },
  );
}

export async function listOrders(
  pool: Pool,
  actor: Actor,
  filter: { status?: OrderStatus; limit: number; offset: number },
) {
  if (filter.status) assertOrderVisible(actor, filter.status);
  const statuses = filter.status
    ? [filter.status]
    : actor.role === 'cocina'
      ? kitchenStatuses
      : null;
  return transaction(pool, async (client) => {
    // A coherent list and detail snapshot, including lines, during concurrent edits.
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const includeQueue = !filter.status || filter.status === 'confirmado';
    const orderSql = includeQueue
      ? `SELECT o.*,q.position AS kitchen_position FROM orders o LEFT JOIN (${waitingQueueSql}) q ON q.id=o.id WHERE ($1::text[] IS NULL OR o.status=ANY($1)) ORDER BY o.created_at DESC,o.id LIMIT $2 OFFSET $3`
      : `SELECT o.*,NULL::integer AS kitchen_position FROM orders o WHERE ($1::text[] IS NULL OR o.status=ANY($1)) ORDER BY o.created_at DESC,o.id LIMIT $2 OFFSET $3`;
    const result = await client.query<OrderRow>(orderSql, [statuses, filter.limit, filter.offset]);
    if (!result.rowCount) return [];
    const ids = result.rows.map((row) => row.id);
    const items = (
      await client.query<OrderItemRow>(
        'SELECT * FROM order_items WHERE order_id=ANY($1::uuid[]) ORDER BY order_id,id',
        [ids],
      )
    ).rows;
    const markets = (
      await client.query<OrderMarketRow>(
        'SELECT id,order_id,store_id,external_order_id,external_status,acceptance_status,status,snapshot FROM marketplace_orders WHERE order_id=ANY($1::uuid[])',
        [ids],
      )
    ).rows;
    const byOrder = new Map<string, OrderItemRow[]>();
    for (const item of items) {
      const lines = byOrder.get(item.order_id) ?? [];
      lines.push(item);
      byOrder.set(item.order_id, lines);
    }
    const byMarket = new Map(markets.map((row) => [row.order_id!, row]));
    return result.rows.map((row) => orderDto(row, byOrder.get(row.id) ?? [], byMarket.get(row.id)));
  });
}

export async function readOrder(pool: Pool, actor: Actor, id: string) {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const order = await getOrder(client, id);
    assertOrderVisible(actor, order.status);
    return order;
  });
}

export async function orderHistory(pool: Pool, actor: Actor, id: string) {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const order = await getOrder(client, id);
    assertOrderVisible(actor, order.status);
    const result = await client.query<OrderHistoryRow>(
      'SELECT * FROM order_status_history WHERE order_id=$1 ORDER BY created_at,id',
      [id],
    );
    return result.rows.map((row) => ({
      id: row.id,
      orderId: id,
      fromStatus: row.from_status,
      toStatus: row.to_status,
      actorId: row.actor_id,
      reason: row.reason,
      createdAt: row.created_at.toISOString(),
    }));
  });
}
