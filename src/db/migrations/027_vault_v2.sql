-- Only adds columns and a table: nothing in the vault changes by itself.
-- 1 is the format of Badami 1.20, with plain names. 2 needs a master password:
-- names, addresses, notes, tags and plain fields are encrypted, and every value
-- is bound to its place. The user upgrades to it with a button.
ALTER TABLE vault_config ADD COLUMN format INTEGER NOT NULL DEFAULT 1;
ALTER TABLE vault_config ADD COLUMN lock_on_sleep INTEGER NOT NULL DEFAULT 1;

-- Format 2 has JSON of the columns name, username, url, urls, service_name, tags
-- and notes in here, and those are empty.
ALTER TABLE credentials ADD COLUMN encrypted_meta TEXT;
ALTER TABLE credentials ADD COLUMN iv TEXT;
-- JSON list of {url, match}
ALTER TABLE credentials ADD COLUMN urls TEXT;
ALTER TABLE credentials ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
-- Set while the item is in the trash
ALTER TABLE credentials ADD COLUMN deleted_at TEXT;
ALTER TABLE credentials ADD COLUMN last_used_at TEXT;

-- Values that were replaced. field_key is the key of the field, "totp", or
-- "env:" and the name of a variable. seq counts up for each of them, because
-- clocks can be wrong.
CREATE TABLE IF NOT EXISTS credential_history (
  id               TEXT PRIMARY KEY,
  credential_id    TEXT NOT NULL,
  field_key        TEXT NOT NULL,
  encrypted_value  TEXT NOT NULL,
  iv               TEXT NOT NULL,
  changed_at       TEXT NOT NULL,
  seq              INTEGER NOT NULL,
  FOREIGN KEY (credential_id) REFERENCES credentials(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_credential_history_credential_id ON credential_history(credential_id);
