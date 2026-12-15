import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  marketplaceEventSchema,
  externalOrderInputSchema,
  orderDraftSchema,
  type MarketplaceEvent,
  type ExternalOrderInput,
  type MarketplaceMapping,
  type MarketplaceCommand,
  type MarketplaceChannel,
  type MarketplaceReconciliation,
} from '@copiloto/contracts';
import { fingerprint, transaction } from '../database.js';
import { ApiError, notFound } from '../errors.js';
import { insertDraft } from '../orders.js';
import type { Actor } from '../auth.js';
import {
  createMarketplaceTransport,
  readMarketplaceConfig,
  type MarketplaceTransport,
} from './providers.js';

interface MarketplaceEventRow {
  id: string;
  channel: string;
  environment: string;
  store_id: string;
  external_event_id: string;
  external_order_id: string;
  kind: string;
  status: string;
  reason: string;
  attempts: number;
  created_at: Date;
}

interface MarketplaceCommandRow {
  id: string;
  marketplace_order_id: string;
  action: string;
  status: string;
  attempts: number;
  last_error: string | null;
  reason: string;
  created_at: Date;
}

interface MarketplaceOrderRow {
  id: string;
  channel: string;
  environment: string;
  store_id: string;
  external_order_id: string;
  order_id: string | null;
  external_status: string;
  acceptance_status: string;
  status: string;
  review_reason: string;
  snapshot: ExternalOrderInput | null;
  updated_at: Date;
}

export interface MarketOptions {
  transport?: MarketplaceTransport;
  config?: ReturnType<typeof readMarketplaceConfig>;
  workerEnabled?: boolean;
}
const technicalActor: Actor = {
  id: '00000000-0000-4000-8000-000000000004',
  username: 'copiloto-assistant',
  displayName: 'Integración · solo borradores',
  role: 'atencion',
};
const eventDto = (row: MarketplaceEventRow) => ({
  id: row.id,
  channel: row.channel,
  environment: row.environment,
  storeId: row.store_id,
  externalEventId: row.external_event_id,
  externalOrderId: row.external_order_id,
  kind: row.kind,
  status: row.status,
  reason: row.reason,
  attempts: row.attempts,
  createdAt: row.created_at.toISOString(),
});
const commandDto = (row: MarketplaceCommandRow) => ({
  id: row.id,
  marketplaceOrderId: row.marketplace_order_id,
  action: row.action,
  status: row.status,
  attempts: row.attempts,
  lastError: row.last_error,
  reason: row.reason,
  createdAt: row.created_at.toISOString(),
});
const orderDto = (row: MarketplaceOrderRow) => {
  const snapshot = row.snapshot;
  return {
    id: row.id,
    channel: row.channel,
    environment: row.environment,
    storeId: row.store_id,
    externalOrderId: row.external_order_id,
    orderId: row.order_id,
    externalStatus: row.external_status,
    acceptanceStatus: row.acceptance_status,
    status: row.status,
    reviewReason: row.review_reason,
    currency: snapshot?.currency ?? null,
    moneyScale: snapshot?.moneyScale ?? null,
    totalAmount: snapshot?.totalAmount ?? null,
    items: snapshot?.items ?? [],
    canNotifyReady:
      row.channel === 'pedidosya' &&
      !!snapshot?.providerData &&
      typeof (snapshot.providerData.callbackUrls as Record<string, unknown> | undefined)
        ?.orderPreparedUrl === 'string',
    updatedAt: row.updated_at.toISOString(),
  };
};
const identity = (
  value: Pick<MarketplaceEvent, 'channel' | 'environment' | 'storeId' | 'externalOrderId'>,
) => [value.channel, value.environment, value.storeId, value.externalOrderId];
const commercialHash = (value: ExternalOrderInput) =>
  fingerprint({
    items: value.items,
    currency: value.currency,
    moneyScale: value.moneyScale,
    totalAmount: value.totalAmount,
    subtotalAmount: value.subtotalAmount,
    discountAmount: value.discountAmount,
    charges: value.charges,
    deliveryMode: value.deliveryMode,
    deliveryAddress: value.deliveryAddress,
    notes: value.notes,
  });
const audit = (
  client: PoolClient,
  id: string,
  action: string,
  detail = '',
  actor?: string,
  event?: string,
) =>
  client.query(
    'INSERT INTO marketplace_audit(marketplace_order_id,action,detail,actor_id,event_id) VALUES($1,$2,$3,$4,$5)',
    [id, action, detail, actor ?? null, event ?? null],
  );

