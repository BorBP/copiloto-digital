import { z } from 'zod';

export * from './channels.js';
export * from './marketplaces.js';
export * from './pilot.js';

export const channelSchema = z.enum(['whatsapp', 'pedidosya', 'uber_eats', 'manual']);
export const orderStatusSchema = z.enum([
  'borrador', 'pendiente_revision', 'confirmado', 'preparando', 'listo',
  'en_reparto', 'entregado', 'rechazado', 'cancelado',
]);
export const deliveryModeSchema = z.enum(['retiro', 'delivery']);
export const roleSchema = z.enum(['admin', 'atencion', 'cocina']);
export const productCategorySchema=z.enum(['rolls','handrolls','nigiri_sashimi','combos','entradas','bebidas','salsas','postres','otros']);
export type ProductCategory=z.infer<typeof productCategorySchema>;
const promotionDate=z.iso.datetime({offset:true}).refine(value=>Number.isFinite(Date.parse(value)),'Fecha no válida').nullable();
const catalogFields={category:productCategorySchema,description:z.string().trim().max(2000),pieces:z.number().int().min(1).max(2000).nullable(),active:z.boolean(),isPromotion:z.boolean(),promotionStartsAt:promotionDate,promotionEndsAt:promotionDate};
function validPromotion(value:{isPromotion?:boolean;promotionStartsAt?:string|null;promotionEndsAt?:string|null}){
  return !(value.isPromotion===false&&(value.promotionStartsAt||value.promotionEndsAt))&&
    !(value.promotionStartsAt&&value.promotionEndsAt&&Date.parse(value.promotionStartsAt)>=Date.parse(value.promotionEndsAt));
}

const expectedVersionSchema = z.number().int().positive();
const estimatedMinutesSchema = z.number().int().min(0).max(1440);
const uuidSchema = z.uuid().transform((value) => value.toLowerCase());

export const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(3).max(64).regex(/^[a-z0-9_.-]+$/),
  // Password whitespace is significant and must not be silently changed.
  password: z.string().min(1).max(128),
}).strict();

export const productCreateSchema = z.object({
  idempotencyKey:uuidSchema.optional(),
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  priceClp: z.number().int().min(0).max(2147483647),
  available: z.boolean().default(true),
  category:catalogFields.category.default('otros'),description:catalogFields.description.default(''),pieces:catalogFields.pieces.default(null),
  active:catalogFields.active.default(true),isPromotion:catalogFields.isPromotion.default(false),
  promotionStartsAt:catalogFields.promotionStartsAt.default(null),promotionEndsAt:catalogFields.promotionEndsAt.default(null),
  allergens:z.array(z.string().trim().min(1).max(80)).max(20).default([]),
}).strict().refine(validPromotion,{message:'Revisa la vigencia de la promoción.'}).refine(value=>!value.isPromotion||(value.description.length>=3&&value.pieces!==null),{message:'Una promoción debe indicar su composición y número de piezas.'});

export const availabilityUpdateSchema = z.object({
  available: z.boolean(),
  expectedVersion: expectedVersionSchema,
}).strict();

export const productUpdateSchema = z.object({
  expectedVersion: expectedVersionSchema,
  name: z.string().trim().min(1).max(200).optional(),
  priceClp: z.number().int().min(0).max(2147483647).optional(),
  category:catalogFields.category.optional(),description:catalogFields.description.optional(),pieces:catalogFields.pieces.optional(),
  active:catalogFields.active.optional(),isPromotion:catalogFields.isPromotion.optional(),
  promotionStartsAt:catalogFields.promotionStartsAt.optional(),promotionEndsAt:catalogFields.promotionEndsAt.optional(),
  allergens:z.array(z.string().trim().min(1).max(80)).max(20).optional(),
}).strict().refine(value=>Object.keys(value).some(key=>key!=='expectedVersion'),{message:'Indica los campos que deseas modificar.'}).refine(validPromotion,{message:'Revisa la vigencia de la promoción.'});

export const draftItemSchema = z.object({
  productId: uuidSchema,
  quantity: z.number().int().min(1).max(100),
  notes: z.string().trim().max(500).default(''),
}).strict();

// The caller cannot supply prices, totals, confirmation or an arbitrary state.
// Those values belong to the backend and the human confirmation workflow.
export const orderDraftSchema = z.object({
  channel: channelSchema,
  conversationId: uuidSchema.optional(),
  externalOrderId: z.string().trim().min(1).max(200).optional(),
  idempotencyKey: uuidSchema,
  deliveryMode: deliveryModeSchema,
  deliveryAddress: z.string().trim().min(1).max(500).optional(),
  items: z.array(draftItemSchema).min(1).max(100),
  notes: z.string().trim().max(1000).default(''),
}).strict().superRefine((value, ctx) => {
  if (value.deliveryMode === 'delivery' && !value.deliveryAddress) {
    ctx.addIssue({ code: 'custom', path: ['deliveryAddress'], message: 'Indica la dirección para delivery.' });
  }
});

