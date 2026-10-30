CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE
    CHECK (char_length(username) BETWEEN 3 AND 64)
    CHECK (username = lower(username) AND username ~ '^[a-z0-9_.-]+$'),
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 120),
  password_hash text NOT NULL CHECK (char_length(password_hash) BETWEEN 32 AND 512),
  role text NOT NULL CHECK (role IN ('admin', 'atencion', 'cocina')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_sessions (
  token_hash char(64) PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_user_id ON auth_sessions(user_id);
CREATE INDEX auth_sessions_expires_at ON auth_sessions(expires_at);

ALTER TABLE orders
  ADD COLUMN created_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN confirmed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN preparing_at timestamptz,
  ADD COLUMN ready_at timestamptz,
  ADD COLUMN delivered_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN estimated_minutes integer CHECK (estimated_minutes BETWEEN 0 AND 1440),
  ADD COLUMN request_hash char(64) CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT orders_notes_length CHECK (char_length(notes) <= 1000),
  ADD CONSTRAINT orders_external_identity_length CHECK (external_order_id IS NULL OR char_length(external_order_id) <= 200),
  ADD CONSTRAINT orders_delivery_address_length CHECK (delivery_address IS NULL OR char_length(delivery_address) <= 500);

ALTER TABLE products
  ADD CONSTRAINT products_name_length CHECK (char_length(name) <= 200),
  ADD CONSTRAINT products_sku_length CHECK (char_length(sku) <= 64);
ALTER TABLE order_items
  ADD CONSTRAINT order_items_notes_length CHECK (char_length(notes) <= 500),
  ADD CONSTRAINT order_items_product_name_length CHECK (char_length(product_name) <= 200);

CREATE TABLE order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  from_status text CHECK (from_status IS NULL OR from_status IN (
    'borrador', 'pendiente_revision', 'confirmado', 'preparando', 'listo',
    'entregado', 'rechazado', 'cancelado'
  )),
  to_status text NOT NULL CHECK (to_status IN (
    'borrador', 'pendiente_revision', 'confirmado', 'preparando', 'listo',
    'entregado', 'rechazado', 'cancelado'
  )),
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_status_history_order_created_at ON order_status_history(order_id, created_at);

CREATE TABLE api_operations (
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  operation text NOT NULL CHECK (char_length(trim(operation)) BETWEEN 1 AND 200),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'pedidosya', 'uber_eats', 'manual')),
  external_customer_id text NOT NULL CHECK (char_length(trim(external_customer_id)) BETWEEN 1 AND 200),
  mode text NOT NULL DEFAULT 'automatic' CHECK (mode IN ('automatic', 'human')),
  assigned_to uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, external_customer_id),
  UNIQUE (id, channel)
);
CREATE INDEX conversations_mode_updated_at ON conversations(mode, updated_at);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'pedidosya', 'uber_eats', 'manual')),
  external_message_id text NOT NULL CHECK (char_length(trim(external_message_id)) BETWEEN 1 AND 200),
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  received_at timestamptz NOT NULL DEFAULT now(),
  first_useful_response_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, external_message_id),
  FOREIGN KEY (conversation_id, channel) REFERENCES conversations(id, channel) ON DELETE RESTRICT
);
CREATE INDEX messages_conversation_received_at ON messages(conversation_id, received_at);

CREATE TABLE app_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  assistant_paused boolean NOT NULL DEFAULT false,
  estimated_minutes integer CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 0 AND 1440),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_settings(id) VALUES (1);

COMMENT ON COLUMN orders.created_by IS 'Nullable exclusivamente para compatibilidad con registros previos a esta migración.';
COMMENT ON TABLE auth_sessions IS 'Solo se guarda SHA-256 del token; el token original se entrega una vez al iniciar sesión.';