export class MarketplaceService {
  readonly transport: MarketplaceTransport;
  readonly config: ReturnType<typeof readMarketplaceConfig>;
  readonly workerEnabled: boolean;
  constructor(
    readonly pool: Pool,
    options: MarketOptions = {},
  ) {
    this.config = options.config ?? readMarketplaceConfig();
    this.transport = options.transport ?? createMarketplaceTransport(this.config);
    this.workerEnabled =
      options.workerEnabled ?? process.env['MARKETPLACES_WORKER_ENABLED'] === 'true';
  }
  private assertEnvironment(row: {
    channel: string;
    environment: string;
    store_id?: string;
    storeId?: string;
  }) {
    const store = row.store_id ?? row.storeId;
    const configured =
      row.channel === 'uber_eats'
        ? this.config.uber.enabled &&
          this.config.uber.storeId === store &&
          this.config.uber.environment === row.environment
        : this.config.pedidosya.enabled &&
          this.config.pedidosya.remoteId === store &&
          (this.config.pedidosya.apiOrigin.includes('.stg.') ? 'sandbox' : 'production') ===
            row.environment;
    if (!configured)
      throw new ApiError(
        409,
        'ENVIRONMENT_MISMATCH',
        'La operación pertenece a otro local o entorno. No se envía al proveedor.',
      );
  }

