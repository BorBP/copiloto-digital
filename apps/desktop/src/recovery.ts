import { assistantSettingsSchema, availabilityUpdateSchema, confirmOrderSchema, orderDraftSchema,
  orderDraftUpdateSchema, orderTransitionSchema, orderPaymentConfirmationSchema, usefulResponseSchema, marketplaceReconciliationSchema, simulatedReplySchema,productCreateSchema,productUpdateSchema } from '@copiloto/contracts';
import type { Write } from './api';

export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
export interface PendingStore { load(): Write | null; save(write: Write): void; clear(): void }
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const match = (path: string, suffix = '') => new RegExp(`^/orders/${uuid}${suffix}$`, 'i').test(path);

// Only known business commands may reach disk. In particular, a login body,
// bearer token, arbitrary URL or headers can never become a recovery record.
export function isRecoverableWrite(value: unknown): value is Write {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !['path', 'method', 'body'].includes(key)) || typeof input.path !== 'string') return false;
  const { path, method, body } = input;
  let schema: { safeParse(input: unknown): { success: boolean } } | undefined;
  if (path === '/orders' && method === 'POST') schema = orderDraftSchema;
  else if (match(path) && method === 'PATCH') schema = orderDraftUpdateSchema;
  else if (match(path, '/confirm') && method === 'POST') schema = confirmOrderSchema;
  else if (match(path, '/payment') && method === 'POST') schema = orderPaymentConfirmationSchema;
  else if (match(path, '/status') && method === 'PATCH') schema = orderTransitionSchema;
  else if (new RegExp(`^/products/${uuid}/availability$`, 'i').test(path) && method === 'PATCH') schema = availabilityUpdateSchema;
  else if(path==='/products'&&method==='POST')schema=productCreateSchema;
  else if(new RegExp(`^/products/${uuid}$`,'i').test(path)&&method==='PATCH')schema=productUpdateSchema;
  else if (path === '/settings/assistant' && method === 'PATCH') schema = assistantSettingsSchema;
  else if (new RegExp(`^/conversations/${uuid}/messages/${uuid}/useful-response$`, 'i').test(path) && method === 'POST') schema = usefulResponseSchema;
  else if (new RegExp(`^/conversations/${uuid}/reply-simulated$`, 'i').test(path) && method === 'POST') schema = simulatedReplySchema;
  else if (new RegExp(`^/marketplaces/commands/${uuid}/reconcile$`, 'i').test(path) && method === 'POST') schema = marketplaceReconciliationSchema;
  else if (new RegExp(`^/marketplaces/orders/${uuid}/commands$`, 'i').test(path) && method === 'POST') {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    const value = body as Record<string, unknown>;
    return Object.keys(value).every(key => ['action', 'idempotencyKey', 'reason'].includes(key)) &&
      typeof value.action === 'string' && ['accept', 'reject', 'ready'].includes(value.action) &&
      typeof value.idempotencyKey === 'string' && new RegExp(`^${uuid}$`, 'i').test(value.idempotencyKey) &&
      (value.reason === undefined || (typeof value.reason === 'string' && value.reason.length <= 500));
  }
  else if ((new RegExp(`^/conversations/${uuid}/(takeover|resume)$`, 'i').test(path) ||
    new RegExp(`^/channels/(events/${uuid}/retry|outbound/${uuid}/dispatch)$`, 'i').test(path) ||
    new RegExp(`^/marketplaces/events/${uuid}/retry$`, 'i').test(path) ||
    new RegExp(`^/marketplaces/commands/${uuid}/dispatch$`, 'i').test(path)) && method === 'POST') {
    return body === undefined || (!!body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0);
  }
  return schema?.safeParse(body).success ?? false;
}

export function pendingStore(storage: StorageLike, origin: string, userId: string): PendingStore {
  if (!new RegExp(`^${uuid}$`, 'i').test(userId) || new URL(origin).origin !== origin) throw new Error('Identidad de recuperación no válida.');
  // Separate both backend identity and authenticated user. No record is loaded
  // before login, and a different account never inherits another user's write.
  const key = `copiloto.pending.v1:${encodeURIComponent(origin)}:${userId.toLowerCase()}`;
  return {
    load() {
      const raw = storage.getItem(key);
      if (raw === null) return null;
      if (raw.length > 128 * 1024) throw new Error('Registro de recuperación no válido.');
      const record = JSON.parse(raw);
      if (!record || record.version !== 1 || Object.keys(record).some(key => !['version', 'write'].includes(key)) || !isRecoverableWrite(record.write)) {
        throw new Error('Registro de recuperación no válido.');
      }
      return record.write;
    },
    save(write) {
      if (!isRecoverableWrite(write)) throw new Error('La operación no admite recuperación segura.');
      const serialized = JSON.stringify({ version: 1, write });
      if (serialized.length > 128 * 1024) throw new Error('La operación supera el límite de recuperación.');
      storage.setItem(key, serialized);
    },
    clear() { storage.removeItem(key); },
  };
}