// Channel identity and creation idempotency cannot be rewritten while editing.
export const orderDraftUpdateSchema = z.object({
  expectedVersion: expectedVersionSchema,
  deliveryMode: deliveryModeSchema,
  deliveryAddress: z.string().trim().min(1).max(500).optional(),
  items: z.array(draftItemSchema).min(1).max(100),
  notes: z.string().trim().max(1000).default(''),
}).strict().superRefine((value, ctx) => {
  if (value.deliveryMode === 'delivery' && !value.deliveryAddress) {
    ctx.addIssue({ code: 'custom', path: ['deliveryAddress'], message: 'Indica la dirección para delivery.' });
  }
});

export const confirmOrderSchema = z.object({
  expectedVersion: expectedVersionSchema,
  idempotencyKey: uuidSchema,
  estimatedMinutes: estimatedMinutesSchema.nullable().optional(),
  externalReviewAcknowledged: z.boolean().optional(),
  allergyReviewAcknowledged: z.boolean().optional(),
}).strict();

export const orderPaymentConfirmationSchema = z.object({
  expectedVersion: expectedVersionSchema,
  idempotencyKey: uuidSchema,
}).strict();

export const paymentEligibleOrderStatuses: readonly OrderStatus[] = ['confirmado', 'preparando', 'listo', 'en_reparto'];

export const orderTransitionSchema = z.object({
  // Confirmation has a dedicated human-authorized endpoint.
  status: orderStatusSchema.exclude(['confirmado']),
  expectedVersion: expectedVersionSchema,
  idempotencyKey: uuidSchema,
  reason: z.string().trim().max(500).default(''),
}).strict();

export const conversationCreateSchema = z.object({
  channel: channelSchema,
  externalCustomerId: z.string().trim().min(1).max(200),
}).strict();

export const messageCreateSchema = z.object({
  externalMessageId: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10000),
  direction: z.enum(['inbound', 'outbound']).default('inbound'),
}).strict();

// A human reply in a synthetic WhatsApp conversation is a separate operation
// from registering a message or dispatching a provider-backed response.
export const simulatedReplySchema = z.object({
  externalMessageId: z.string().regex(/^human-sim:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
    .transform(value => value.toLowerCase()),
  body: z.string().trim().min(1).max(4000),
}).strict();

export const usefulResponseSchema = z.object({
  responseMessageId: uuidSchema,
}).strict();

export const metricsQuerySchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  scope: z.enum(['operational','simulated','all']).optional(),
}).strict().refine((value) => (!value.from || Number.isFinite(Date.parse(value.from))) &&
  (!value.to || Number.isFinite(Date.parse(value.to))) &&
  (!value.from || !value.to || Date.parse(value.from) < Date.parse(value.to)), {
  message: 'El inicio de la ventana debe ser anterior al fin.',
});

export const assistantSettingsSchema = z.object({
  assistantPaused: z.boolean(),
  estimatedMinutes: estimatedMinutesSchema.nullable().optional(),
  expectedVersion: expectedVersionSchema,
}).strict();

export type Channel = z.infer<typeof channelSchema>;
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type OrderDraft = z.infer<typeof orderDraftSchema>;
export type Role = z.infer<typeof roleSchema>;
export type Login = z.infer<typeof loginSchema>;
export type ProductCreate = z.infer<typeof productCreateSchema>;
export type ProductUpdate = z.infer<typeof productUpdateSchema>;
export type AvailabilityUpdate = z.infer<typeof availabilityUpdateSchema>;
export type OrderDraftUpdate = z.infer<typeof orderDraftUpdateSchema>;
export type ConfirmOrder = z.infer<typeof confirmOrderSchema>;
export type OrderPaymentConfirmation = z.infer<typeof orderPaymentConfirmationSchema>;
export type OrderTransition = z.infer<typeof orderTransitionSchema>;
export type ConversationCreate = z.infer<typeof conversationCreateSchema>;
export type MessageCreate = z.infer<typeof messageCreateSchema>;
export type SimulatedReply = z.infer<typeof simulatedReplySchema>;
export type UsefulResponse = z.infer<typeof usefulResponseSchema>;
export type MetricsQuery = z.infer<typeof metricsQuerySchema>;
export type AssistantSettingsUpdate = z.infer<typeof assistantSettingsSchema>;

export interface Product {
  id: string;
  sku: string;
  name: string;
  priceClp: number;
  available: boolean;
  version: number;
  updatedAt: string;
  category?:ProductCategory;description?:string;pieces?:number|null;active?:boolean;isPromotion?:boolean;
  promotionStartsAt?:string|null;promotionEndsAt?:string|null;stockAvailable?:boolean;
  saleStatus?:'available'|'unavailable'|'scheduled'|'expired'|'archived';
  allergens?:string[];
}

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string().optional(),
});
