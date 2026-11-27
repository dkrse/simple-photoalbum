-- small key/value store for one-time maintenance flags (e.g. storage layout migration done),
-- so startup never has to scan the photo disk to find out
CREATE TABLE app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
