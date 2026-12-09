CREATE TABLE IF NOT EXISTS order_inbox (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text', 'image')),
  content TEXT NOT NULL,
  mime_type TEXT,
  preview TEXT NOT NULL,
  created_at TEXT NOT NULL,
  imported_at TEXT,
  claim_id TEXT,
  claimed_until TEXT,
  CHECK (
    (type = 'text' AND mime_type IS NULL)
    OR (type = 'image' AND mime_type IS NOT NULL AND mime_type IN ('image/png', 'image/jpeg'))
  )
);

CREATE INDEX IF NOT EXISTS order_inbox_pending_created
  ON order_inbox (created_at, id)
  WHERE imported_at IS NULL;
