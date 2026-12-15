import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  orderDraftSchema,
  normalizedInboundSchema,
  assistantOutputSchema,
  type NormalizedInbound,
  type AssistantOutput,
  type Product,
} from '@copiloto/contracts';
import type { Actor } from '../auth.js';
import { fingerprint, transaction } from '../database.js';
import { ApiError, notFound } from '../errors.js';
import { getOrder, insertDraft } from '../orders.js';
import {
  createRulesProvider,
  createOpenAIProvider,
  inspectSafety,
  validateAssistantOutput,
  type AssistantProvider,
} from './assistant.js';
import { createTransport, ChannelAdapterError, type ChannelTransport } from './adapters.js';
import { readChannelConfig, type ChannelConfig } from './config.js';

interface ChannelRow {
  id: string;
  channel: string;
  mode: string;
  external_event_id: string;
  conversation_id: string;
  message_id: string;
  status: string;
  order_id: string | null;
  reason: string;
  attempts: number;
  occurred_at: Date;
  created_at: Date;
  updated_at: Date;
  event_id: string;
  body: string;
  receipt_status: string | null;
  provider_status: string | null;
  last_error: string | null;
  assistant_paused: boolean;
  version: number;
  automation_epoch: number;
  settings_version: number;
  conversation_epoch: number;
}
export interface ChannelOptions {
  config?: ChannelConfig;
  provider?: AssistantProvider;
  transport?: ChannelTransport;
}
const technicalActor: Actor = {
  id: '00000000-0000-4000-8000-000000000004',
  username: 'copiloto-assistant',
  displayName: 'Asistente · solo borradores',
  role: 'atencion',
};
const eventDto = (row: ChannelRow) => ({
  id: row.id,
  channel: row.channel,
  mode: row.mode,
  externalEventId: row.external_event_id,
  conversationId: row.conversation_id,
  messageId: row.message_id,
  status: row.status,
  orderId: row.order_id,
  reason: row.reason,
  attempts: row.attempts,
  occurredAt: row.occurred_at.toISOString(),
  createdAt: row.created_at.toISOString(),
});
const outboundDto = (row: ChannelRow) => ({
  id: row.id,
  eventId: row.event_id,
  conversationId: row.conversation_id,
  channel: row.channel,
  mode: row.mode,
  body: row.body,
  status: row.status,
  attempts: row.attempts,
  providerStatus: row.receipt_status ?? row.provider_status,
  lastError: row.last_error,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});
const humanOutput = (reason: string): AssistantOutput => ({
  intent: 'human',
  items: [],
  deliveryMode: null,
  deliveryAddress: null,
  missingFields: [],
  requiresHuman: true,
  reason,
  replyDraft:
    'La consulta requiere revisión del personal. La respuesta queda como sugerencia, sin envío automático.',
});
const outboundSelect = `SELECT o.*, r.status AS receipt_status FROM outbound_messages o LEFT JOIN LATERAL
  (SELECT status FROM channel_receipts WHERE channel=o.channel AND provider_message_id=o.provider_message_id
   ORDER BY CASE status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 2 ELSE 1 END DESC LIMIT 1) r ON o.mode='live'`;
async function readCatalog(client: Pool | PoolClient, lock = false): Promise<Product[]> {
  const result =
    await client.query(`SELECT id,sku,name,price_clp AS "priceClp",available,version,updated_at AS "updatedAt"
    FROM products ORDER BY id LIMIT 101 ${lock ? 'FOR SHARE' : ''}`);
  if (result.rowCount! > 100) throw new Error('CATALOG_LIMIT');
  return result.rows as Product[];
}
const catalogHash = (products: Product[]) =>
  fingerprint(
    products.map(({ id, name, priceClp, available, version }) => ({
      id,
      name,
      priceClp,
      available,
      version,
    })),
  );

