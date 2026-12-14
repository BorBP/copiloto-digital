ALTER TABLE conversations
  ADD COLUMN pending_order jsonb CHECK (pending_order IS NULL OR jsonb_typeof(pending_order) = 'object'),
  ADD COLUMN pending_order_at timestamptz,
  ADD COLUMN pending_order_epoch integer NOT NULL DEFAULT 1 CHECK (pending_order_epoch > 0),
  ADD COLUMN pending_order_version integer NOT NULL DEFAULT 0 CHECK (pending_order_version >= 0),
  ADD CONSTRAINT conversations_pending_order_pair CHECK ((pending_order IS NULL) = (pending_order_at IS NULL));
