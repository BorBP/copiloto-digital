ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (
  'borrador','pendiente_revision','confirmado','preparando','listo','en_reparto','entregado','rechazado','cancelado'
));
ALTER TABLE order_status_history DROP CONSTRAINT order_status_history_from_status_check;
ALTER TABLE order_status_history ADD CONSTRAINT order_status_history_from_status_check CHECK (
  from_status IS NULL OR from_status IN ('borrador','pendiente_revision','confirmado','preparando','listo','en_reparto','entregado','rechazado','cancelado')
);
ALTER TABLE order_status_history DROP CONSTRAINT order_status_history_to_status_check;
ALTER TABLE order_status_history ADD CONSTRAINT order_status_history_to_status_check CHECK (
  to_status IN ('borrador','pendiente_revision','confirmado','preparando','listo','en_reparto','entregado','rechazado','cancelado')
);
ALTER TABLE orders
  ADD COLUMN dispatched_at timestamptz,
  ADD COLUMN customer_notification_status text CHECK (
    customer_notification_status IS NULL OR customer_notification_status IN (
      'borrador','pendiente_revision','confirmado','preparando','listo','en_reparto','entregado','rechazado','cancelado'
    )
  ),
  ADD COLUMN customer_notification_position integer CHECK (customer_notification_position > 0),
  ADD CONSTRAINT orders_dispatch_delivery_only CHECK (status <> 'en_reparto' OR delivery_mode='delivery');
-- Existing states are not replayed as newly performed transitions on upgrade.
UPDATE orders SET customer_notification_status=status;
CREATE INDEX orders_confirmed_queue
  ON orders (confirmed_at NULLS LAST, id)
  WHERE status = 'confirmado';
CREATE INDEX channel_events_conversation_created_at
  ON channel_events (conversation_id, created_at DESC, id DESC);
COMMENT ON COLUMN orders.customer_notification_status IS 'Last locally simulated progress notification; committed atomically with its message, never a provider delivery receipt.';
