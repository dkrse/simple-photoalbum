-- GPS coordinates (decimal degrees) derived from the stored EXIF, e.g. "48 deg 32 min 12.5 sec N".
-- Generated columns: filled for existing rows right away and kept in sync automatically.
CREATE FUNCTION gps_coord(v text, ref text, lim double precision) RETURNS double precision
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    n text[];
    d double precision;
BEGIN
    IF v IS NULL THEN RETURN NULL; END IF;
    SELECT array_agg(m[1]) INTO n FROM regexp_matches(v, '([0-9]+(?:\.[0-9]+)?)', 'g') AS m;
    IF n IS NULL THEN RETURN NULL; END IF;
    d := n[1]::double precision
       + COALESCE(n[2]::double precision, 0) / 60
       + COALESCE(n[3]::double precision, 0) / 3600;
    IF upper(COALESCE(ref, '')) LIKE 'S%' OR upper(COALESCE(ref, '')) LIKE 'W%' OR v ~* '[SW]\s*$' THEN
        d := -d;
    END IF;
    IF abs(d) > lim THEN RETURN NULL; END IF;
    RETURN d;
EXCEPTION WHEN others THEN
    RETURN NULL;
END $$;

ALTER TABLE photos
    ADD COLUMN lat DOUBLE PRECISION GENERATED ALWAYS AS (gps_coord(exif->>'GPSLatitude', exif->>'GPSLatitudeRef', 90)) STORED,
    ADD COLUMN lon DOUBLE PRECISION GENERATED ALWAYS AS (gps_coord(exif->>'GPSLongitude', exif->>'GPSLongitudeRef', 180)) STORED;

CREATE INDEX photos_gps_idx ON photos (owner_id) WHERE lat IS NOT NULL AND lon IS NOT NULL;
