CREATE TABLE IF NOT EXISTS publishers (
  owner INTEGER PRIMARY KEY,
  digest TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS readers (
  id TEXT PRIMARY KEY,
  owner INTEGER NOT NULL REFERENCES publishers(owner),
  event TEXT NOT NULL,
  name TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL,
  lastUsedAt TEXT
);
CREATE INDEX IF NOT EXISTS reader_scope ON readers(owner,event);
CREATE TABLE IF NOT EXISTS snapshots (
  owner INTEGER NOT NULL REFERENCES publishers(owner),
  event TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updatedAt TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(owner,event)
);
