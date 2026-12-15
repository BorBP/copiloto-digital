import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { externalOrderInputSchema, type ExternalOrderInput } from '@copiloto/contracts';
import { pedidosYaOrigin, readMarketplaceConfig, type MarketplaceConfig } from './config.js';
import { fingerprint } from '../database.js';

export { readMarketplaceConfig } from './config.js';
export type { MarketplaceConfig } from './config.js';
export class MarketplaceProviderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly uncertain = false,
  ) {
    super(message);
  }
}
export interface ProviderWebhookEvent {
  externalEventId: string;
  storeId: string;
  externalOrderId: string;
  occurredAt: string;
  kind: 'order' | 'cancelled' | 'status';
  externalStatus?: string;
  order?: ExternalOrderInput;
}
export interface MarketplaceCommandInput {
  channel: 'uber_eats' | 'pedidosya';
  storeId: string;
  orderId: string;
  action: 'accept' | 'reject' | 'ready';
  reason?: string;
  remoteOrderId?: string;
  providerData?: Record<string, unknown>;
}
export interface MarketplaceTransport {
  fetchOrder(storeId: string, orderId: string, signal: AbortSignal): Promise<ExternalOrderInput>;
  command(
    input: MarketplaceCommandInput,
    signal: AbortSignal,
  ): Promise<{ providerReference?: string }>;
}
const invalid = () =>
  new MarketplaceProviderError(
    'INVALID_PROVIDER_PAYLOAD',
    'El proveedor entregó un evento o pedido no compatible.',
  );
const notConfigured = () =>
  new MarketplaceProviderError(
    'PROVIDER_NOT_CONFIGURED',
    'Configura y habilita el proveedor para esta operación.',
  );
const identity = z.string().trim().min(1).max(200);
const text = z.string().max(1000);
const date = z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
const money = z
  .object({
    amount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    currency_code: z.string().regex(/^[A-Z]{3}$/),
  })
  .passthrough();
const secretValue = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\r\n]/.test(value);
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}
function checkedDate(value: string): string {
  return new Date(parse(date, value)).toISOString();
}
function safeInt(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}
function checkedProduct(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : parse(identity, value);
}

// Explicit ISO currency scale, never guessed from formatted display strings.
// Chile is CLP/1. Unknown currencies require an explicit implementation review.
export function currencyScale(currency: string): 1 | 100 | 1000 {
  if (['CLP', 'JPY', 'KRW'].includes(currency)) return 1;
  if (
    ['USD', 'EUR', 'GBP', 'ARS', 'BRL', 'COP', 'MXN', 'PEN', 'UYU', 'PYG', 'BOB'].includes(currency)
  )
    return currency === 'PYG' ? 1 : 100;
  if (['BHD', 'KWD', 'OMR'].includes(currency)) return 1000;
  throw new MarketplaceProviderError(
    'UNSUPPORTED_CURRENCY',
    'La moneda del proveedor necesita una escala explícita compatible.',
  );
}
export function decimalToMinor(value: unknown, scale: number): number {
  const string = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof string !== 'string' || !/^\d{1,15}(?:\.\d{1,6})?$/.test(string)) throw invalid();
  const [whole, decimal = ''] = string.split('.');
  const digits = Math.log10(scale);
  if (!Number.isInteger(digits) || decimal.slice(digits).replaceAll('0', '') !== '')
    throw invalid();
  const result =
    BigInt(whole!) * BigInt(scale) + BigInt(decimal.slice(0, digits).padEnd(digits, '0') || '0');
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid();
  return Number(result);
}

