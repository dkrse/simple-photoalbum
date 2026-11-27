ALTER TABLE users
    ADD COLUMN slideshow_effect TEXT NOT NULL DEFAULT 'fade',
    ADD COLUMN slideshow_interval INT NOT NULL DEFAULT 5;
