ALTER TABLE users ADD COLUMN map_mode TEXT NOT NULL DEFAULT 'online' CHECK (map_mode IN ('online', 'offline'));
