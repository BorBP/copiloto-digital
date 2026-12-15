import type { Channel, OrderStatus, Product, Role } from '@copiloto/contracts';

export type { Channel, OrderStatus, Product, Role };
export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
}
export interface Session {
  token: string;
  expiresAt: string;
  user: User;
}
export interface Order {
  id: string;
  channel: Channel;
  externalOrderId: string | null;
  status: OrderStatus;
  conversationId?: string | null;
  deliveryMode: 'retiro' | 'delivery';
  deliveryAddress: string | null;
  notes: string;
  totalClp: number;
  version: number;
  createdAt: string;
  confirmedAt: string | null;
  estimatedMinutes: number | null;
  kitchenPosition?: number | null;
  dispatchedAt?: string | null;
  marketplace?: {
    id: string;
    storeId: string;
    externalOrderId: string;
    externalStatus: string;
    acceptanceStatus: string;
    currency: string;
    moneyScale: number;
    totalAmount: number;
    financialMismatch: boolean;
    reviewRequired: boolean;
  };
  items: {
    productId: string;
    productName: string;
    unitPriceClp: number;
    quantity: number;
    notes: string;
  }[];
}
export interface Conversation {
  id: string;
  channel: Channel;
  externalCustomerId: string;
  mode: 'automatic' | 'human';
  assignedTo: string | null;
  updatedAt: string;
  simulation?: boolean;
}
export interface Message {
  id: string;
  body: string;
  direction: 'inbound' | 'outbound';
  receivedAt: string;
  firstUsefulResponseAt?: string | null;
  usefulResponse?: { messageId: string; markedBy: string; markedAt: string } | null;
}
export interface Metrics {
  ordersTotal: number;
  ordersByStatus: { status: string; count: number }[];
  messagesTotal: number;
  conversationsAwaitingHuman: number;
  usefulResponse: {
    samples: number;
    medianSeconds: number | null;
    percentUnder60: number | null;
    inboundQueries: number;
    unmeasuredQueries: number;
    measurementCoveragePercent: number | null;
    timingSource: string;
  };
  period: { from: string | null; to: string | null; endExclusive: boolean };
  currentQueueScope: string;
  evaluationNote: string;
  scope?: 'operational' | 'simulated' | 'all';
  marketplaces?: {
    recordsTotal: number;
    ordersAutoEntered: number;
    reviewRecords: number;
    cancelledRecords: number;
    productionRecords: number;
    sandboxRecords: number;
    note: string;
  };
  assistant?: {
    receivedEvents: number;
    preparedResponses: number;
    humanRequiredEvents: number;
    failedEvents: number;
    simulatedResponses: number;
    providerAcceptedResponses: number;
    providerDeliveredResponses: number;
    providerReadResponses: number;
    note: string;
  };
}
export interface OutboundResponse {
  id: string;
  eventId: string;
  conversationId: string;
  channel: Channel;
  mode: 'simulated' | 'manual' | 'live';
  body: string;
  status:
    | 'suggested'
    | 'pending'
    | 'sending'
    | 'simulated'
    | 'sent'
    | 'failed'
    | 'uncertain'
    | 'cancelled';
  attempts: number;
  lastError: string | null;
  providerStatus: 'sent' | 'delivered' | 'read' | 'failed' | null;
  createdAt: string;
}
export interface Settings {
  assistantPaused: boolean;
  estimatedMinutes: number | null;
  version: number;
}
export interface ChannelEvent {
  id: string;
  channel: Channel;
  mode: string;
  conversationId: string;
  status: string;
  reason: string;
  attempts: number;
  createdAt: string;
}
export interface OrderHistory {
  id: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorId: string;
  reason: string;
  createdAt: string;
}
export interface MarketplaceOrder {
  id: string;
  channel: 'uber_eats' | 'pedidosya';
  environment: string;
  storeId: string;
  externalOrderId: string;
  orderId: string | null;
  externalStatus: string;
  acceptanceStatus: string;
  status: string;
  reviewReason: string | null;
  currency: string | null;
  moneyScale: number | null;
  totalAmount: number | null;
  updatedAt: string;
  canNotifyReady?: boolean;
}
export interface MarketplaceCommand {
  id: string;
  action: string;
  status: string;
  attempts: number;
  lastError?: string | null;
  createdAt?: string;
}
export interface MarketplaceEvent {
  id: string;
  channel: 'uber_eats' | 'pedidosya';
  environment: string;
  storeId: string;
  externalOrderId: string;
  kind: string;
  status: string;
  reason: string;
  attempts: number;
  createdAt: string;
}
export interface Snapshot {
  products: Product[];
  orders: Order[];
  conversations: Conversation[];
  settings: Settings | null;
  channelEvents: ChannelEvent[];
}
