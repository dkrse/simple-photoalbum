-- files on disk are stored without extension; the extension lives in the database
ALTER TABLE photos ADD COLUMN ext TEXT NOT NULL DEFAULT '';
UPDATE photos SET ext = lower(COALESCE(substring(stored_name from '\.([A-Za-z0-9]+)$'), ''));
