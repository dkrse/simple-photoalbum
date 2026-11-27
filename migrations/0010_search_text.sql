-- Precomputed search text + trigram index: search no longer rebuilds the text (incl. EXIF values)
-- for every row on every query, and ILIKE '%term%' can use an index.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE photos ADD COLUMN search_text TEXT NOT NULL DEFAULT '';

CREATE FUNCTION photos_search_text() RETURNS trigger AS $$
BEGIN
    NEW.search_text := lower(concat_ws(' ',
        NEW.title, NEW.description, NEW.original_name, NEW.camera_make, NEW.camera_model,
        array_to_string(NEW.tags, ' '), to_char(NEW.taken_at, 'YYYY-MM-DD'), NEW.mime,
        (SELECT string_agg(value, ' ') FROM jsonb_each_text(COALESCE(NEW.exif, '{}'::jsonb)))));
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER photos_search_text_trg
    BEFORE INSERT OR UPDATE OF title, description, original_name, camera_make, camera_model, tags, taken_at, mime, exif
    ON photos FOR EACH ROW EXECUTE FUNCTION photos_search_text();

UPDATE photos SET title = title;   -- fill search_text for existing rows (fires the trigger)

CREATE INDEX photos_search_trgm_idx ON photos USING GIN (search_text gin_trgm_ops);
