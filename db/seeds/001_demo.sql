-- Datos completamente ficticios. No contiene clientes ni credenciales.
INSERT INTO products (id, sku, name, price_clp, available) VALUES
  ('10000000-0000-4000-8000-000000000001', 'DEMO-HR-POLLO', 'Handroll de pollo (demo)', 3500, true),
  ('10000000-0000-4000-8000-000000000002', 'DEMO-HR-VEG', 'Handroll vegetariano (demo)', 3300, true),
  ('10000000-0000-4000-8000-000000000003', 'DEMO-HR-CAM', 'Handroll de camarón (demo)', 4200, false),
  ('10000000-0000-4000-8000-000000000004', 'DEMO-PAPAS', 'Papas fritas (demo)', 2500, true),
  ('10000000-0000-4000-8000-000000000005', 'DEMO-BEBIDA', 'Bebida 350 ml (demo)', 1200, true),
  ('10000000-0000-4000-8000-000000000006', 'DEMO-AGUA', 'Agua mineral (demo)', 1000, true),
  ('10000000-0000-4000-8000-000000000007', 'DEMO-COMPLETO', 'Completo italiano (demo)', 2800, true),
  ('10000000-0000-4000-8000-000000000008', 'DEMO-SANDWICH', 'Sándwich de pollo (demo)', 3900, true),
  ('10000000-0000-4000-8000-000000000009', 'DEMO-EMPANADA', 'Empanada de queso (demo)', 1800, false),
  ('10000000-0000-4000-8000-000000000010', 'DEMO-SALSA', 'Salsa adicional (demo)', 500, true)
ON CONFLICT (sku) DO NOTHING;
