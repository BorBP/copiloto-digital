ALTER TABLE products
  ADD COLUMN category text NOT NULL DEFAULT 'otros' CHECK (category IN ('rolls','handrolls','nigiri_sashimi','combos','entradas','bebidas','salsas','postres','otros')),
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (char_length(description)<=2000),
  ADD COLUMN pieces integer CHECK (pieces BETWEEN 1 AND 2000),
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN is_promotion boolean NOT NULL DEFAULT false,
  ADD COLUMN promotion_starts_at timestamptz,
  ADD COLUMN promotion_ends_at timestamptz,
  ADD CONSTRAINT promotion_window CHECK (promotion_starts_at IS NULL OR promotion_ends_at IS NULL OR promotion_starts_at<promotion_ends_at),
  ADD CONSTRAINT promotion_dates_only CHECK (is_promotion OR (promotion_starts_at IS NULL AND promotion_ends_at IS NULL));
ALTER TABLE order_items
  ADD COLUMN product_description text NOT NULL DEFAULT '',
  ADD COLUMN product_pieces integer;
CREATE INDEX products_active_category ON products(category,name) WHERE active;
COMMENT ON COLUMN products.price_clp IS 'Precio final de venta del producto o promoción, en CLP. No se calcula un descuento adicional.';
COMMENT ON COLUMN products.description IS 'Composición declarada por el local; no sustituye revisión de alergias ni inventario de ingredientes.';
