import { z } from 'zod';

export const channelSchema = z.enum(['whatsapp', 'pedidosya', 'uber_eats', 'manual']);
export const orderStatusSchema = z.enum([
  'borrador', 'pendiente_revision', 'confirmado', 'preparando', 'listo',
  'entregado', 'rechazado', 'cancelado',
]);
export const deliveryModeSchema = z.enum(['retiro', 'delivery']);

export const draftItemSchema = z.object({
  productId: z.uuid(),
  quantity: z.number().int().min(1).max(100),
  notes: z.string().trim().max(500).default(''),
}).strict();

// The caller cannot supply prices, totals, confirmation or an arbitrary state.
// Those values belong to the backend and the human confirmation workflow.
export const orderDraftSchema = z.object({
  channel: channelSchema,
  externalOrderId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: z.uuid(),
  deliveryMode: deliveryModeSchema,
  deliveryAddress: z.string().trim().min(1).max(500).optional(),
  items: z.array(draftItemSchema).min(1).max(100),
  notes: z.string().trim().max(1000).default(''),
}).strict().superRefine((value, ctx) => {
  if (value.deliveryMode === 'delivery' && !value.deliveryAddress) {
    ctx.addIssue({ code: 'custom', path: ['deliveryAddress'], message: 'Indica la dirección para delivery.' });
  }
});

export type Channel = z.infer<typeof channelSchema>;
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type OrderDraft = z.infer<typeof orderDraftSchema>;

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string().optional(),
});
