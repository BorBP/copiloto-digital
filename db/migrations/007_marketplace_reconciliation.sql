CREATE TABLE marketplace_reconciliations (
  command_id uuid NOT NULL REFERENCES marketplace_commands(id) ON DELETE CASCADE,
  attempt integer NOT NULL CHECK (attempt >= 0),
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_hash char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (command_id, attempt)
);
COMMENT ON TABLE marketplace_reconciliations IS 'Immutable reconciliation receipt per commercial send attempt. Exact same-actor retries replay the saved response without changing current provider state; another attempt requires fresh verification.';
