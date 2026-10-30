-- Epoch changes invalidate automatic work prepared before a human handover.
ALTER TABLE conversations
  ADD COLUMN automation_epoch integer NOT NULL DEFAULT 1 CHECK (automation_epoch > 0);

-- This identity attributes assistant-created drafts. Its hash is deliberately not
-- a supported scrypt encoding and it is inactive: it cannot authenticate.
INSERT INTO users(id, username, display_name, password_hash, role, active)
VALUES (
  '00000000-0000-4000-8000-000000000004',
  'copiloto-assistant',
  'Asistente · solo borradores',
  '!disabled-technical-account-without-password-or-valid-scrypt!',
  'atencion',
  false
);

CREATE TABLE channel_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'pedidosya', 'uber_eats', 'manual')),
  mode text NOT NULL CHECK (mode IN ('simulated', 'manual', 'live')),
  external_event_id text NOT NULL CHECK (char_length(external_event_id) BETWEEN 1 AND 200 AND char_length(trim(external_event_id)) > 0),
  external_customer_id text NOT NULL CHECK (char_length(external_customer_id) BETWEEN 1 AND 200 AND char_length(trim(external_customer_id)) > 0),
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL UNIQUE,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  ingested_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'received' CHECK (status IN (
    'received', 'processing', 'completed', 'human_required', 'failed', 'cancelled'
  )),
  processing_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  order_id uuid REFERENCES orders(id) ON DELETE RESTRICT,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, mode, external_event_id),
  UNIQUE (id, conversation_id, channel, mode),
  FOREIGN KEY (conversation_id, channel) REFERENCES conversations(id, channel) ON DELETE RESTRICT,
  FOREIGN KEY (message_id, conversation_id) REFERENCES messages(id, conversation_id) ON DELETE RESTRICT
);
CREATE INDEX channel_events_status_created_at ON channel_events(status, created_at);

CREATE TABLE outbound_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE,
  conversation_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'pedidosya', 'uber_eats', 'manual')),
  mode text NOT NULL CHECK (mode IN ('simulated', 'manual', 'live')),
  recipient text NOT NULL CHECK (char_length(recipient) BETWEEN 1 AND 200 AND char_length(trim(recipient)) > 0),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000 AND char_length(trim(body)) > 0),
  status text NOT NULL DEFAULT 'suggested' CHECK (status IN (
    'suggested', 'pending', 'sending', 'simulated', 'sent', 'failed', 'uncertain', 'cancelled'
  )),
  operation_key uuid NOT NULL UNIQUE,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  provider_message_id text,
  provider_status text CHECK (provider_status IS NULL OR provider_status IN ('sent', 'delivered', 'read', 'failed')),
  provider_status_at timestamptz,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 200),
  conversation_epoch integer NOT NULL CHECK (conversation_epoch > 0),
  settings_version integer NOT NULL CHECK (settings_version > 0),
  catalog_hash char(64) NOT NULL CHECK (catalog_hash ~ '^[0-9a-f]{64}$'),
  message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, conversation_id, channel, mode) REFERENCES channel_events(id, conversation_id, channel, mode) ON DELETE RESTRICT,
  FOREIGN KEY (conversation_id, channel) REFERENCES conversations(id, channel) ON DELETE RESTRICT,
  FOREIGN KEY (message_id, conversation_id) REFERENCES messages(id, conversation_id) ON DELETE RESTRICT
);
CREATE INDEX outbound_messages_status_created_at ON outbound_messages(status, created_at);

-- Provider callbacks can arrive before the send response stores its mapping.
-- Keep receipts independently instead of acknowledging and losing unknown IDs.
CREATE TABLE channel_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel = 'whatsapp'),
  provider_message_id text NOT NULL CHECK (char_length(provider_message_id) BETWEEN 1 AND 200 AND char_length(trim(provider_message_id)) > 0),
  status text NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, provider_message_id, status)
);
CREATE INDEX channel_receipts_provider_message_id ON channel_receipts(provider_message_id);

CREATE TABLE llm_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE REFERENCES channel_events(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 100 AND char_length(trim(provider)) > 0),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 200 AND char_length(trim(model)) > 0),
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'timeout', 'budget_exceeded', 'cancelled')),
  reserved_tokens integer NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  duration_ms integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  error_code text CHECK (error_code IS NULL OR char_length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX llm_runs_created_at_provider ON llm_runs(created_at, provider);

COMMENT ON COLUMN conversations.automation_epoch IS 'Generación de automatización; toma humana o cambio de modo invalida trabajo automático de generaciones anteriores.';
COMMENT ON TABLE channel_events IS 'Bandeja de entrada persistente; diferencia explícitamente simulación, entrada manual e integración real.';
COMMENT ON COLUMN channel_events.occurred_at IS 'Instante declarado por la fuente o simulador; created_at y messages.received_at son tiempos locales de registro.';
COMMENT ON COLUMN channel_events.ingested_by IS 'Persona que registra el evento; nullable para callbacks autenticados del proveedor.';
COMMENT ON TABLE outbound_messages IS 'Bandeja de salida independiente de pedidos: sugerencia manual, envío simulado y estados del proveedor no son equivalentes.';
COMMENT ON COLUMN outbound_messages.provider_status_at IS 'Registro local de recepción del estado informado por el proveedor; no es una fecha certificada de entrega externa.';
COMMENT ON COLUMN outbound_messages.message_id IS 'Mensaje saliente registrado localmente; su existencia no certifica entrega externa.';
COMMENT ON COLUMN outbound_messages.conversation_epoch IS 'Generación capturada al preparar la salida; debe revalidarse antes del envío.';
COMMENT ON COLUMN outbound_messages.settings_version IS 'Versión de configuración capturada; revalidar pausa y versión antes del envío.';
COMMENT ON COLUMN outbound_messages.catalog_hash IS 'Huella del catálogo ordenado por ID: id, nombre, precio, disponibilidad y versión; invalida salidas preparadas antes de cambios.';
COMMENT ON TABLE channel_receipts IS 'Callbacks persistidos aunque todavía no exista la relación con una salida; received_at es recepción local y no fecha certificada de entrega.';
COMMENT ON TABLE llm_runs IS 'Registro local de ejecución y consumo; reserva de tokens no equivale a costo facturado.';
