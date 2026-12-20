ALTER TABLE products ADD COLUMN allergens text[] NOT NULL DEFAULT '{}';
ALTER TABLE products ADD CONSTRAINT product_allergens_limit CHECK (cardinality(allergens)<=20);
ALTER TABLE orders ADD COLUMN allergy_declaration jsonb;
ALTER TABLE orders ADD CONSTRAINT order_allergy_object CHECK (allergy_declaration IS NULL OR jsonb_typeof(allergy_declaration)='object');