async function gate(client: PoolClient, conversationId: string) {
  // Every dispatch, finalization and handover takes settings before conversation.
  const settings = (await client.query('SELECT * FROM app_settings WHERE id=1 FOR SHARE')).rows[0];
  if (!settings) throw new ApiError(503, 'DATABASE_NOT_INITIALIZED', 'Aplica las migraciones.');
  const conversation = (
    await client.query('SELECT * FROM conversations WHERE id=$1 FOR UPDATE', [conversationId])
  ).rows[0];
  if (!conversation) notFound('Conversación');
  return { settings, conversation };
}

export class ChannelService {
  readonly config: ChannelConfig;
  readonly provider: AssistantProvider;
  readonly transport: ChannelTransport;
  constructor(
    readonly pool: Pool,
    options: ChannelOptions = {},
  ) {
    this.config = options.config ?? readChannelConfig();
    this.provider =
      options.provider ??
      (this.config.llmProvider === 'openai'
        ? createOpenAIProvider({
            apiKey: this.config.openaiApiKey ?? '',
            model: this.config.openaiModel ?? '',
            maxOutputTokens: this.config.maxOutputTokens,
          })
        : createRulesProvider());
    this.transport = options.transport ?? createTransport(this.config);
  }

  async ingest(raw: unknown, actor: Actor | null = null) {
    const parsed = normalizedInboundSchema.safeParse(raw);
    if (!parsed.success)
      throw new ApiError(422, 'INVALID_CHANNEL_PAYLOAD', 'Revisa el evento del canal.');
    const input = parsed.data;
    return transaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
        input.channel + ':' + input.mode,
        input.externalEventId,
      ]);
      const prior = await client.query(
        'SELECT * FROM channel_events WHERE channel=$1 AND mode=$2 AND external_event_id=$3',
        [input.channel, input.mode, input.externalEventId],
      );
      const hash = fingerprint(input);
      if (prior.rowCount) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(
            409,
            'EVENT_ID_CONFLICT',
            'El evento ya fue registrado con otros datos.',
          );
        return { event: eventDto(prior.rows[0]), replayed: true };
      }
      // Simulation/manual identities cannot take over a real customer's thread.
      const customer =
        input.mode === 'live'
          ? input.externalCustomerId
          : (input.mode === 'simulated' ? 'Simulación · ' : 'Manual · ') +
            input.externalCustomerId.slice(0, 140) +
            ' · ' +
            fingerprint(input.externalCustomerId).slice(0, 20);
      const parent = await client.query(
        `INSERT INTO conversations(channel,external_customer_id) VALUES($1,$2)
        ON CONFLICT(channel,external_customer_id) DO UPDATE SET updated_at=now() RETURNING *`,
        [input.channel, customer],
      );
      const conversationId = parent.rows[0].id as string;
      const messageKey =
        'channel:' + fingerprint({ mode: input.mode, event: input.externalEventId });
      const message = await client.query(
        `INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
        VALUES($1,$2,$3,'inbound',$4) RETURNING id`,
        [conversationId, input.channel, messageKey, input.text],
      );
      const result = await client.query(
        `INSERT INTO channel_events(channel,mode,external_event_id,external_customer_id,request_hash,
        conversation_id,message_id,occurred_at,payload,ingested_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING *`,
        [
          input.channel,
          input.mode,
          input.externalEventId,
          input.externalCustomerId,
          hash,
          conversationId,
          message.rows[0].id,
          input.occurredAt,
          JSON.stringify(input),
          actor?.id ?? null,
        ],
      );
      return { event: eventDto(result.rows[0]), replayed: false };
    });
  }

  async event(id: string) {
    const result = await this.pool.query('SELECT * FROM channel_events WHERE id=$1', [id]);
    if (!result.rowCount) notFound('Evento');
    return eventDto(result.rows[0]);
  }
  async listEvents(limit = 50, offset = 0) {
    return (
      await this.pool.query(
        'SELECT * FROM channel_events ORDER BY created_at DESC,id LIMIT $1 OFFSET $2',
        [limit, offset],
      )
    ).rows.map(eventDto);
  }
  async outbound(conversationId: string, limit = 100, offset = 0) {
    const found = await this.pool.query('SELECT 1 FROM conversations WHERE id=$1', [
      conversationId,
    ]);
    if (!found.rowCount) notFound('Conversación');
    return (
      await this.pool.query(
        outboundSelect +
          ' WHERE o.conversation_id=$1 ORDER BY o.created_at DESC,o.id LIMIT $2 OFFSET $3',
        [conversationId, limit, offset],
      )
    ).rows.map(outboundDto);
  }

  async retry(id: string) {
    const found = await this.pool.query('SELECT conversation_id FROM channel_events WHERE id=$1', [
      id,
    ]);
    if (!found.rowCount) notFound('Evento');
    await transaction(this.pool, async (client) => {
      await gate(client, found.rows[0].conversation_id);
      const event = (
        await client.query('SELECT * FROM channel_events WHERE id=$1 FOR UPDATE', [id])
      ).rows[0];
      if (!['failed', 'human_required'].includes(event.status))
        throw new ApiError(
          409,
          'EVENT_NOT_RETRYABLE',
          'El evento no requiere recuperación humana.',
        );
      await client.query(
        "UPDATE conversations SET mode='human',assigned_to=NULL,automation_epoch=automation_epoch+1,updated_at=now() WHERE id=$1",
        [event.conversation_id],
      );
      await client.query(
        "UPDATE outbound_messages SET status='cancelled',last_error='STAFF_REVIEW_REQUIRED',updated_at=now() WHERE conversation_id=$1 AND status='pending'",
        [event.conversation_id],
      );
      await client.query(
        "UPDATE channel_events SET status='human_required',reason='STAFF_REVIEW_REQUIRED',lease_until=NULL,updated_at=now() WHERE id=$1",
        [id],
      );
    });
    // Do not blindly repeat a paid LLM call or reset its unique run record.
    return this.event(id);
  }

  async usage() {
    const result = await this.pool.query(`SELECT provider,model,status,count(*)::int AS runs,
      sum(reserved_tokens)::bigint AS reserved_tokens,sum(input_tokens)::bigint AS input_tokens,
      sum(output_tokens)::bigint AS output_tokens,count(*) FILTER(WHERE input_tokens IS NULL OR output_tokens IS NULL)::int AS usage_unknown
      FROM llm_runs WHERE created_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      GROUP BY provider,model,status ORDER BY provider,model,status`);
    return {
      period: 'current_utc_day',
      dailyCallLimit: this.config.dailyCallLimit,
      dailyTokenLimit: this.config.dailyTokenLimit,
      runs: result.rows.map((row) => ({
        provider: row.provider,
        model: row.model,
        status: row.status,
        runs: row.runs,
        reservedTokens: Number(row.reserved_tokens),
        inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
        outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
        usageUnknown: row.usage_unknown,
      })),
      billedCost: null,
      note: 'Reservas conservadoras y consumo informado. Los datos ausentes no representan cero costo; consultar facturación del proveedor.',
    };
  }

  private async reserveRun(
    eventId: string,
    input: { text: string; catalog: Product[]; estimatedMinutes: number | null },
  ) {
    return transaction(this.pool, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(73004)');
      // Conservative reservation, including schema/instructions overhead. It is
      // local usage control, not a currency quotation or provider billing limit.
      const reserve =
        this.provider.name === 'rules'
          ? 0
          : Buffer.byteLength(JSON.stringify(input), 'utf8') + 10000 + this.config.maxOutputTokens;
      const usage = (
        await client.query(`SELECT count(*)::int AS calls,
        COALESCE(sum(GREATEST(reserved_tokens,COALESCE(input_tokens,0)+COALESCE(output_tokens,0))),0)::bigint AS tokens
        FROM llm_runs WHERE reserved_tokens>0 AND created_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`)
      ).rows[0];
      const allowed =
        reserve === 0 ||
        (usage.calls < this.config.dailyCallLimit &&
          Number(usage.tokens) + reserve <= this.config.dailyTokenLimit);
      const run = await client.query(
        `INSERT INTO llm_runs(event_id,provider,model,status,reserved_tokens,error_code,finished_at)
        VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $7 THEN NULL ELSE now() END) RETURNING id`,
        [
          eventId,
          this.provider.name,
          this.provider.model,
          allowed ? 'running' : 'budget_exceeded',
          allowed ? reserve : 0,
          allowed ? null : 'BUDGET_EXCEEDED',
          allowed,
        ],
      );
      return { id: run.rows[0].id as string, allowed };
    });
  }

  async process(id: string) {
    const claimed = await transaction(this.pool, async (client) => {
      const row = (await client.query('SELECT * FROM channel_events WHERE id=$1 FOR UPDATE', [id]))
        .rows[0];
      if (!row) notFound('Evento');
      if (row.status === 'processing') {
        if (row.lease_until && row.lease_until.getTime() > Date.now())
          throw new ApiError(409, 'PROCESSING_IN_PROGRESS', 'El evento ya se está procesando.');
        await client.query(
          "UPDATE channel_events SET status='human_required',reason='PROCESSING_INTERRUPTED',lease_until=NULL,updated_at=now() WHERE id=$1",
          [id],
        );
        await client.query(
          "UPDATE llm_runs SET status='cancelled',error_code='PROCESSING_INTERRUPTED',finished_at=now() WHERE event_id=$1 AND status='running'",
          [id],
        );
        return null;
      }
      if (row.status !== 'received') return null;
      const token = randomUUID();
      await client.query(
        "UPDATE channel_events SET status='processing',processing_token=$2,lease_until=now()+interval '35 seconds',attempts=attempts+1,updated_at=now() WHERE id=$1",
        [id, token],
      );
      return { row, token };
    });
    if (!claimed) return this.event(id);
    const { row, token } = claimed;
    const started = Date.now();
    let runId: string | undefined;
    try {
      const snapshot = await transaction(this.pool, (client) => gate(client, row.conversation_id));
      if (snapshot.settings.assistant_paused || snapshot.conversation.mode === 'human') {
        await this.pool.query(
          "UPDATE channel_events SET status='human_required',reason=$2,lease_until=NULL,updated_at=now() WHERE id=$1 AND processing_token=$3",
          [id, snapshot.settings.assistant_paused ? 'ASSISTANT_PAUSED' : 'HUMAN_TAKEOVER', token],
        );
        return this.event(id);
      }
      const input = row.payload as NormalizedInbound;
      const catalog = await readCatalog(this.pool);
      let output: AssistantOutput;
      if (input.order) {
        output = validateAssistantOutput(
          {
            intent: 'order',
            items: input.order.items,
            deliveryMode: input.order.deliveryMode,
            deliveryAddress: input.order.deliveryAddress ?? null,
            missingFields: [],
            requiresHuman: false,
            reason: '',
            replyDraft: 'Pedido estructurado pendiente de revisión humana.',
          },
          catalog,
          input.text,
        );
      } else if (inspectSafety(input.text, catalog)) {
        output = humanOutput(inspectSafety(input.text, catalog)!);
      } else {
        const context =
          snapshot.conversation.pending_order_at &&
          new Date(snapshot.conversation.pending_order_at).getTime() >
            Date.now() - 30 * 60 * 1000 &&
          String(snapshot.conversation.pending_order_epoch) ===
            String(snapshot.conversation.automation_epoch)
            ? assistantOutputSchema.safeParse(snapshot.conversation.pending_order)
            : null;
        const pendingOrder = context?.success ? context.data : null;
        const providerInput = {
          text: input.text,
          catalog,
          estimatedMinutes: snapshot.settings.estimated_minutes as number | null,
          pendingOrder,
        };
        const run = await this.reserveRun(id, providerInput);
        runId = run.id;
        if (!run.allowed) output = humanOutput('BUDGET_EXCEEDED');
        else {
          const controller = new AbortController();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              this.provider.generate(providerInput, controller.signal),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  controller.abort();
                  reject(new Error('ASSISTANT_TIMEOUT'));
                }, this.config.llmTimeoutMs);
              }),
            ]);
            output = validateAssistantOutput(
              result.output,
              catalog,
              input.text,
              snapshot.settings.estimated_minutes,
              pendingOrder,
            );
            await this.pool.query(
              `UPDATE llm_runs SET status='completed',input_tokens=$2,output_tokens=$3,duration_ms=$4,finished_at=now() WHERE id=$1`,
              [
                runId,
                validUsage(result.inputTokens),
                validUsage(result.outputTokens),
                Date.now() - started,
              ],
            );
          } catch (error) {
            const timeout = error instanceof Error && error.message === 'ASSISTANT_TIMEOUT';
            output = humanOutput(
              timeout ? 'ASSISTANT_TIMEOUT' : 'ASSISTANT_INVALID_OR_UNAVAILABLE',
            );
            await this.pool.query(
              'UPDATE llm_runs SET status=$2,error_code=$3,duration_ms=$4,finished_at=now() WHERE id=$1',
              [runId, timeout ? 'timeout' : 'failed', output.reason, Date.now() - started],
            );
          } finally {
            if (timer) clearTimeout(timer);
            controller.abort();
          }
        }
      }
      await transaction(this.pool, async (client) => {
        const current = await gate(client, row.conversation_id);
        const active = (
          await client.query('SELECT * FROM channel_events WHERE id=$1 FOR UPDATE', [id])
        ).rows[0];
        if (active.status !== 'processing' || active.processing_token !== token) return;
        if (
          current.settings.assistant_paused ||
          current.settings.version !== snapshot.settings.version ||
          current.conversation.mode !== 'automatic' ||
          current.conversation.automation_epoch !== snapshot.conversation.automation_epoch
        ) {
          await client.query(
            "UPDATE channel_events SET status='cancelled',reason='AUTOMATION_CHANGED',lease_until=NULL,updated_at=now() WHERE id=$1",
            [id],
          );
          if (runId)
            await client.query(
              "UPDATE llm_runs SET status='cancelled',error_code='AUTOMATION_CHANGED' WHERE id=$1",
              [runId],
            );
          return;
        }
        // Si el borrador provisional cambió mientras respondía el asistente, cancelar
        // este evento igual que AUTOMATION_CHANGED sin derivar la conversación a humano.
        if (
          output.intent === 'order' &&
          (current.conversation.pending_order_version ?? 0) !==
            (snapshot.conversation.pending_order_version ?? 0)
        ) {
          await client.query(
            "UPDATE channel_events SET status='cancelled',reason='CONVERSATION_CHANGED',lease_until=NULL,updated_at=now() WHERE id=$1",
            [id],
          );
          if (runId)
            await client.query(
              "UPDATE llm_runs SET status='cancelled',error_code='CONVERSATION_CHANGED' WHERE id=$1",
              [runId],
            );
          return;
        }
        const pendingOrder =
          snapshot.conversation.pending_order_at &&
          new Date(snapshot.conversation.pending_order_at).getTime() >
            Date.now() - 30 * 60 * 1000 &&
          String(snapshot.conversation.pending_order_epoch) ===
            String(snapshot.conversation.automation_epoch)
            ? assistantOutputSchema.safeParse(snapshot.conversation.pending_order)
            : null;
        const freshCatalog = await readCatalog(client, true);
        if (!output.requiresHuman)
          output = validateAssistantOutput(
            output,
            freshCatalog,
            input.text,
            current.settings.estimated_minutes,
            pendingOrder?.success ? pendingOrder.data : null,
          );
        let orderId: string | null = null;
        if (
          output.intent === 'order' &&
          output.items.length &&
          !output.missingFields.length &&
          output.deliveryMode
        ) {
          const draft = orderDraftSchema.parse({
            channel: input.channel,
            conversationId: row.conversation_id,
            ...(input.order
              ? {
                  externalOrderId:
                    input.mode === 'live'
                      ? input.order.externalOrderId
                      : input.mode + ':' + fingerprint(input.order.externalOrderId),
                }
              : {}),
            idempotencyKey: id,
            deliveryMode: output.deliveryMode,
            ...(output.deliveryAddress ? { deliveryAddress: output.deliveryAddress } : {}),
            items: output.items,
            notes: input.order?.notes ?? '',
          });
          const serviceUser = (
            await client.query('SELECT active FROM users WHERE id=$1', [technicalActor.id])
          ).rows[0];
          if (!serviceUser || serviceUser.active) throw new Error('TECHNICAL_IDENTITY_UNSAFE');
          if (draft.externalOrderId) {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [
              'external-order:' + draft.channel,
              draft.externalOrderId,
            ]);
            const prior = await client.query(
              'SELECT id FROM orders WHERE channel=$1 AND external_order_id=$2',
              [draft.channel, draft.externalOrderId],
            );
            if (prior.rowCount) {
              const existing = await getOrder(client, prior.rows[0].id);
              const shape = (value: typeof existing | typeof draft) => ({
                deliveryMode: value.deliveryMode,
                deliveryAddress: value.deliveryAddress ?? null,
                notes: value.notes,
                items: value.items
                  .map((item) => ({
                    productId: item.productId,
                    quantity: item.quantity,
                    notes: item.notes,
                  }))
                  .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
              });
              orderId = existing.id;
              if (fingerprint(shape(existing)) !== fingerprint(shape(draft)))
                output = humanOutput('EXTERNAL_ORDER_CHANGED');
            }
          }
          if (!orderId) {
            const saved = await insertDraft(client, technicalActor, draft);
            orderId = saved.id;
          }
        }
        const preserveCart =
          output.requiresHuman &&
          output.reason === 'provider_requested_human' &&
          this.provider.name === 'rules' &&
          pendingOrder?.success &&
          pendingOrder.data.items.length > 0;
        if (preserveCart)
          await client.query(
            'UPDATE conversations SET pending_order_version=pending_order_version+1 WHERE id=$1',
            [row.conversation_id],
          );
        else if (output.intent === 'order' || output.requiresHuman)
          await client.query(
            'UPDATE conversations SET pending_order=$2::jsonb,pending_order_at=CASE WHEN $2::jsonb IS NULL THEN NULL ELSE now() END,pending_order_epoch=automation_epoch,pending_order_version=pending_order_version+1 WHERE id=$1',
            [
              row.conversation_id,
              output.reason === 'collecting_order' && !output.requiresHuman
                ? JSON.stringify(output)
                : null,
            ],
          );
        if (output.requiresHuman)
          await client.query(
            "UPDATE conversations SET mode='human',assigned_to=NULL,automation_epoch=automation_epoch+1,updated_at=now() WHERE id=$1",
            [row.conversation_id],
          );
        const suggested = input.mode === 'manual' || output.requiresHuman;
        await client.query(
          `INSERT INTO outbound_messages(event_id,conversation_id,channel,mode,recipient,body,status,operation_key,conversation_epoch,settings_version,catalog_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            id,
            row.conversation_id,
            input.channel,
            input.mode,
            input.externalCustomerId,
            output.replyDraft || 'El personal revisará la consulta.',
            suggested ? 'suggested' : 'pending',
            randomUUID(),
            current.conversation.automation_epoch,
            current.settings.version,
            catalogHash(freshCatalog),
          ],
        );
        await client.query(
          'UPDATE channel_events SET status=$2,order_id=$3,reason=$4,lease_until=NULL,updated_at=now() WHERE id=$1',
          [
            id,
            output.requiresHuman ? 'human_required' : 'completed',
            orderId,
            output.reason.slice(0, 500),
          ],
        );
      });
    } catch (error) {
      const reason =
        error instanceof Error && error.message === 'CATALOG_LIMIT'
          ? 'CATALOG_LIMIT'
          : 'PROCESSING_FAILED';
      await transaction(this.pool, async (client) => {
        await gate(client, row.conversation_id);
        const active = (
          await client.query(
            'SELECT status,processing_token FROM channel_events WHERE id=$1 FOR UPDATE',
            [id],
          )
        ).rows[0];
        if (active.status !== 'processing' || active.processing_token !== token) return;
        await client.query(
          "UPDATE conversations SET mode='human',assigned_to=NULL,automation_epoch=automation_epoch+1,updated_at=now() WHERE id=$1",
          [row.conversation_id],
        );
        await client.query(
          "UPDATE channel_events SET status='failed',reason=$3,lease_until=NULL,updated_at=now() WHERE id=$1 AND processing_token=$2",
          [id, token, reason],
        );
      });
      if (runId)
        await this.pool.query(
          "UPDATE llm_runs SET status='failed',error_code='PROCESSING_FAILED',finished_at=now() WHERE id=$1 AND status='running'",
          [runId],
        );
    }
    return this.event(id);
  }

  async dispatch(id: string, acknowledgeUncertain = false) {
    const initial = (await this.pool.query('SELECT * FROM outbound_messages WHERE id=$1', [id]))
      .rows[0];
    if (!initial) notFound('Respuesta');
    // Fase 1 (transacción breve): valida estado, versión y catálogo y reclama el envío como 'sending'
    // antes de liberar la conexión y los bloqueos de PostgreSQL.
    const claim = await transaction(this.pool, async (client) => {
      const current = await gate(client, initial.conversation_id);
      const row = (
        await client.query('SELECT * FROM outbound_messages WHERE id=$1 FOR UPDATE', [id])
      ).rows[0];
      if (['sent', 'simulated', 'cancelled'].includes(row.status)) return null;
      if (row.status === 'sending')
        throw new ApiError(
          409,
          'DELIVERY_IN_PROGRESS',
          'Hay un envío sin resolver; comprueba su estado antes de reintentar.',
        );
      if (row.status === 'suggested' || row.mode === 'manual')
        throw new ApiError(
          409,
          'MANUAL_SUGGESTION',
          'Es una sugerencia para copiar; no fue enviada.',
        );
      if (row.status === 'uncertain' && !acknowledgeUncertain)
        throw new ApiError(
          409,
          'DELIVERY_UNCERTAIN',
          'Comprueba el proveedor antes de autorizar un reintento que podría duplicar el mensaje.',
        );
      if (!allowed(current, row)) {
        await client.query(
          "UPDATE outbound_messages SET status='cancelled',last_error='AUTOMATION_CHANGED',updated_at=now() WHERE id=$1",
          [id],
        );
        return null;
      }
      const currentCatalog = await readCatalog(client, true);
      if (row.catalog_hash !== catalogHash(currentCatalog)) {
        await client.query(
          "UPDATE outbound_messages SET status='cancelled',last_error='CATALOG_CHANGED',updated_at=now() WHERE id=$1",
          [id],
        );
        return null;
      }
      const updated = await client.query(
        "UPDATE outbound_messages SET status='sending',attempts=attempts+1,last_error=NULL,updated_at=now() WHERE id=$1 RETURNING *",
        [id],
      );
      return updated.rows[0];
    });
    if (claim) {
      // Fase 2 (sin transacción ni bloqueos DB): ejecuta la llamada externa acotada por timeout.
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let outcome:
        | { ok: true; state: 'sent' | 'simulated'; providerMessageId: string | null }
        | { ok: false; code: string; uncertain: boolean };
      try {
        const result = await Promise.race([
          this.transport.send(
            {
              id,
              channel: claim.channel,
              mode: claim.mode,
              recipient: claim.recipient,
              body: claim.body,
              operationKey: claim.operation_key,
            },
            controller.signal,
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error('DELIVERY_TIMEOUT'));
            }, 10000);
          }),
        ]);
        outcome = { ok: true, state: result.state, providerMessageId: result.providerMessageId };
      } catch (error) {
        const code = error instanceof ChannelAdapterError ? error.code : 'DELIVERY_UNCERTAIN';
        const uncertain =
          ['DELIVERY_UNCERTAIN', 'DELIVERY_ABORTED', 'DELIVERY_RESPONSE_INVALID'].includes(code) ||
          !(error instanceof ChannelAdapterError);
        outcome = { ok: false, code, uncertain };
      } finally {
        if (timer) clearTimeout(timer);
        controller.abort();
      }
      // Fase 3 (transacción breve): persiste el resultado verificando el intento reclamado.
      await transaction(this.pool, async (client) => {
        await gate(client, claim.conversation_id);
        const row = (
          await client.query('SELECT * FROM outbound_messages WHERE id=$1 FOR UPDATE', [id])
        ).rows[0];
        if (!row || row.status !== 'sending' || row.attempts !== claim.attempts) return;
        if (outcome.ok) {
          // La aceptación del proveedor se registra como 'sent', nunca como entregado/leído.
          const message = await client.query(
            `INSERT INTO messages(conversation_id,channel,external_message_id,direction,body)
            VALUES($1,$2,$3,'outbound',$4) RETURNING id`,
            [row.conversation_id, row.channel, 'outbound:' + id, row.body],
          );
          await client.query(
            `UPDATE outbound_messages SET status=$2,provider_message_id=$3,message_id=$4,updated_at=now() WHERE id=$1`,
            [id, outcome.state, outcome.providerMessageId, message.rows[0].id],
          );
          await client.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [
            row.conversation_id,
          ]);
        } else {
          await client.query(
            'UPDATE outbound_messages SET status=$2,last_error=$3,updated_at=now() WHERE id=$1',
            [id, outcome.uncertain ? 'uncertain' : 'failed', outcome.code],
          );
        }
      });
    }
    const result = (await this.pool.query(outboundSelect + ' WHERE o.id=$1', [id])).rows[0];
    return outboundDto(result);
  }

  async recordProviderStatus(id: string, status: string) {
    // Updates only known live WhatsApp deliveries, never internal kitchen state.
    if (!['sent', 'delivered', 'read', 'failed'].includes(status) || !id || id.length > 200) return;
    // Persist before acknowledging a callback, even when its send response has
    // not yet committed the provider ID. Read DTOs reconcile this durable inbox.
    await this.pool.query(
      `INSERT INTO channel_receipts(channel,provider_message_id,status) VALUES('whatsapp',$1,$2)
      ON CONFLICT(channel,provider_message_id,status) DO NOTHING`,
      [id, status],
    );
    await this.pool.query(
      `UPDATE outbound_messages SET provider_status=(SELECT status FROM channel_receipts WHERE channel='whatsapp'
      AND provider_message_id=$1 ORDER BY CASE status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 2 ELSE 1 END DESC LIMIT 1),
      provider_status_at=now(),updated_at=now() WHERE provider_message_id=$1 AND channel='whatsapp' AND mode='live'`,
      [id],
    );
  }

  async tick() {
    // A crash while sending cannot trigger a blind resend after restart.
    await this.pool.query(
      "UPDATE outbound_messages SET status='uncertain',last_error='DISPATCH_INTERRUPTED',updated_at=now() WHERE status='sending' AND updated_at<now()-interval '35 seconds'",
    );
    const pending = await this.pool.query(
      "SELECT id FROM channel_events WHERE status='received' OR (status='processing' AND lease_until<now()) ORDER BY created_at LIMIT 1",
    );
    for (const row of pending.rows) {
      try {
        await this.process(row.id);
      } catch {
        /* Another worker may own it. */
      }
    }
    const outgoing = await this.pool.query(
      "SELECT id FROM outbound_messages WHERE status='pending' ORDER BY created_at LIMIT 1",
    );
    for (const row of outgoing.rows) {
      try {
        await this.dispatch(row.id);
      } catch {
        /* Durable state remains visible. */
      }
    }
  }
}

function allowed(current: { settings: ChannelRow; conversation: ChannelRow }, row: ChannelRow) {
  return (
    !current.settings.assistant_paused &&
    current.settings.version === row.settings_version &&
    current.conversation.mode === 'automatic' &&
    current.conversation.automation_epoch === row.conversation_epoch
  );
}
function validUsage(value: number | undefined) {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647
    ? value
    : null;
}
