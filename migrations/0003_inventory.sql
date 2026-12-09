CREATE TABLE IF NOT EXISTS inventory_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  mutation TEXT NOT NULL
);
INSERT OR IGNORE INTO inventory_meta (id, revision, mutation) VALUES (1, 0, '');

CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY NOT NULL,
  spec TEXT NOT NULL,
  finished_key TEXT,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 0 AND 9007199254740991),
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inventory_finished_in_stock
  ON inventory_items (finished_key) WHERE finished_key IS NOT NULL AND quantity > 0;

CREATE TABLE IF NOT EXISTS inventory_operations (
  scope TEXT NOT NULL CHECK (scope IN ('manual', 'worksheet')),
  id TEXT NOT NULL,
  username TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (scope, id)
);
