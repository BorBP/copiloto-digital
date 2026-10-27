CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku text NOT NULL UNIQUE CHECK (length(trim(sku)) > 0),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  price_clp integer NOT NULL CHECK (price_clp >= 0),
  available boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'pedidosya', 'uber_eats', 'manual')),
  external_order_id text CHECK (external_order_id IS NULL OR length(trim(external_order_id)) > 0),
  idempotency_key uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'borrador' CHECK (status IN (
    'borrador', 'pendiente_revision', 'confirmado', 'preparando', 'listo',
    'entregado', 'rechazado', 'cancelado'
  )),
  delivery_mode text NOT NULL CHECK (delivery_mode IN ('retiro', 'delivery')),
  delivery_address text,
  notes text NOT NULL DEFAULT '',
  total_clp bigint NOT NULL DEFAULT 0 CHECK (total_clp >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (delivery_mode <> 'delivery' OR length(trim(delivery_address)) > 0 AND delivery_address IS NOT NULL)
);

CREATE UNIQUE INDEX orders_external_identity ON orders (channel, external_order_id)
  WHERE external_order_id IS NOT NULL;
CREATE INDEX orders_status_created_at ON orders (status, created_at);

CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name text NOT NULL CHECK (length(trim(product_name)) > 0),
  unit_price_clp integer NOT NULL CHECK (unit_price_clp >= 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  notes text NOT NULL DEFAULT ''
);
CREATE INDEX order_items_order_id ON order_items(order_id);

COMMENT ON TABLE orders IS 'Base inicial: la API de confirmación humana y sus permisos se implementan en M1.';
COMMENT ON COLUMN products.available IS 'Disponibilidad indicada por el local; no es stock físico por ingrediente.';
