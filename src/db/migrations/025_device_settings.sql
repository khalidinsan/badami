-- Settings that must not leave this device, such as API keys. Tables that start
-- with "device_" or "local_dev_" stay in the local database and never sync.
CREATE TABLE IF NOT EXISTS device_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
