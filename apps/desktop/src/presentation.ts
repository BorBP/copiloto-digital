import type { Channel, Order, OrderStatus, Role } from './types';

export const channels: Record<Channel, string> = {
  manual: 'Manual',
  whatsapp: 'WhatsApp',
  pedidosya: 'PedidosYa',
  uber_eats: 'Uber Eats',
};
export const statuses: Record<OrderStatus, string> = {
  borrador: 'Borrador',
  pendiente_revision: 'Por revisar',
  confirmado: 'Confirmado',
  preparando: 'En preparación',
  listo: 'Listo',
  en_reparto: 'En reparto',
  entregado: 'Entregado',
  rechazado: 'Rechazado',
  cancelado: 'Cancelado',
};
export const kitchenStatuses = [
  'confirmado',
  'preparando',
  'listo',
  'en_reparto',
  'entregado',
] as const;
export const money = (amount: number) =>
  new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' }).format(amount);
export const shortId = (id: string) => id.slice(0, 8).toUpperCase();
export const editable = (order: Order) => ['borrador', 'pendiente_revision'].includes(order.status);
export function canCloseOrder(
  order: Pick<Order, 'status'>,
  role: Role,
  target: 'rechazado' | 'cancelado',
): boolean {
  if (role === 'cocina') return false;
  return target === 'rechazado'
    ? ['borrador', 'pendiente_revision'].includes(order.status)
    : [
        'borrador',
        'pendiente_revision',
        'confirmado',
        'preparando',
        'listo',
        'en_reparto',
      ].includes(order.status);
}
export function providerMoney(
  amount: number | null,
  scale: number | null,
  currency: string | null,
): string {
  if (
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    scale <= 0 ||
    typeof currency !== 'string' ||
    !/^[A-Z]{3}$/.test(currency)
  )
    return 'Importe pendiente de consulta';
  return new Intl.NumberFormat('es-CL', { style: 'currency', currency }).format(amount / scale);
}
export function nextStatus(
  order: Pick<Order, 'status'> & Partial<Pick<Order, 'deliveryMode'>>,
  role: Role,
): OrderStatus | null {
  if (order.status === 'confirmado') return 'preparando';
  if (order.status === 'preparando') return 'listo';
  if (order.status === 'listo' && role !== 'cocina')
    return order.deliveryMode === 'delivery' ? 'en_reparto' : 'entregado';
  if (order.status === 'en_reparto' && role !== 'cocina') return 'entregado';
  return null;
}
export function age(date: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(date).getTime()) / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
