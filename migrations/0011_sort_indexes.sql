-- sort orders of the admin view (all users) and the remaining sort options
CREATE INDEX photos_uploaded_idx ON photos (uploaded_at DESC, id DESC);
CREATE INDEX photos_taken_idx ON photos ((COALESCE(taken_at, uploaded_at)) DESC, id DESC);
CREATE INDEX photos_title_idx ON photos (lower(title), id);
CREATE INDEX photos_size_idx ON photos (size_bytes DESC, id DESC);