  async ingest(raw: unknown) {
    const parsed = marketplaceEventSchema.safeParse(raw);
    if (!parsed.success)
      throw new ApiError(
        422,
        'INVALID_MARKETPLACE_EVENT',
        'El evento de la plataforma no tiene el formato esperado.',
      );
    const input = parsed.data;
    return transaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
        input.channel + ':' + input.environment + ':' + input.storeId,
        input.externalEventId,
      ]);
      const previous = await client.query(
        `SELECT * FROM marketplace_events WHERE channel=$1 AND environment=$2 AND store_id=$3 AND external_event_id=$4`,
        [input.channel, input.environment, input.storeId, input.externalEventId],
      );
      const hash = fingerprint(input);
      if (previous.rowCount) {
        if (previous.rows[0].request_hash !== hash)
          throw new ApiError(
            409,
            'EVENT_ID_CONFLICT',
            'El identificador del evento ya fue usado con otros datos.',
          );
        return { event: eventDto(previous.rows[0]), replayed: true };
      }
      const result = await client.query(
        `INSERT INTO marketplace_events(channel,environment,store_id,external_event_id,external_order_id,kind,request_hash,payload,occurred_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING *`,
        [
          input.channel,
          input.environment,
          input.storeId,
          input.externalEventId,
          input.externalOrderId,
          input.kind,
          hash,
          JSON.stringify(input),
          input.occurredAt,
        ],
      );
      // Acknowledge only after this transaction commits, before provider fetches.
      return { event: eventDto(result.rows[0]), replayed: false };
    });
  }

  async events(limit: number, offset: number) {
    return (
      await this.pool.query(
        'SELECT * FROM marketplace_events ORDER BY created_at DESC,id LIMIT $1 OFFSET $2',
        [limit, offset],
      )
    ).rows.map(eventDto);
  }
  async orders(limit: number, offset: number) {
    return (
      await this.pool.query(
        'SELECT * FROM marketplace_orders ORDER BY updated_at DESC,id LIMIT $1 OFFSET $2',
        [limit, offset],
      )
    ).rows.map(orderDto);
  }
  async commands(id: string) {
    const found = await this.pool.query('SELECT 1 FROM marketplace_orders WHERE id=$1', [id]);
    if (!found.rowCount) notFound('Pedido de plataforma');
    return (
      await this.pool.query(
        'SELECT * FROM marketplace_commands WHERE marketplace_order_id=$1 ORDER BY created_at DESC,id LIMIT 100',
        [id],
      )
    ).rows.map(commandDto);
  }
  async mappings(limit: number, offset: number) {
    return (
      await this.pool.query(
        `SELECT id,channel,environment,store_id AS "storeId",external_product_id AS "externalProductId",kind,
      product_id AS "productId",as_note AS "asNote",version FROM marketplace_product_mappings ORDER BY id LIMIT $1 OFFSET $2`,
        [limit, offset],
      )
    ).rows;
  }
  async map(actor: Actor, input: MarketplaceMapping) {
    return transaction(this.pool, async (client) => {
      if (input.kind === 'product' && input.asNote)
        throw new ApiError(
          422,
          'INVALID_MAPPING',
          'Un producto principal debe vincularse a un producto del catálogo.',
        );
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
        'mapping:' + input.channel + ':' + input.environment + ':' + input.storeId,
        input.externalProductId + ':' + input.kind,
      ]);
      const existing = await client.query(
        `SELECT * FROM marketplace_product_mappings WHERE channel=$1 AND environment=$2 AND store_id=$3 AND external_product_id=$4 AND kind=$5 FOR UPDATE`,
        [input.channel, input.environment, input.storeId, input.externalProductId, input.kind],
      );
      if (existing.rowCount && input.expectedVersion !== existing.rows[0].version)
        throw new ApiError(
          409,
          'VERSION_CONFLICT',
          'El vínculo cambió. Actualiza antes de editar.',
        );
      if (!existing.rowCount && input.expectedVersion !== undefined)
        throw new ApiError(409, 'VERSION_CONFLICT', 'El vínculo no existe.');
      const result = await client.query(
        `INSERT INTO marketplace_product_mappings(channel,environment,store_id,external_product_id,kind,product_id,as_note,updated_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(channel,environment,store_id,external_product_id,kind)
        DO UPDATE SET product_id=EXCLUDED.product_id,as_note=EXCLUDED.as_note,updated_by=EXCLUDED.updated_by,version=marketplace_product_mappings.version+1,updated_at=now()
        RETURNING id,version`,
        [
          input.channel,
          input.environment,
          input.storeId,
          input.externalProductId,
          input.kind,
          input.productId,
          input.asNote,
          actor.id,
        ],
      );
      return result.rows[0];
    });
  }

  async process(id: string) {
    const claim = await transaction(this.pool, async (client) => {
      const result = await client.query('SELECT * FROM marketplace_events WHERE id=$1 FOR UPDATE', [
        id,
      ]);
      if (!result.rowCount) notFound('Evento de plataforma');
      const row = result.rows[0];
      if (row.status === 'processing' && row.lease_until?.getTime() > Date.now())
        throw new ApiError(409, 'PROCESSING_IN_PROGRESS', 'El evento ya está procesándose.');
      if (!['received', 'processing'].includes(row.status)) return null;
      const token = randomUUID();
      await client.query(
        "UPDATE marketplace_events SET status='processing',processing_token=$2,lease_until=now()+interval '45 seconds',attempts=attempts+1,updated_at=now() WHERE id=$1",
        [id, token],
      );
      return { token, input: row.payload as MarketplaceEvent };
    });
    if (!claim) return;
    const { input, token } = claim;
    try {
      let snapshot = input.order;
      if (input.kind === 'order' && !snapshot) {
        this.assertEnvironment(input);
        if (!this.transport.fetchOrder) throw new Error('ORDER_DETAIL_UNAVAILABLE');
        snapshot = externalOrderInputSchema.parse(
          await this.transport.fetchOrder(
            input.storeId,
            input.externalOrderId,
            AbortSignal.timeout(10000),
          ),
        );
      }
      if (
        snapshot &&
        (snapshot.channel !== input.channel ||
          snapshot.storeId !== input.storeId ||
          snapshot.externalOrderId !== input.externalOrderId)
      )
        throw new Error('PROVIDER_IDENTITY_MISMATCH');
      await transaction(this.pool, async (client) => {
        const locked = await client.query(
          'SELECT * FROM marketplace_events WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (locked.rows[0].processing_token !== token || locked.rows[0].status !== 'processing')
          return;
        await client.query(
          `INSERT INTO marketplace_orders(channel,environment,store_id,external_order_id,last_occurred_at)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(channel,environment,store_id,external_order_id) DO NOTHING`,
          [...identity(input), input.occurredAt],
        );
        const parent = (
          await client.query(
            `SELECT * FROM marketplace_orders WHERE channel=$1 AND environment=$2 AND store_id=$3 AND external_order_id=$4 FOR UPDATE`,
            identity(input),
          )
        ).rows[0];
        // Store cancellation tombstones even if they precede the order detail.
        if (input.kind === 'cancelled') {
          await client.query(
            `UPDATE marketplace_orders SET status='cancelled',acceptance_status='cancelled',external_status=$2,
            review_reason='PROVIDER_CANCELLED',last_occurred_at=GREATEST(last_occurred_at,$3),updated_at=now() WHERE id=$1`,
            [parent.id, input.externalStatus ?? 'cancelled', input.occurredAt],
          );
          await client.query(
            "UPDATE marketplace_commands SET status='cancelled',last_error='PROVIDER_CANCELLED',updated_at=now() WHERE marketplace_order_id=$1 AND status IN ('pending','failed')",
            [parent.id],
          );
          await audit(
            client,
            parent.id,
            'provider_cancelled',
            'Revisar cocina si el pedido ya estaba confirmado.',
            undefined,
            id,
          );
        } else if (
          parent.status === 'cancelled' ||
          (parent.snapshot && parent.last_occurred_at.getTime() > Date.parse(input.occurredAt))
        ) {
          await audit(
            client,
            parent.id,
            'ignored_stale_event',
            'No se resucita un pedido cancelado ni se aplica un estado antiguo.',
            undefined,
            id,
          );
        } else if (snapshot) {
          const hash = commercialHash(snapshot);
          if (parent.snapshot_hash && parent.snapshot_hash !== hash) {
            // Original financial snapshot remains immutable. The event holds
            // the proposed amendment for explicit human reconciliation.
            await client.query(
              "UPDATE marketplace_orders SET status='changed',review_reason='EXTERNAL_ORDER_CHANGED',updated_at=now() WHERE id=$1",
              [parent.id],
            );
            await audit(
              client,
              parent.id,
              'provider_amendment',
              'Cambio conservado en el evento; requiere conciliación humana.',
              undefined,
              id,
            );
          } else {
            await client.query(
              `UPDATE marketplace_orders SET snapshot=COALESCE(snapshot,$2::jsonb),snapshot_hash=$3,external_status=$4,
              acceptance_status=CASE WHEN acceptance_status IN ('rejected','cancelled') THEN acceptance_status
                WHEN $5 IN ('rejected','cancelled') THEN $5 WHEN acceptance_status IN ('accepted','uncertain') THEN acceptance_status ELSE $5 END,
              last_occurred_at=GREATEST(last_occurred_at,$6),updated_at=now() WHERE id=$1`,
              [
                parent.id,
                JSON.stringify(snapshot),
                hash,
                snapshot.externalStatus,
                snapshot.acceptanceStatus ?? 'pending',
                input.occurredAt,
              ],
            );
            const current = {
              ...parent,
              snapshot: parent.snapshot ?? snapshot,
              snapshot_hash: hash,
            };
            await this.importDraft(client, current, id);
          }
        } else {
          // Unknown status strings are evidence, not implicit accept/cancel.
          await client.query(
            'UPDATE marketplace_orders SET external_status=$2,last_occurred_at=$3,updated_at=now() WHERE id=$1',
            [parent.id, input.externalStatus ?? 'unknown', input.occurredAt],
          );
          await audit(
            client,
            parent.id,
            'provider_status',
            input.externalStatus ?? 'unknown',
            undefined,
            id,
          );
        }
        await client.query(
          "UPDATE marketplace_events SET status='completed',lease_until=NULL,reason='',updated_at=now() WHERE id=$1",
          [id],
        );
      });
    } catch (error) {
      const retryable = ['55P03', '40P01', '40001'].includes(
        (error as { code?: string }).code ?? '',
      );
      await this.pool.query(
        "UPDATE marketplace_events SET status=$3,reason=$4,lease_until=NULL,updated_at=now() WHERE id=$1 AND processing_token=$2 AND status='processing'",
        [
          id,
          token,
          retryable ? 'received' : 'failed',
          retryable ? 'DATABASE_CONTENTION' : 'PROCESSING_FAILED',
        ],
      );
    }
  }

  private async importDraft(client: PoolClient, parent: MarketplaceOrderRow, eventId?: string) {
    if (parent.order_id) return;
    const snapshot = parent.snapshot as ExternalOrderInput;
    const mappings = (
      await client.query(
        `SELECT * FROM marketplace_product_mappings WHERE channel=$1 AND environment=$2 AND store_id=$3 ORDER BY id FOR SHARE`,
        [parent.channel, parent.environment, parent.store_id],
      )
    ).rows;
    const items: { productId: string; quantity: number; notes: string }[] = [];
    let missing = false;
    const mapLine = (external: string | null, kind: string) =>
      mappings.find((row) => row.external_product_id === external && row.kind === kind);
    for (const line of snapshot.items) {
      const mapping = mapLine(line.externalProductId, 'product');
      if (!mapping?.product_id || !Number.isInteger(line.quantity) || line.quantity > 100) {
        missing = true;
        continue;
      }
      const notes = [line.notes];
      for (const modifier of line.modifiers) {
        const mapped = mapLine(modifier.externalProductId, 'modifier');
        if (!mapped || !Number.isInteger(modifier.quantity) || modifier.quantity > 100) {
          missing = true;
          continue;
        }
        if (mapped.as_note)
          notes.push(
            modifier.quantity === 0 ? modifier.name : `${modifier.quantity} × ${modifier.name}`,
          );
        else {
          const quantity = modifier.quantity * line.quantity;
          if (quantity > 100) {
            missing = true;
            continue;
          }
          if (quantity > 0)
            items.push({
              productId: mapped.product_id,
              quantity,
              notes: `Modificador de ${line.name}`.slice(0, 500),
            });
        }
      }
      const note = notes.filter(Boolean).join(' · ');
      if (note.length > 500) missing = true;
      items.push({
        productId: mapping.product_id,
        quantity: line.quantity,
        notes: note.slice(0, 500),
      });
    }
    const reason =
      missing || items.length > 100
        ? 'PRODUCT_MAPPING_REQUIRED'
        : snapshot.deliveryMode === 'delivery' && !snapshot.deliveryAddress
          ? 'DELIVERY_ADDRESS_REQUIRED'
          : '';
    if (reason) {
      await client.query(
        "UPDATE marketplace_orders SET status='review',review_reason=$2,updated_at=now() WHERE id=$1",
        [parent.id, reason],
      );
      await audit(client, parent.id, 'import_needs_review', reason, undefined, eventId);
      return;
    }
    const account = await client.query('SELECT active FROM users WHERE id=$1', [technicalActor.id]);
    if (!account.rowCount || account.rows[0].active) throw new Error('TECHNICAL_IDENTITY_UNSAFE');
    const internalIdentity =
      'mp:' +
      fingerprint({
        channel: parent.channel,
        environment: parent.environment,
        storeId: parent.store_id,
        orderId: parent.external_order_id,
      });
    const draft = orderDraftSchema.parse({
      channel: parent.channel,
      externalOrderId: internalIdentity,
      idempotencyKey: parent.id,
      deliveryMode: snapshot.deliveryMode,
      ...(snapshot.deliveryAddress ? { deliveryAddress: snapshot.deliveryAddress } : {}),
      notes: snapshot.notes,
      items,
    });
    const saved = await insertDraft(client, technicalActor, draft);
    await client.query(
      "UPDATE orders SET status='pendiente_revision',version=version+1 WHERE id=$1",
      [saved.id],
    );
    await client.query(
      "INSERT INTO order_status_history(order_id,from_status,to_status,actor_id,reason) VALUES($1,'borrador','pendiente_revision',$2,'Importado; requiere revisión humana y aceptación comercial.')",
      [saved.id, technicalActor.id],
    );
    await client.query(
      "UPDATE marketplace_orders SET order_id=$2,status='imported',review_reason='HUMAN_CONFIRMATION_REQUIRED',updated_at=now() WHERE id=$1",
      [parent.id, saved.id],
    );
    await audit(
      client,
      parent.id,
      'draft_imported',
      'Importe del proveedor conservado separado de valoración interna.',
      undefined,
      eventId,
    );
  }

  async retryImport(id: string, actor: Actor) {
    return transaction(this.pool, async (client) => {
      const result = await client.query('SELECT * FROM marketplace_orders WHERE id=$1 FOR UPDATE', [
        id,
      ]);
      if (!result.rowCount) notFound('Pedido de plataforma');
      const row = result.rows[0];
      if (!row.snapshot || !['received', 'review'].includes(row.status))
        throw new ApiError(
          409,
          'IMPORT_NOT_RETRYABLE',
          'Este pedido requiere conciliación o ya fue importado.',
        );
      await this.importDraft(client, row);
      await audit(client, id, 'staff_retry_import', '', actor.id);
      return orderDto(
        (await client.query('SELECT * FROM marketplace_orders WHERE id=$1', [id])).rows[0],
      );
    });
  }

  async queueCommand(id: string, actor: Actor, input: MarketplaceCommand) {
    return transaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
        actor.id,
        input.idempotencyKey,
      ]);
      const hash = fingerprint({ id, ...input });
      const prior = await client.query(
        'SELECT * FROM marketplace_commands WHERE actor_id=$1 AND idempotency_key=$2',
        [actor.id, input.idempotencyKey],
      );
      if (prior.rowCount) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya fue usada con otros datos.');
        return commandDto(prior.rows[0]);
      }
      const result = await client.query('SELECT * FROM marketplace_orders WHERE id=$1 FOR UPDATE', [
        id,
      ]);
      if (!result.rowCount) notFound('Pedido de plataforma');
      const row = result.rows[0];
      if (
        ['cancelled', 'rejected', 'uncertain'].includes(row.acceptance_status) ||
        row.status === 'changed'
      )
        throw new ApiError(
          409,
          'EXTERNAL_REVIEW_REQUIRED',
          'Revisa el estado externo antes de operar.',
        );
      if (input.action === 'accept' && (!row.order_id || row.status !== 'imported'))
        throw new ApiError(
          409,
          'IMPORT_REQUIRED',
          'Resuelve los productos del pedido antes de aceptarlo.',
        );
      if (input.action === 'ready') {
        const internal = await client.query('SELECT status FROM orders WHERE id=$1', [
          row.order_id,
        ]);
        if (row.acceptance_status !== 'accepted' || internal.rows[0]?.status !== 'listo')
          throw new ApiError(
            409,
            'ORDER_NOT_READY',
            'Primero confirma aceptación y preparación interna.',
          );
      }
      const active = await client.query(
        "SELECT 1 FROM marketplace_commands WHERE marketplace_order_id=$1 AND status IN ('pending','sending','uncertain')",
        [id],
      );
      if (active.rowCount)
        throw new ApiError(
          409,
          'COMMAND_UNRESOLVED',
          'Resuelve la operación externa pendiente antes de crear otra.',
        );
      const created = await client.query(
        `INSERT INTO marketplace_commands(marketplace_order_id,actor_id,idempotency_key,request_hash,action,reason,status)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          id,
          actor.id,
          input.idempotencyKey,
          hash,
          input.action,
          input.reason,
          input.action === 'accept' && row.acceptance_status === 'accepted' ? 'sent' : 'pending',
        ],
      );
      await audit(client, id, 'command_queued', input.action, actor.id);
      return commandDto(created.rows[0]);
    });
  }

  async dispatch(id: string) {
    const initial = (
      await this.pool.query('SELECT marketplace_order_id FROM marketplace_commands WHERE id=$1', [
        id,
      ])
    ).rows[0];
    if (!initial) notFound('Operación de plataforma');
    // Fase 1 (transacción breve): valida estado interno/externo y entorno y reclama el comando como 'sending'
    // respetando el orden orders -> marketplace_orders -> marketplace_commands antes de soltar la conexión.
    const claim = await transaction(this.pool, async (client) => {
      const reference = (
        await client.query('SELECT order_id FROM marketplace_orders WHERE id=$1', [
          initial.marketplace_order_id,
        ])
      ).rows[0];
      const internal = reference?.order_id
        ? (
            await client.query('SELECT status FROM orders WHERE id=$1 FOR SHARE', [
              reference.order_id,
            ])
          ).rows[0]
        : undefined;
      const parent = (
        await client.query('SELECT * FROM marketplace_orders WHERE id=$1 FOR UPDATE', [
          initial.marketplace_order_id,
        ])
      ).rows[0];
      const found = await client.query(
        'SELECT * FROM marketplace_commands WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (!found.rowCount) notFound('Operación de plataforma');
      const row = found.rows[0];
      if (['sent', 'cancelled'].includes(row.status)) return null;
      if (['sending', 'uncertain'].includes(row.status)) {
        throw new ApiError(
          409,
          'DELIVERY_UNCERTAIN',
          'La operación externa requiere conciliación; no se reenvía automáticamente.',
        );
      }
      this.assertEnvironment(parent);
      if (
        ['cancelled', 'rejected', 'uncertain'].includes(parent.acceptance_status) ||
        parent.status === 'changed'
      ) {
        await client.query(
          "UPDATE marketplace_commands SET status='cancelled',last_error='EXTERNAL_STATE_CHANGED',updated_at=now() WHERE id=$1",
          [id],
        );
        return null;
      }
      if (
        (row.action === 'accept' &&
          !['borrador', 'pendiente_revision'].includes(internal?.status)) ||
        (row.action === 'ready' && internal?.status !== 'listo')
      ) {
        await client.query(
          "UPDATE marketplace_commands SET status='cancelled',last_error='INTERNAL_STATE_CHANGED',updated_at=now() WHERE id=$1",
          [id],
        );
        return null;
      }
      await client.query(
        "UPDATE marketplace_commands SET status='sending',attempts=attempts+1,updated_at=now() WHERE id=$1",
        [id],
      );
      return {
        marketplaceOrderId: row.marketplace_order_id as string,
        actorId: row.actor_id as string,
        action: row.action as 'accept' | 'reject' | 'ready',
        reason: row.reason as string,
        attempts: (row.attempts as number) + 1,
        channel: parent.channel as MarketplaceChannel,
        storeId: parent.store_id as string,
        externalOrderId: parent.external_order_id as string,
        providerData: parent.snapshot?.providerData,
      };
    });
    if (!claim)
      return commandDto(
        (await this.pool.query('SELECT * FROM marketplace_commands WHERE id=$1', [id])).rows[0],
      );
    try {
      // Fase 2 (sin conexión ni bloqueos DB): ejecuta la solicitud HTTP al proveedor.
      const result = await this.transport.command(
        {
          channel: claim.channel,
          storeId: claim.storeId,
          orderId: claim.externalOrderId,
          action: claim.action,
          reason: claim.reason,
          providerData: claim.providerData,
          remoteOrderId: claim.externalOrderId,
        },
        AbortSignal.timeout(8000),
      );
      // Fase 3 (transacción breve): persiste aceptación y auditoría sin sobreescribir cancelaciones concurrentes.
      await transaction(this.pool, async (client) => {
        const parent = (
          await client.query('SELECT * FROM marketplace_orders WHERE id=$1 FOR UPDATE', [
            claim.marketplaceOrderId,
          ])
        ).rows[0];
        const command = (
          await client.query('SELECT * FROM marketplace_commands WHERE id=$1 FOR UPDATE', [id])
        ).rows[0];
        if (!command || command.status !== 'sending' || command.attempts !== claim.attempts) return;
        await client.query(
          "UPDATE marketplace_commands SET status='sent',provider_reference=$2,last_error=NULL,updated_at=now() WHERE id=$1",
          [id, result.providerReference ?? null],
        );
        if (
          claim.action !== 'ready' &&
          !['cancelled', 'rejected'].includes(parent.acceptance_status)
        ) {
          await client.query(
            'UPDATE marketplace_orders SET acceptance_status=$2,updated_at=now() WHERE id=$1',
            [parent.id, claim.action === 'accept' ? 'accepted' : 'rejected'],
          );
        }
        await audit(client, parent.id, 'command_sent', claim.action, claim.actorId);
      });
    } catch (error) {
      const known = error as { uncertain?: boolean; code?: string };
      const uncertain = known.uncertain !== false;
      await transaction(this.pool, async (client) => {
        const row = (
          await client.query('SELECT * FROM marketplace_orders WHERE id=$1 FOR UPDATE', [
            claim.marketplaceOrderId,
          ])
        ).rows[0];
        await client.query(
          `UPDATE marketplace_commands SET status=$2,last_error=$3,updated_at=now() WHERE id=$1 AND status='sending' AND attempts=$4`,
          [
            id,
            uncertain ? 'uncertain' : 'failed',
            uncertain ? 'PROVIDER_RESULT_UNCERTAIN' : 'PROVIDER_REJECTED',
            claim.attempts,
          ],
        );
        if (
          uncertain &&
          claim.action !== 'ready' &&
          !['cancelled', 'rejected'].includes(row.acceptance_status)
        ) {
          await client.query(
            "UPDATE marketplace_orders SET acceptance_status='uncertain',review_reason='COMMAND_RECONCILIATION_REQUIRED',updated_at=now() WHERE id=$1",
            [row.id],
          );
        }
      });
    }
    return commandDto(
      (await this.pool.query('SELECT * FROM marketplace_commands WHERE id=$1', [id])).rows[0],
    );
  }

  async retryEvent(id: string) {
    const result = await this.pool.query(
      "UPDATE marketplace_events SET status='received',reason='',updated_at=now() WHERE id=$1 AND status='failed' RETURNING id",
      [id],
    );
    if (!result.rowCount)
      throw new ApiError(409, 'EVENT_NOT_RETRYABLE', 'Sólo se puede reintentar un evento fallido.');
    await this.process(id);
    return eventDto(
      (await this.pool.query('SELECT * FROM marketplace_events WHERE id=$1', [id])).rows[0],
    );
  }

  async reconcile(
    id: string,
    actor: Actor,
    input: MarketplaceReconciliation,
  ): Promise<ReturnType<typeof commandDto>> {
    const found = (
      await this.pool.query('SELECT marketplace_order_id FROM marketplace_commands WHERE id=$1', [
        id,
      ])
    ).rows[0];
    if (!found) notFound('Operación de plataforma');
    return transaction(this.pool, async (client) => {
      const row = (
        await client.query('SELECT * FROM marketplace_orders WHERE id=$1 FOR UPDATE', [
          found.marketplace_order_id,
        ])
      ).rows[0];
      const command = (
        await client.query('SELECT * FROM marketplace_commands WHERE id=$1 FOR UPDATE', [id])
      ).rows[0];
      const hash = fingerprint(input);
      const prior = (
        await client.query(
          'SELECT * FROM marketplace_reconciliations WHERE command_id=$1 AND attempt=$2',
          [id, input.expectedAttempt],
        )
      ).rows[0];
      // A lost HTTP acknowledgement may be retried after the command or its
      // parent advanced. Replay the original result without rewriting either.
      if (prior) {
        if (prior.actor_id !== actor.id || prior.request_hash !== hash)
          throw new ApiError(
            409,
            'RECONCILIATION_CONFLICT',
            'Este intento ya tiene una conciliación registrada por su responsable.',
          );
        return prior.response;
      }
      if (command.attempts !== input.expectedAttempt)
        throw new ApiError(
          409,
          'COMMAND_ATTEMPT_CHANGED',
          'La operación tiene otro intento; actualiza y verifica su resultado antes de conciliar.',
        );
      if (command.status !== 'uncertain')
        throw new ApiError(
          409,
          'COMMAND_NOT_UNCERTAIN',
          'Sólo se concilian operaciones inciertas.',
        );
      if (row.acceptance_status === 'cancelled' && input.acceptanceStatus !== 'cancelled')
        throw new ApiError(
          409,
          'PROVIDER_CANCELLED',
          'No se puede resucitar un pedido cancelado por el proveedor.',
        );
      const compatible =
        command.action === 'accept'
          ? input.acceptanceStatus === 'accepted'
          : command.action === 'reject'
            ? input.acceptanceStatus === 'rejected'
            : input.acceptanceStatus === 'accepted';
      if (input.actionApplied && !compatible)
        throw new ApiError(
          422,
          'INCONSISTENT_RECONCILIATION',
          'El estado externo no coincide con la acción que se declara aplicada.',
        );
      const applied = input.actionApplied && compatible;
      await client.query(
        'UPDATE marketplace_commands SET status=$2,last_error=$3,updated_at=now() WHERE id=$1',
        [
          id,
          input.acceptanceStatus === 'cancelled' ? 'cancelled' : applied ? 'sent' : 'failed',
          'STAFF_RECONCILED',
        ],
      );
      await client.query(
        `UPDATE marketplace_orders SET acceptance_status=$2,review_reason='STAFF_RECONCILED',
        status=CASE WHEN $2='cancelled' THEN 'cancelled' ELSE status END,updated_at=now() WHERE id=$1`,
        [row.id, input.acceptanceStatus],
      );
      await audit(client, row.id, 'staff_reconciled', input.evidence, actor.id);
      const response = commandDto(
        (await client.query('SELECT * FROM marketplace_commands WHERE id=$1', [id])).rows[0],
      );
      await client.query(
        `INSERT INTO marketplace_reconciliations(command_id,attempt,actor_id,request_hash,response)
        VALUES($1,$2,$3,$4,$5::jsonb)`,
        [id, input.expectedAttempt, actor.id, hash, JSON.stringify(response)],
      );
      return response;
    });
  }

  async tick() {
    // Never blindly resend a command interrupted by a crash.
    const interrupted = await this.pool.query(
      "UPDATE marketplace_commands SET status='uncertain',last_error='DISPATCH_INTERRUPTED',updated_at=now() WHERE status='sending' AND updated_at<now()-interval '45 seconds' RETURNING marketplace_order_id,action",
    );
    for (const row of interrupted.rows)
      if (row.action !== 'ready')
        await this.pool.query(
          "UPDATE marketplace_orders SET acceptance_status='uncertain',review_reason='COMMAND_RECONCILIATION_REQUIRED' WHERE id=$1 AND acceptance_status NOT IN ('cancelled','rejected')",
          [row.marketplace_order_id],
        );
    const event = await this.pool.query(
      "SELECT id FROM marketplace_events WHERE status='received' OR (status='processing' AND lease_until<now()) ORDER BY created_at LIMIT 1",
    );
    if (event.rowCount) await this.process(event.rows[0].id);
    const pending = await this.pool.query(
      `SELECT c.id FROM marketplace_commands c JOIN marketplace_orders o ON o.id=c.marketplace_order_id
      WHERE c.status='pending' AND ((o.channel='uber_eats' AND o.environment=$1 AND o.store_id=$2 AND $3::boolean)
        OR (o.channel='pedidosya' AND o.environment=$4 AND o.store_id=$5 AND $6::boolean)) ORDER BY c.created_at LIMIT 1`,
      [
        this.config.uber.environment,
        this.config.uber.storeId ?? '',
        this.config.uber.enabled,
        this.config.pedidosya.apiOrigin.includes('.stg.') ? 'sandbox' : 'production',
        this.config.pedidosya.remoteId ?? '',
        this.config.pedidosya.enabled,
      ],
    );
    if (pending.rowCount) await this.dispatch(pending.rows[0].id);
  }
}
