-- Optional relation preserves existing manual orders and legacy desktop clients.
ALTER TABLE orders
  ADD COLUMN conversation_id uuid,
  ADD CONSTRAINT orders_conversation_channel_fk
    FOREIGN KEY (conversation_id, channel) REFERENCES conversations(id, channel) ON DELETE RESTRICT;
CREATE INDEX orders_conversation_id ON orders(conversation_id) WHERE conversation_id IS NOT NULL;

ALTER TABLE messages
  ADD COLUMN useful_response_message_id uuid,
  ADD COLUMN useful_response_marked_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN useful_response_marked_at timestamptz,
  ADD CONSTRAINT messages_id_conversation_unique UNIQUE (id, conversation_id),
  ADD CONSTRAINT messages_useful_response_same_conversation_fk
    FOREIGN KEY (useful_response_message_id, conversation_id)
    REFERENCES messages(id, conversation_id) ON DELETE RESTRICT,
  ADD CONSTRAINT messages_useful_response_chronology
    CHECK (first_useful_response_at IS NULL OR first_useful_response_at >= received_at),
  ADD CONSTRAINT messages_useful_response_evidence_complete CHECK (
    (first_useful_response_at IS NULL AND useful_response_message_id IS NULL
      AND useful_response_marked_by IS NULL AND useful_response_marked_at IS NULL)
    OR
    (first_useful_response_at IS NOT NULL AND useful_response_message_id IS NOT NULL
      AND useful_response_marked_by IS NOT NULL AND useful_response_marked_at IS NOT NULL)
  );

COMMENT ON COLUMN orders.conversation_id IS 'Conversación de origen opcional, con canal coincidente; no acredita integración con un proveedor.';
COMMENT ON COLUMN messages.first_useful_response_at IS 'Fecha de registro del mensaje saliente evaluado como útil; no certifica entrega externa.';
COMMENT ON COLUMN messages.useful_response_marked_by IS 'Persona que evaluó la utilidad de la respuesta para esta consulta.';
