import type { Channel, Order, OrderStatus, Role } from './types';

export const channels: Record<Channel, string> = { manual: 'Manual', whatsapp: 'WhatsApp', pedidosya: 'PedidosYa', uber_eats: 'Uber Eats' };
export const statuses: Record<OrderStatus, string> = {
  borrador: 'Borrador', pendiente_revision: 'Por revisar', confirmado: 'Confirmado', preparando: 'En preparación',
  listo: 'Listo', entregado: 'Entregado', rechazado: 'Rechazado', cancelado: 'Cancelado',
};
export const kitchenStatuses = ['confirmado', 'preparando', 'listo', 'entregado'] as const;
export const money = (amount: number) => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' }).format(amount);
export const shortId = (id: string) => id.slice(0, 8).toUpperCase();
export const editable = (order: Order) => ['borrador', 'pendiente_revision'].includes(order.status);
export function nextStatus(order: Pick<Order, 'status'>, role: Role): OrderStatus | null {
  if (order.status === 'confirmado') return 'preparando';
  if (order.status === 'preparando') return 'listo';
  if (order.status === 'listo' && role !== 'cocina') return 'entregado';
  return null;
}
export function age(date: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(date).getTime()) / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
