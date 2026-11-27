-- album pages and album covers: filter by album, newest first
DROP INDEX IF EXISTS photos_album_idx;
CREATE INDEX photos_album_uploaded_idx ON photos (album_id, uploaded_at DESC);
-- "date taken" sort
CREATE INDEX photos_owner_taken_idx ON photos (owner_id, (COALESCE(taken_at, uploaded_at)) DESC);
-- favorites view
CREATE INDEX photos_owner_fav_idx ON photos (owner_id) WHERE favorite;
-- session lookup by user (password reset / user delete)
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
