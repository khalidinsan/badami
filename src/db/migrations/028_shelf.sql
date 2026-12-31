-- Things saved with Quick add that have no day, project, or priority yet.
-- `files` is a JSON list of {id, name, size, type}. The files themselves stay on
-- the computer where they were added and never sync.
CREATE TABLE IF NOT EXISTS shelf_items (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  content     TEXT,
  url         TEXT,
  files       TEXT NOT NULL DEFAULT '[]',
  source      TEXT NOT NULL DEFAULT 'typed',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shelf_items_created_at ON shelf_items(created_at);
