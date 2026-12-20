ALTER TABLE orders
  ADD COLUMN payment_confirmed_at timestamptz,
  ADD COLUMN payment_confirmed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD CONSTRAINT orders_payment_confirmation_consistent CHECK (
    (payment_confirmed_at IS NULL) = (payment_confirmed_by IS NULL)
  );
