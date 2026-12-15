import { z } from 'zod';

export const marketplaceChannelSchema = z.enum(['uber_eats', 'pedidosya']);
export const marketplaceEnvironmentSchema = z.enum(['sandbox', 'production']);
const identity = z.string().trim().min(1).max(200);
const amount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const signedAmount = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const externalProductId = identity.nullable();
const modifier = z
  .object({
    externalProductId,
    name: z.string().trim().min(1).max(300),
    quantity: z.number().finite().min(0).max(10000),
    unitAmount: amount,
    lineAmount: amount,
  })
  .strict();

// Provider amounts are kept in the explicit original scale. They are NEVER
// silently interpreted as CLP integers or replaced with local catalogue prices.
export const externalOrderInputSchema = z
  .object({
    channel: marketplaceChannelSchema,
    storeId: identity,
    externalOrderId: identity,
    externalStatus: z.string().trim().min(1).max(100),
    acceptanceStatus: z
      .enum(['pending', 'accepted', 'rejected', 'cancelled', 'unknown'])
      .optional(),
    occurredAt: z.iso.datetime({ offset: true }),
    currency: z.string().regex(/^[A-Z]{3}$/),
    moneyScale: z.union([z.literal(1), z.literal(100), z.literal(1000), z.literal(10000)]),
    items: z
      .array(
        z
          .object({
            externalProductId,
            name: z.string().trim().min(1).max(300),
            quantity: z.number().finite().positive().max(10000),
            unitAmount: amount,
            lineAmount: amount,
            notes: z.string().max(1000).default(''),
            modifiers: z.array(modifier).max(100).default([]),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    subtotalAmount: amount.optional(),
    discountAmount: amount.optional(),
    charges: z
      .array(z.object({ name: z.string().trim().min(1).max(200), amount: signedAmount }).strict())
      .max(100)
      .default([]),
    totalAmount: amount,
    deliveryMode: z.enum(['retiro', 'delivery']),
    deliveryAddress: z.string().trim().min(1).max(500).optional(),
    notes: z.string().max(1000).default(''),
    rawFinancials: z.record(z.string(), z.json()).optional(),
    // Private transport metadata (e.g. order token / callback), never returned in
    // staff DTOs or logs. Outbound code validates the provider host and path again.
    providerData: z.record(z.string(), z.json()).optional(),
  })
  .strict();

export const marketplaceEventSchema = z
  .object({
    channel: marketplaceChannelSchema,
    environment: marketplaceEnvironmentSchema,
    externalEventId: identity,
    storeId: identity,
    externalOrderId: identity,
    occurredAt: z.iso.datetime({ offset: true }),
    kind: z.enum(['order', 'cancelled', 'status']),
    externalStatus: z.string().max(100).optional(),
    order: externalOrderInputSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.order &&
      (value.order.channel !== value.channel ||
        value.order.storeId !== value.storeId ||
        value.order.externalOrderId !== value.externalOrderId)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'La identidad del pedido no coincide con su evento.',
      });
  });

export const marketplaceMappingSchema = z
  .object({
    channel: marketplaceChannelSchema,
    environment: marketplaceEnvironmentSchema,
    storeId: identity,
    externalProductId: identity,
    kind: z.enum(['product', 'modifier']).default('product'),
    productId: z
      .uuid()
      .transform((value) => value.toLowerCase())
      .nullable(),
    // A modifier must be explicitly mapped to a product or explicitly reviewed
    // as a kitchen note; nothing is silently discarded.
    asNote: z.boolean().default(false),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (value) => (value.productId !== null) !== value.asNote,
    'Elige producto o nota revisada.',
  );

export const marketplaceCommandSchema = z
  .object({
    action: z.enum(['accept', 'reject', 'ready']),
    idempotencyKey: z.uuid(),
    reason: z.string().trim().max(500).default(''),
  })
  .strict()
  .refine(
    (value) => value.action !== 'reject' || value.reason.length > 0,
    'Indica el motivo del rechazo.',
  );

export const marketplaceReconciliationSchema = z
  .object({
    expectedAttempt: z.number().int().min(0).max(2147483647),
    acceptanceStatus: z.enum(['pending', 'accepted', 'rejected', 'cancelled']),
    actionApplied: z.boolean(),
    evidence: z.string().trim().min(10).max(1000),
  })
  .strict();

export type ExternalOrderInput = z.infer<typeof externalOrderInputSchema>;
export type MarketplaceEvent = z.infer<typeof marketplaceEventSchema>;
export type MarketplaceMapping = z.infer<typeof marketplaceMappingSchema>;
export type MarketplaceCommand = z.infer<typeof marketplaceCommandSchema>;
export type MarketplaceReconciliation = z.infer<typeof marketplaceReconciliationSchema>;
export type MarketplaceChannel = z.infer<typeof marketplaceChannelSchema>;
