import type { Channel, OrderStatus, Product, Role } from '@copiloto/contracts';

export type { Channel, OrderStatus, Product, Role };
export interface User { id: string; username: string; displayName: string; role: Role }
export interface Session { token: string; expiresAt: string; user: User }
export interface Order {
  id: string; channel: Channel; externalOrderId: string | null; status: OrderStatus;
  deliveryMode: 'retiro' | 'delivery'; deliveryAddress: string | null; notes: string;
  totalClp: number; version: number; createdAt: string; confirmedAt: string | null;
  estimatedMinutes: number | null;
  items: { productId: string; productName: string; unitPriceClp: number; quantity: number; notes: string }[];
}
export interface Conversation {
  id: string; channel: Channel; externalCustomerId: string; mode: 'automatic' | 'human';
  assignedTo: string | null; updatedAt: string;
}
export interface Message { id: string; body: string; direction: 'inbound' | 'outbound'; receivedAt: string }
export interface OutboundResponse {
  id: string; eventId: string; conversationId: string; channel: Channel;
  mode: 'simulated' | 'manual' | 'live'; body: string;
  status: 'suggested' | 'pending' | 'sending' | 'simulated' | 'sent' | 'failed' | 'uncertain' | 'cancelled';
  attempts: number; lastError: string | null;
  providerStatus: 'sent' | 'delivered' | 'read' | 'failed' | null; createdAt: string;
}
export interface Settings { assistantPaused: boolean; estimatedMinutes: number | null; version: number }
export interface Snapshot { products: Product[]; orders: Order[]; conversations: Conversation[]; settings: Settings | null }
