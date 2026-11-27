-- user rotation on top of the EXIF orientation; the original file is never changed
ALTER TABLE photos ADD COLUMN rotation SMALLINT NOT NULL DEFAULT 0 CHECK (rotation IN (0, 90, 180, 270));
