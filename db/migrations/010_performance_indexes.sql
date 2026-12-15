-- Índices de rutas calientes y claves foráneas para métricas, listados paginados,
-- reconciliación de recibos y depuración de operaciones idempotentes.
CREATE INDEX messages_received_at_direction
  ON messages (received_at, direction);

CREATE INDEX orders_created_at_desc_id
  ON orders (created_at DESC, id);

CREATE INDEX conversations_updated_at_desc_id
  ON conversations (updated_at DESC, id);

CREATE INDEX outbound_messages_conversation_created_at_desc_id
  ON outbound_messages (conversation_id, created_at DESC, id);

CREATE INDEX outbound_messages_provider_message_id
  ON outbound_messages (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX marketplace_commands_order_created_at_desc
  ON marketplace_commands (marketplace_order_id, created_at DESC);

CREATE INDEX marketplace_audit_order_created_at
  ON marketplace_audit (marketplace_order_id, created_at);

CREATE INDEX order_items_product_id
  ON order_items (product_id);

CREATE INDEX api_operations_created_at
  ON api_operations (created_at);
