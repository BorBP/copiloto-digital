CREATE TABLE pilot_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  request_hash char(64) NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  context text NOT NULL CHECK (context IN ('synthetic','restaurant')),
  period_from timestamptz NOT NULL,
  period_to timestamptz NOT NULL,
  observation jsonb NOT NULL,
  metrics_snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_from < period_to),
  UNIQUE(actor_id,idempotency_key)
);
COMMENT ON TABLE pilot_runs IS 'Immutable operator-reported pilot sample plus contemporaneous API metric snapshot. Restaurant context is declared by staff, not independently certified. Never infer real business outcomes from synthetic records.';
CREATE INDEX pilot_runs_period ON pilot_runs(context,period_from,period_to);
CREATE INDEX channel_events_conversation_mode ON channel_events(conversation_id,mode);
CREATE INDEX channel_events_order_mode ON channel_events(order_id,mode) WHERE order_id IS NOT NULL;
CREATE INDEX channel_events_mode_received ON channel_events(mode,created_at);
CREATE INDEX marketplace_orders_environment_received ON marketplace_orders(environment,created_at);