export function verifyUberSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (
    !Buffer.isBuffer(rawBody) ||
    !secretValue(secret) ||
    typeof signature !== 'string' ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
const uberEvent = z
  .object({
    event_id: identity,
    event_type: z.string().min(1).max(100),
    event_time: z.number().int().min(0).max(253402300799),
    meta: z.object({ user_id: identity, resource_id: identity }).passthrough(),
  })
  .passthrough();
export function parseUberWebhook(payload: unknown, expectedStoreId: string): ProviderWebhookEvent {
  const input = parse(uberEvent, payload);
  if (!expectedStoreId || input.meta.user_id !== expectedStoreId)
    throw new MarketplaceProviderError('STORE_MISMATCH', 'El evento corresponde a otro local.');
  const kind = ['orders.notification', 'orders.scheduled.notification'].includes(input.event_type)
    ? 'order'
    : ['orders.cancel', 'orders.failure'].includes(input.event_type)
      ? 'cancelled'
      : 'status';
  return {
    externalEventId: input.event_id,
    storeId: input.meta.user_id,
    externalOrderId: input.meta.resource_id,
    occurredAt: new Date(input.event_time * 1000).toISOString(),
    kind,
    externalStatus: kind === 'cancelled' ? 'CANCELED' : input.event_type,
  };
}

const uberItem = z
  .object({
    id: identity,
    title: z.string().min(1).max(300),
    quantity: z.number().positive().max(10000),
    price: z.object({ unit_price: money, total_price: money }).passthrough(),
    special_instructions: text.nullish(),
    special_requests: z.array(z.unknown()).nullish(),
    selected_modifier_groups: z
      .array(
        z
          .object({
            selected_items: z.array(z.unknown()).nullish(),
            removed_items: z.array(z.unknown()).nullish(),
          })
          .passthrough(),
      )
      .max(100)
      .nullish(),
  })
  .passthrough();
export function normalizeUberOrder(payload: unknown, expectedStoreId: string): ExternalOrderInput {
  const input = parse(
    z
      .object({
        id: identity,
        current_state: z.string().min(1).max(100),
        type: z.enum(['PICK_UP', 'DINE_IN', 'DELIVERY_BY_UBER', 'DELIVERY_BY_RESTAURANT']),
        store: z.object({ id: identity }).passthrough(),
        placed_at: date.optional(),
        cart: z
          .object({
            items: z.array(z.unknown()).min(1).max(100),
            special_instructions: text.nullish(),
          })
          .passthrough(),
        payment: z
          .object({
            charges: z.object({ total: money, sub_total: money.optional() }).catchall(z.unknown()),
          })
          .passthrough(),
        eater: z
          .object({
            delivery: z
              .object({
                location: z
                  .object({ street_address: z.string().min(1).max(500).optional() })
                  .passthrough()
                  .optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough(),
    payload,
  );
  if (input.store.id !== expectedStoreId)
    throw new MarketplaceProviderError('STORE_MISMATCH', 'El pedido corresponde a otro local.');
  const currency = input.payment.charges.total.currency_code;
  const amountFor = (value: unknown) => {
    const current = parse(money, value);
    if (current.currency_code !== currency) throw invalid();
    return current.amount;
  };
  const modifierItems = (
    groups: z.infer<typeof uberItem>['selected_modifier_groups'],
    depth = 0,
  ): ExternalOrderInput['items'][number]['modifiers'] => {
    if (depth > 4) throw invalid();
    const output: ExternalOrderInput['items'][number]['modifiers'] = [];
    for (const group of groups ?? []) {
      for (const raw of group.selected_items ?? []) {
        const child = parse(uberItem, raw);
        output.push({
          externalProductId: child.id,
          name: child.title,
          quantity: child.quantity,
          unitAmount: amountFor(child.price.unit_price),
          lineAmount: amountFor(child.price.total_price),
        });
        output.push(...modifierItems(child.selected_modifier_groups, depth + 1));
      }
      // Removed default ingredients remain explicit notes, never silently lost.
      for (const raw of group.removed_items ?? []) {
        const child = parse(
          z.object({ id: identity, title: z.string().min(1).max(300) }).passthrough(),
          raw,
        );
        output.push({
          externalProductId: child.id,
          name: `Sin ${child.title}`.slice(0, 300),
          quantity: 0,
          unitAmount: 0,
          lineAmount: 0,
        });
      }
    }
    return output;
  };
  const charges = Object.entries(input.payment.charges)
    .filter(([key]) => !['total', 'sub_total'].includes(key))
    .flatMap(([name, raw]) =>
      raw !== null && money.safeParse(raw).success ? [{ name, amount: amountFor(raw) }] : [],
    );
  const items = input.cart.items.map((raw) => {
    const item = parse(uberItem, raw);
    const specialNotes = (item.special_requests ?? []).map((raw) => {
      const request = parse(
        z
          .object({
            allergy: z
              .object({
                allergy_instructions: text.optional(),
                allergens_to_exclude: z
                  .array(
                    z
                      .object({ type: z.string().min(1).max(100), freeform_text: text.optional() })
                      .passthrough(),
                  )
                  .max(100)
                  .optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough(),
        raw,
      );
      if (!request.allergy)
        return 'Solicitud especial no reconocida: requiere revisar el pedido del proveedor antes de confirmar.';
      return [
        'ALERGIA: revisión humana obligatoria',
        request.allergy.allergy_instructions,
        ...(request.allergy.allergens_to_exclude ?? []).map((allergen) =>
          [allergen.type, allergen.freeform_text].filter(Boolean).join(': '),
        ),
      ]
        .filter(Boolean)
        .join('; ');
    });
    const notes = [item.special_instructions, ...specialNotes].filter(Boolean).join('\n');
    // No truncated allergy or preparation instructions. Oversized instructions
    // are incompatible and remain an explicit processing error for review.
    if (notes.length > 1000)
      throw new MarketplaceProviderError(
        'SPECIAL_INSTRUCTIONS_TOO_LONG',
        'Las instrucciones requieren revisión íntegra del pedido del proveedor.',
      );
    return {
      externalProductId: item.id,
      name: item.title,
      quantity: item.quantity,
      unitAmount: amountFor(item.price.unit_price),
      lineAmount: amountFor(item.price.total_price),
      notes,
      modifiers: modifierItems(item.selected_modifier_groups),
    };
  });
  const status = input.current_state;
  return parse(externalOrderInputSchema, {
    channel: 'uber_eats',
    storeId: input.store.id,
    externalOrderId: input.id,
    externalStatus: status,
    acceptanceStatus:
      status === 'ACCEPTED' || status === 'FINISHED'
        ? 'accepted'
        : status === 'DENIED'
          ? 'rejected'
          : status === 'CANCELED'
            ? 'cancelled'
            : status === 'CREATED'
              ? 'pending'
              : 'unknown',
    occurredAt: input.placed_at ? checkedDate(input.placed_at) : '1970-01-01T00:00:00.000Z',
    currency,
    moneyScale: currencyScale(currency),
    items,
    ...(input.payment.charges.sub_total
      ? { subtotalAmount: amountFor(input.payment.charges.sub_total) }
      : {}),
    totalAmount: amountFor(input.payment.charges.total),
    charges,
    deliveryMode: ['PICK_UP', 'DINE_IN'].includes(input.type) ? 'retiro' : 'delivery',
    ...(input.eater?.delivery?.location?.street_address
      ? { deliveryAddress: input.eater.delivery.location.street_address }
      : {}),
    notes: input.cart.special_instructions ?? '',
    rawFinancials: input.payment,
    providerData: {
      orderType: input.type,
      placedAtPresent: !!input.placed_at,
      specialRequests: input.cart.items.map(
        (raw) => (raw as Record<string, unknown>).special_requests ?? [],
      ),
    },
  });
}

// Current restaurant POS Plugin OpenAPI specifies HS512 and service=middleware.
// Pin that algorithm; do not trust the JWT header's choice or accept unsigned JWTs.
export function verifyPedidosYaJwt(
  authorization: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secretValue(secret) || typeof authorization !== 'string' || authorization.length > 16384)
    return false;
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/i.exec(
    authorization,
  );
  if (!match) return false;
  try {
    const header = JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8'));
    const claims = JSON.parse(Buffer.from(match[2]!, 'base64url').toString('utf8'));
    if (
      !header ||
      header.alg !== 'HS512' ||
      (header.typ !== undefined && header.typ !== 'JWT') ||
      !claims ||
      claims.service !== 'middleware'
    )
      return false;
    if (
      (claims.exp !== undefined && (!Number.isFinite(claims.exp) || claims.exp <= nowSeconds)) ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds))
    )
      return false;
    const expected = createHmac('sha512', secret)
      .update(match[1] + '.' + match[2])
      .digest();
    const signature = Buffer.from(match[3]!, 'base64url');
    return signature.length === expected.length && timingSafeEqual(signature, expected);
  } catch {
    return false;
  }
}
const quantity = z
  .union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)])
  .transform(Number)
  .pipe(z.number().positive().max(10000));
const pePrice = z.union([z.string(), z.number()]);
const peTopping = z
  .object({
    id: identity.nullish(),
    remoteCode: identity.nullish(),
    sku: identity.nullish(),
    name: z.string().min(1).max(300),
    quantity,
    price: pePrice,
    children: z.array(z.unknown()).max(100).nullish(),
  })
  .passthrough();
export function normalizePedidosYaOrder(
  payload: unknown,
  remoteId: string,
  currency = 'CLP',
): ExternalOrderInput {
  parse(identity, remoteId);
  const input = parse(
    z
      .object({
        token: identity,
        code: identity,
        createdAt: date,
        expeditionType: z.enum(['pickup', 'delivery']),
        comments: z.object({ customerComment: text.nullish() }).passthrough().nullish(),
        delivery: z
          .object({
            address: z.record(z.string(), z.unknown()).nullish(),
            expectedDeliveryTime: date.nullish(),
            riderPickupTime: date.nullish(),
          })
          .passthrough()
          .nullish(),
        pickup: z.object({ pickupTime: date.nullish() }).passthrough().nullish(),
        price: z
          .object({
            grandTotal: pePrice,
            totalNet: pePrice.optional(),
            vatTotal: pePrice.optional(),
            deliveryFees: z
              .array(z.object({ name: z.string().min(1).max(200), value: pePrice }).passthrough())
              .max(100)
              .optional(),
          })
          .passthrough(),
        discounts: z
          .array(z.object({ amount: pePrice }).passthrough())
          .max(100)
          .nullish(),
        products: z
          .array(
            z
              .object({
                id: identity.nullish(),
                remoteCode: identity.nullish(),
                sku: identity.nullish(),
                name: z.string().min(1).max(300),
                quantity,
                paidPrice: pePrice,
                unitPrice: pePrice,
                comment: text.nullish(),
                selectedToppings: z.array(peTopping).max(100).nullish(),
              })
              .passthrough(),
          )
          .min(1)
          .max(100),
        callbackUrls: z.record(z.string(), z.string().max(2048)).nullish(),
        payment: z.record(z.string(), z.unknown()).optional(),
        expiryDate: date.optional(),
        test: z.boolean().optional(),
        platformRestaurant: z.object({ id: identity }).passthrough().optional(),
      })
      .passthrough(),
    payload,
  );
  const scale = currencyScale(currency);
  const toAmount = (value: unknown) => decimalToMinor(value, scale);
  const flatten = (
    toppings: unknown[],
    depth = 0,
  ): ExternalOrderInput['items'][number]['modifiers'] => {
    if (depth > 4) throw invalid();
    return toppings.flatMap((raw) => {
      const child = parse(peTopping, raw);
      const unitAmount = toAmount(child.price);
      return [
        {
          externalProductId: checkedProduct(child.remoteCode ?? child.sku ?? child.id),
          name: child.name,
          quantity: child.quantity,
          unitAmount,
          lineAmount: safeInt(unitAmount * child.quantity),
        },
        ...flatten(child.children ?? [], depth + 1),
      ];
    });
  };
  const address = input.delivery?.address;
  const addressParts = address
    ? ['street', 'number', 'flat', 'city', 'postcode'].flatMap((key) =>
        typeof address[key] === 'string' ? [address[key]] : [],
      )
    : [];
  const callbackUrls = input.callbackUrls ?? {};
  const acceptanceTime =
    input.expeditionType === 'pickup'
      ? input.pickup?.pickupTime
      : (input.delivery?.riderPickupTime ?? input.delivery?.expectedDeliveryTime);
  return parse(externalOrderInputSchema, {
    channel: 'pedidosya',
    storeId: remoteId,
    externalOrderId: input.token,
    externalStatus: callbackUrls.orderAcceptedUrl ? 'RECEIVED' : 'ACCEPTED',
    acceptanceStatus: callbackUrls.orderAcceptedUrl ? 'pending' : 'accepted',
    occurredAt: checkedDate(input.createdAt),
    currency,
    moneyScale: scale,
    items: input.products.map((product) => ({
      externalProductId: checkedProduct(product.remoteCode ?? product.sku ?? product.id),
      name: product.name,
      quantity: product.quantity,
      unitAmount: toAmount(product.unitPrice),
      lineAmount: toAmount(product.paidPrice),
      notes: product.comment ?? '',
      modifiers: flatten(product.selectedToppings ?? []),
    })),
    discountAmount: safeInt(
      (input.discounts ?? []).reduce((sum, discount) => sum + toAmount(discount.amount), 0),
    ),
    totalAmount: toAmount(input.price.grandTotal),
    charges: (input.price.deliveryFees ?? []).map((fee) => ({
      name: fee.name,
      amount: toAmount(fee.value),
    })),
    deliveryMode: input.expeditionType === 'pickup' ? 'retiro' : 'delivery',
    ...(addressParts.length ? { deliveryAddress: addressParts.join(', ').slice(0, 500) } : {}),
    notes: input.comments?.customerComment ?? '',
    rawFinancials: {
      price: input.price,
      discounts: input.discounts ?? [],
      payment: input.payment ?? {},
      productPrices: input.products.map((product) => ({
        paidPrice: product.paidPrice,
        unitPrice: product.unitPrice,
        selectedToppings: product.selectedToppings ?? [],
      })),
    },
    providerData: {
      callbackUrls,
      displayCode: input.code,
      ...(acceptanceTime ? { acceptanceTime } : {}),
      ...(input.expiryDate ? { expiryDate: input.expiryDate } : {}),
      ...(input.test !== undefined ? { test: input.test } : {}),
    },
  });
}

export function parsePedidosYaStatus(
  payload: unknown,
  remoteId: string,
  remoteOrderId: string,
): ProviderWebhookEvent {
  parse(identity, remoteId);
  parse(identity, remoteOrderId);
  const input = parse(
    z
      .object({
        status: z.string().min(1).max(100),
        message: text,
        occurredAt: date.optional(),
        updatedOrder: z.unknown().optional(),
      })
      .passthrough(),
    payload,
  );
  const hash = fingerprint({ remoteId, remoteOrderId, payload });
  // Older POS status callbacks omit a timestamp. A stable sentinel is kept
  // distinct from local receipt time; it must not claim ordering evidence.
  return {
    externalEventId: 'status:' + hash,
    storeId: remoteId,
    externalOrderId: remoteOrderId,
    occurredAt: input.occurredAt ? checkedDate(input.occurredAt) : '1970-01-01T00:00:00.000Z',
    kind: input.status === 'ORDER_CANCELLED' ? 'cancelled' : 'status',
    externalStatus: input.status,
  };
}

async function boundedJson(response: Response): Promise<unknown> {
  const limit = 512 * 1024;
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > limit) {
    void response.body?.cancel().catch(() => {});
    throw invalid();
  }
  if (!response.body) throw invalid();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw invalid();
      }
      chunks.push(result.value);
    }
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    reader.releaseLock();
  }
}
function httpError(response: Response, businessRequest: boolean): never {
  void response.body?.cancel().catch(() => {});
  throw new MarketplaceProviderError(
    response.status === 401 || response.status === 403
      ? 'PROVIDER_AUTH_FAILED'
      : 'PROVIDER_REQUEST_FAILED',
    'El proveedor no confirmó la operación solicitada.',
    businessRequest && (response.status >= 500 || response.status === 408),
  );
}
export function createMarketplaceTransport(
  config: MarketplaceConfig = readMarketplaceConfig(),
  fetchImpl: typeof fetch = globalThis.fetch,
): MarketplaceTransport {
  const cached = new Map<string, { value: string; until: number }>();
  async function token(channel: 'uber_eats' | 'pedidosya', signal: AbortSignal): Promise<string> {
    if (signal.aborted)
      throw new MarketplaceProviderError(
        'PROVIDER_ABORTED',
        'La operación se canceló antes de contactar al proveedor.',
      );
    const old = cached.get(channel);
    if (old && old.until > Date.now()) return old.value;
    let url: string;
    let form: URLSearchParams;
    if (channel === 'uber_eats') {
      const current = config.uber;
      if (
        !current.enabled ||
        !secretValue(current.clientId) ||
        !secretValue(current.clientSecret) ||
        !current.storeId
      )
        throw notConfigured();
      url =
        current.environment === 'sandbox'
          ? 'https://sandbox-auth.uber.com/oauth/v2/token'
          : 'https://auth.uber.com/oauth/v2/token';
      form = new URLSearchParams({
        client_id: current.clientId,
        client_secret: current.clientSecret,
        grant_type: 'client_credentials',
        scope: 'eats.order eats.store.orders.read',
      });
    } else {
      const current = config.pedidosya;
      if (
        !current.enabled ||
        !secretValue(current.username) ||
        !secretValue(current.password) ||
        !current.remoteId
      )
        throw notConfigured();
      let origin: string;
      try {
        origin = pedidosYaOrigin(current.apiOrigin);
      } catch {
        throw notConfigured();
      }
      url = origin + '/v2/login';
      form = new URLSearchParams({
        username: current.username,
        password: current.password,
        grant_type: 'client_credentials',
      });
    }
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
    } catch {
      throw new MarketplaceProviderError(
        'PROVIDER_AUTH_UNAVAILABLE',
        'No fue posible autenticar con el proveedor.',
      );
    }
    if (!response.ok) httpError(response, false);
    let result: { access_token: string; expires_in: number; token_type: string };
    try {
      result = parse(
        z
          .object({
            access_token: z.string().min(1).max(8192).regex(/^\S+$/),
            expires_in: z.number().positive().max(2678400),
            token_type: z.string().regex(/^bearer$/i),
          })
          .passthrough(),
        await boundedJson(response),
      );
    } catch {
      throw new MarketplaceProviderError(
        'PROVIDER_AUTH_INVALID',
        'El proveedor no entregó una credencial válida.',
      );
    }
    cached.set(channel, {
      value: result.access_token,
      until: Date.now() + Math.max(0, result.expires_in - 60) * 1000,
    });
    return result.access_token;
  }
  async function request(
    channel: 'uber_eats' | 'pedidosya',
    url: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<Response> {
    const auth = await token(channel, signal);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${auth}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new MarketplaceProviderError(
        'PROVIDER_UNAVAILABLE',
        'No se pudo comprobar el resultado del proveedor.',
        body !== undefined,
      );
    }
    if (!response.ok) {
      if (response.status === 401) cached.delete(channel);
      httpError(response, body !== undefined);
    }
    return response;
  }
  return {
    async fetchOrder(storeId, orderId, signal) {
      if (!config.uber.enabled || storeId !== config.uber.storeId) throw notConfigured();
      parse(identity, orderId);
      const origin =
        config.uber.environment === 'sandbox'
          ? 'https://test-api.uber.com'
          : 'https://api.uber.com';
      const response = await request(
        'uber_eats',
        origin + '/v2/eats/order/' + encodeURIComponent(orderId),
        signal,
      );
      try {
        const parsed = normalizeUberOrder(await boundedJson(response), storeId);
        if (parsed.externalOrderId !== orderId) throw invalid();
        return parsed;
      } catch {
        throw new MarketplaceProviderError(
          'PROVIDER_ORDER_INVALID',
          'El proveedor entregó un pedido incompatible o de otra identidad.',
        );
      }
    },
    async command(input, signal) {
      parse(identity, input.orderId);
      parse(identity, input.storeId);
      if (
        input.reason !== undefined &&
        (typeof input.reason !== 'string' || input.reason.length > 500)
      )
        throw invalid();
      if (!['accept', 'reject', 'ready'].includes(input.action)) throw invalid();
      if (input.action === 'reject' && !input.reason?.trim())
        throw new MarketplaceProviderError(
          'REASON_REQUIRED',
          'Indica un motivo para rechazar el pedido.',
        );
      let url: string;
      let body: unknown;
      let expectedStatus: number;
      if (input.channel === 'uber_eats') {
        if (!config.uber.enabled || config.uber.storeId !== input.storeId) throw notConfigured();
        if (input.action === 'ready')
          throw new MarketplaceProviderError(
            'PROVIDER_ACTION_UNSUPPORTED',
            'La señal de listo de Uber requiere verificar la capacidad específica concedida; no se envió.',
          );
        const origin =
          config.uber.environment === 'sandbox'
            ? 'https://test-api.uber.com'
            : 'https://api.uber.com';
        url =
          origin +
          '/v1/eats/orders/' +
          encodeURIComponent(input.orderId) +
          (input.action === 'accept' ? '/accept_pos_order' : '/deny_pos_order');
        body =
          input.action === 'accept'
            ? {
                reason: input.reason?.trim() || 'Aceptado por el personal de Copiloto Digital',
                ...(input.remoteOrderId
                  ? { external_reference_id: parse(identity, input.remoteOrderId) }
                  : {}),
              }
            : { reason: { code: 'OTHER', explanation: input.reason!.trim() } };
        expectedStatus = 204;
      } else if (input.channel === 'pedidosya') {
        if (!config.pedidosya.enabled || config.pedidosya.remoteId !== input.storeId)
          throw notConfigured();
        let origin: string;
        try {
          origin = pedidosYaOrigin(config.pedidosya.apiOrigin);
        } catch {
          throw notConfigured();
        }
        const key =
          input.action === 'accept'
            ? 'orderAcceptedUrl'
            : input.action === 'reject'
              ? 'orderRejectedUrl'
              : 'orderPreparedUrl';
        const callbacks = input.providerData?.['callbackUrls'];
        const supplied =
          callbacks && typeof callbacks === 'object'
            ? (callbacks as Record<string, unknown>)[key]
            : undefined;
        if (typeof supplied !== 'string')
          throw new MarketplaceProviderError(
            'PROVIDER_ACTION_UNSUPPORTED',
            'El pedido no habilita ese cambio de estado ante PedidosYa.',
          );
        const expectedPath =
          input.action === 'ready'
            ? '/v2/orders/' + encodeURIComponent(input.orderId) + '/preparation-completed'
            : '/v2/order/status/' + encodeURIComponent(input.orderId);
        let callback: URL;
        try {
          callback = new URL(supplied);
        } catch {
          throw invalid();
        }
        if (
          callback.origin !== origin ||
          callback.pathname !== expectedPath ||
          callback.username ||
          callback.password ||
          callback.search ||
          callback.hash
        )
          throw new MarketplaceProviderError(
            'INVALID_PROVIDER_CALLBACK',
            'La URL de actualización del proveedor no está permitida.',
          );
        url = callback.href;
        expectedStatus = 200;
        if (input.action === 'accept') {
          const acceptanceTime = input.providerData?.['acceptanceTime'];
          if (typeof acceptanceTime !== 'string')
            throw new MarketplaceProviderError(
              'ACCEPTANCE_TIME_REQUIRED',
              'El pedido necesita un horario de aceptación válido revisado por el personal.',
            );
          body = {
            status: 'order_accepted',
            acceptanceTime: checkedDate(acceptanceTime),
            remoteOrderId: parse(identity, input.remoteOrderId ?? input.orderId),
          };
        } else if (input.action === 'reject')
          body = {
            status: 'order_rejected',
            message: input.reason!.trim(),
            reason: 'MENU_ACCOUNT_SETTINGS',
          };
        else body = {};
      } else throw notConfigured();
      const response = await request(input.channel, url, signal, body);
      if (response.status !== expectedStatus) {
        void response.body?.cancel().catch(() => {});
        throw new MarketplaceProviderError(
          'PROVIDER_RESULT_UNCERTAIN',
          'El proveedor no devolvió el comprobante esperado. Comprueba el pedido antes de repetir.',
          true,
        );
      }
      if (expectedStatus === 200) {
        try {
          const result = await boundedJson(response);
          const valid =
            input.action === 'ready'
              ? z
                  .object({ code: z.literal('OK') })
                  .passthrough()
                  .safeParse(result).success
              : z
                  .object({ message: z.string().min(1).max(1000) })
                  .passthrough()
                  .safeParse(result).success;
          if (!valid) throw invalid();
        } catch {
          throw new MarketplaceProviderError(
            'PROVIDER_RESULT_UNCERTAIN',
            'El proveedor respondió sin un comprobante compatible. Comprueba el pedido antes de repetir.',
            true,
          );
        }
      }
      return { providerReference: input.orderId };
    },
  };
}
