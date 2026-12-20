import { z } from 'zod';

const identifier = z.string().trim().min(1).max(200);
const canonicalUuid = z.uuid().transform((value) => value.toLowerCase());

export const channelOrderItemSchema = z.object({
  productId: canonicalUuid,
  quantity: z.number().int().min(1).max(100),
  notes: z.string().trim().max(500).default(''),
}).strict();

export const normalizedInboundSchema = z.object({
  channel: z.enum(['whatsapp', 'pedidosya', 'uber_eats', 'manual']),
  mode: z.enum(['simulated', 'manual', 'live']),
  externalEventId: identifier,
  externalCustomerId: identifier,
  occurredAt: z.iso.datetime({ offset: true })
    .refine((value) => Number.isFinite(Date.parse(value)), 'La fecha debe ser válida.')
    .transform((value) => new Date(value).toISOString()),
  text: z.string().trim().min(1).max(10000),
  order: z.object({
    externalOrderId: identifier,
    externalStatus: z.string().trim().min(1).max(100),
    deliveryMode: z.enum(['retiro', 'delivery']),
    deliveryAddress: z.string().trim().min(1).max(500).optional(),
    items: z.array(channelOrderItemSchema).min(1).max(100),
    notes: z.string().trim().max(1000).default(''),
  }).strict().optional(),
}).strict();

// The model may propose a draft, never prices, totals, SQL or confirmation state.
export const allergyContextSchema = z.object({
  status: z.enum(['unknown','none','declared']),
  allergens: z.array(z.string().trim().min(1).max(80)).max(20),
  excludedProductIds: z.array(canonicalUuid).max(100),
  catalogVersion: z.string().max(100).default(''),
}).strict();
export type AllergyContext = z.infer<typeof allergyContextSchema>;
export const assistantOutputSchema = z.object({
  intent: z.enum(['faq', 'order', 'human', 'unknown']),
  items: z.array(channelOrderItemSchema).max(100),
  deliveryMode: z.enum(['retiro', 'delivery']).nullable(),
  deliveryAddress: z.string().trim().min(1).max(500).nullable(),
  missingFields: z.array(z.string().trim().min(1).max(100)).max(100),
  requiresHuman: z.boolean(),
  reason: z.string().trim().max(1000),
  replyDraft: z.string().trim().max(4000),
  allergy: allergyContextSchema.optional(),
}).strict();

export type NormalizedInbound = z.infer<typeof normalizedInboundSchema>;
export type AssistantOutput = z.infer<typeof assistantOutputSchema>;
