-- Official marketplace inbox and commercial states are separate from the
-- restaurant workflow and the assistant. No existing migration is rewritten.
CREATE TABLE marketplace_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('uber_eats','pedidosya')),
  environment text NOT NULL CHECK (environment IN ('sandbox','production')),
  store_id text NOT NULL CHECK (char_length(store_id) BETWEEN 1 AND 200),
  external_event_id text NOT NULL CHECK (char_length(external_event_id) BETWEEN 1 AND 200),
  external_order_id text NOT NULL CHECK (char_length(external_order_id) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('order','cancelled','status')),
  request_hash char(64) NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received','processing','completed','human_required','failed')),
  reason text NOT NULL DEFAULT '',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  processing_token uuid, lease_until timestamptz,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel,environment,store_id,external_event_id)
);
CREATE INDEX marketplace_events_queue ON marketplace_events(status,created_at);

CREATE TABLE marketplace_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('uber_eats','pedidosya')),
  environment text NOT NULL CHECK (environment IN ('sandbox','production')),
  store_id text NOT NULL CHECK (char_length(store_id) BETWEEN 1 AND 200),
  external_order_id text NOT NULL CHECK (char_length(external_order_id) BETWEEN 1 AND 200),
  order_id uuid UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  snapshot jsonb,
  snapshot_hash char(64),
  external_status text NOT NULL DEFAULT 'unknown',
  acceptance_status text NOT NULL DEFAULT 'pending' CHECK (acceptance_status IN ('pending','accepted','rejected','cancelled','unknown','uncertain')),
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received','review','imported','changed','cancelled','failed')),
  review_reason text NOT NULL DEFAULT '',
  last_occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel,environment,store_id,external_order_id),
  CHECK ((snapshot IS NULL) = (snapshot_hash IS NULL))
);

CREATE TABLE marketplace_product_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('uber_eats','pedidosya')),
  environment text NOT NULL CHECK (environment IN ('sandbox','production')),
  store_id text NOT NULL CHECK (char_length(store_id) BETWEEN 1 AND 200),
  external_product_id text NOT NULL CHECK (char_length(external_product_id) BETWEEN 1 AND 200),
  kind text NOT NULL CHECK (kind IN ('product','modifier')),
  product_id uuid REFERENCES products(id) ON DELETE RESTRICT,
  as_note boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  updated_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((product_id IS NOT NULL) <> as_note),
  CHECK (kind = 'modifier' OR NOT as_note),
  UNIQUE(channel,environment,store_id,external_product_id,kind)
);

CREATE TABLE marketplace_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marketplace_order_id uuid NOT NULL REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  action text NOT NULL CHECK (action IN ('accept','reject','ready')),
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','uncertain','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
  last_error text, provider_reference text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id,idempotency_key)
);
CREATE INDEX marketplace_commands_queue ON marketplace_commands(status,created_at);

CREATE TABLE marketplace_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  marketplace_order_id uuid NOT NULL REFERENCES marketplace_orders(id) ON DELETE RESTRICT,
  event_id uuid REFERENCES marketplace_events(id) ON DELETE RESTRICT,
  actor_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  action text NOT NULL, detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE marketplace_orders IS 'Original provider financial snapshot and commercial state; independent of internal catalogue valuation and kitchen confirmation.';
COMMENT ON TABLE marketplace_events IS 'Durable authenticated provider inbox, deduplicated per channel, environment and store. Payloads may contain customer data; do not log or expose wholesale.';
