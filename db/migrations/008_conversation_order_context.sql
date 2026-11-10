ALTER TABLE conversations
  ADD COLUMN pending_order jsonb,
  ADD COLUMN pending_order_at timestamptz,
  ADD COLUMN pending_order_epoch bigint,
  ADD COLUMN pending_order_version integer NOT NULL DEFAULT 0;
