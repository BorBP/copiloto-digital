import type { Api } from './api';
import type { Order, Product } from './types';

/** Solo la compilación web de la demo define esta variable; el instalador nunca la trae. */
export const demoMode = import.meta.env?.VITE_DEMO_MODE === 'true';

export interface RepeatedOrderResult {
  orderId: string;
  duplicated: boolean;
  conflictRejected: boolean;
}

/**
 * Envía un pedido, lo repite idéntico como si se hubiera cortado la red y finalmente
 * reutiliza su clave con otros datos. Informa lo que respondió el servidor.
 */
export async function sendRepeatedOrder(
  api: Api,
  products: Pick<Product, 'id' | 'available'>[],
): Promise<RepeatedOrderResult> {
  const product = products.find((item) => item.available);
  if (!product) throw new Error('Deja al menos un producto disponible en el catálogo.');
  const order = (quantity: number) => ({
    channel: 'manual',
    idempotencyKey,
    deliveryMode: 'retiro',
    items: [{ productId: product.id, quantity, notes: '' }],
    notes: 'Pedido enviado dos veces',
  });
  const idempotencyKey = crypto.randomUUID();
  const first = await api.request<Order>('/orders', 'POST', order(2));
  const second = await api.request<Order>('/orders', 'POST', order(2));
  let conflictRejected = false;
  try {
    await api.request('/orders', 'POST', order(5));
  } catch (cause) {
    if ((cause as { code?: string }).code !== 'IDEMPOTENCY_CONFLICT') throw cause;
    conflictRejected = true;
  }
  return { orderId: first.id, duplicated: first.id !== second.id, conflictRejected };
}

/** Simula el mensaje de un cliente nuevo. Devuelve el borrador que propuso el asistente. */
export async function simulateCustomer(api: Api): Promise<string | null> {
  const customer = `demo-${crypto.randomUUID().slice(0, 8)}`;
  const { event } = await api.request<{ event: { id: string } }>('/channels/simulate', 'POST', {
    channel: 'whatsapp',
    mode: 'simulated',
    externalEventId: `${customer}-1`,
    externalCustomerId: customer,
    occurredAt: new Date().toISOString(),
    text: 'Hola, quiero 2 completos italianos y 1 bebida para retiro',
  });
  const processed = await api.request<{ orderId: string | null }>(
    `/channels/events/${event.id}/process`,
    'POST',
    {},
  );
  return processed.orderId;
}
