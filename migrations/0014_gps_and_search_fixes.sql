-- 1) gps_coord: keep a leading minus sign, treat exactly 0 (camera without a GPS fix) as "no position",
--    and no per-row exception handler (subtransaction) any more: the input is validated by the regex.
CREATE OR REPLACE FUNCTION gps_coord(v text, ref text, lim double precision) RETURNS double precision
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    n text[];
    d double precision;
    neg boolean;
BEGIN
    IF v IS NULL OR v !~ '[0-9]' THEN RETURN NULL; END IF;
    SELECT array_agg(m[1]) INTO n FROM regexp_matches(v, '(-?[0-9]{1,12}(?:\.[0-9]{1,12})?)', 'g') AS m;
    IF n IS NULL THEN RETURN NULL; END IF;
    neg := n[1] LIKE '-%'
        OR upper(COALESCE(ref, '')) LIKE 'S%' OR upper(COALESCE(ref, '')) LIKE 'W%'
        OR v ~* '[SW]\s*$';
    d := abs(n[1]::double precision)
       + abs(COALESCE(n[2]::double precision, 0)) / 60
       + abs(COALESCE(n[3]::double precision, 0)) / 3600;
    IF d = 0 OR d > lim THEN RETURN NULL; END IF;
    RETURN CASE WHEN neg THEN -d ELSE d END;
END $$;

-- 2) search text: the date of a photo is its EXIF wall-clock date (stored as UTC), independent of the
--    session time zone of whoever writes the row
CREATE OR REPLACE FUNCTION photos_search_text() RETURNS trigger AS $$
BEGIN
    NEW.search_text := lower(concat_ws(' ',
        NEW.title, NEW.description, NEW.original_name, NEW.camera_make, NEW.camera_model,
        array_to_string(NEW.tags, ' '), to_char(NEW.taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), NEW.mime,
        (SELECT string_agg(value, ' ') FROM jsonb_each_text(COALESCE(NEW.exif, '{}'::jsonb)))));
    RETURN NEW;
END $$ LANGUAGE plpgsql;

-- recompute the generated lat/lon and the search text of existing rows with the new functions
UPDATE photos SET exif = exif;
