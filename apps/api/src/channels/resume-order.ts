import type { PoolClient } from 'pg';
import { assistantOutputSchema, type AssistantOutput, type Product } from '@copiloto/contracts';
import { createRulesProvider, inspectSafety, validateAssistantOutput } from './assistant.js';
import { collectOrder, isOrderRequest, needsEmojiInterpretation } from './order-language.js';

interface ResumeConversationRow {
  id: string;
  pending_order: unknown;
  pending_order_at: Date | string | null;
}

interface ResumeEventRow {
  payload: { text: string };
  created_at: Date | string;
  status: string;
  order_id: string | null;
  reason: string;
}

// Called only while settings and this conversation are locked. The operation
// builds a proposal locally; it never reprocesses old events or inserts orders.
export async function prepareResumedOrder(
  client: PoolClient,
  row: ResumeConversationRow,
): Promise<AssistantOutput | null> {
  const catalog = (
    await client.query(`SELECT id,sku,name,price_clp AS "priceClp",available,version,updated_at AS "updatedAt"
    FROM products ORDER BY id LIMIT 101 FOR SHARE`)
  ).rows as Product[];
  if (catalog.length > 100) return null;
  const cutoff = Date.now() - 30 * 60 * 1000;
  const latestOrder = (
    await client.query(
      'SELECT max(created_at) AS created_at FROM orders WHERE conversation_id=$1',
      [row.id],
    )
  ).rows[0]?.created_at;
  const handledAt = latestOrder ? new Date(latestOrder).getTime() : 0;
  const events = (
    await client.query<ResumeEventRow>(
      `SELECT payload,created_at,status,order_id,reason FROM channel_events
    WHERE conversation_id=$1 AND created_at>now()-interval '30 minutes' ORDER BY created_at DESC,id DESC LIMIT 30`,
      [row.id],
    )
  ).rows;
  const blocked = (event: ResumeEventRow) =>
    inspectSafety(event.payload.text, catalog) ||
    [
      'product_unavailable',
      'unknown_product',
      'EXTERNAL_ORDER_CHANGED',
      'instruction_injection',
      'special_request',
      'complaint',
    ].includes(event.reason);
  const usable = (value: AssistantOutput) =>
    value.intent === 'order' &&
    !value.requiresHuman &&
    value.items.length > 0 &&
    value.reason === 'collecting_order';
  const clarify = async (value: AssistantOutput, after: number) => {
    let current = value;
    for (const event of [...events].reverse()) {
      if (
        new Date(event.created_at).getTime() <= after ||
        event.status === 'processing' ||
        event.order_id
      )
        continue;
      const result = await createRulesProvider().generate(
        { text: event.payload.text, catalog, estimatedMinutes: null, pendingOrder: current },
        new AbortController().signal,
      );
      const next = validateAssistantOutput(
        result.output,
        catalog,
        event.payload.text,
        null,
        current,
      );
      if (next.intent === 'order' && !next.requiresHuman && next.items.length) current = next;
    }
    return current;
  };
  const proposal = (value: AssistantOutput) => {
    const context = {
      ...value,
      missingFields: [
        ...new Set([
          ...value.missingFields.filter((f) => f !== 'emojiConfirmation'),
          'resumeConfirmation',
        ]),
      ],
      reason: 'collecting_order',
    };
    const output = collectOrder('', catalog, context);
    if (output.requiresHuman) return null;
    const checked = validateAssistantOutput(output, catalog, '', null, context);
    if (checked.requiresHuman) return null;
    return {
      ...checked,
      replyDraft: (
        'Retomé la atención automática. Revisa el pedido pendiente antes de continuar.\n\n' +
        checked.replyDraft
      ).slice(0, 4000),
    };
  };
  const parsed = assistantOutputSchema.safeParse(row.pending_order);
  const pendingAt = row.pending_order_at ? new Date(row.pending_order_at).getTime() : 0;
  if (
    parsed.success &&
    usable(parsed.data) &&
    pendingAt > cutoff &&
    pendingAt > handledAt &&
    !events.some((event) => new Date(event.created_at).getTime() > pendingAt && blocked(event))
  )
    return proposal(await clarify(parsed.data, pendingAt));
  // Older releases discarded the cart during handover. Recover only a recent
  // explicit request that has no later order or safety-sensitive inbound event.
  // Confirmation is mandatory even when the original request was complete.
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    const at = new Date(event.created_at).getTime();
    if (at <= handledAt) break;
    if (event.order_id || event.status === 'processing' || blocked(event)) continue;
    if (events.slice(0, index).some(blocked)) continue;
    const text = event.payload.text as string;
    if (!isOrderRequest(text, catalog) && !needsEmojiInterpretation(text)) continue;
    const result = await createRulesProvider().generate(
      { text, catalog, estimatedMinutes: null },
      new AbortController().signal,
    );
    const output = validateAssistantOutput(result.output, catalog, text);
    if (output.intent !== 'order' || output.requiresHuman || !output.items.length) continue;
    return proposal({ ...(await clarify(output, at)), reason: 'collecting_order' });
  }
  return null;
}
