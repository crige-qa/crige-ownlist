-- Settings entered on the admin page (they win over any Worker variable).
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Signup rate limit: a salted hash of the IP address per hour, never the address itself.
CREATE TABLE IF NOT EXISTS signup_limits (
  ip_hash TEXT NOT NULL,
  hour    INTEGER NOT NULL,
  hits    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, hour)
);

-- Which provider request a queued row belongs to (used as the Idempotency-Key).
ALTER TABLE outbox ADD COLUMN batch_key TEXT;
CREATE INDEX IF NOT EXISTS idx_outbox_campaign ON outbox (campaign_id, status, id);
