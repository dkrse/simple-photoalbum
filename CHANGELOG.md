# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project follows [Semantic Versioning](https://semver.org/).

## [0.6.1] - 2026-11-27
### Added
- 15 screenshots in `README.md` (`docs/screenshots/`), and the script that makes them (`scripts/screenshots.js`, headless Chrome through Docker).
### Fixed
- Navigation and other icons were emoji. They showed as empty boxes on systems without an emoji font. They are now inline SVG icons, and the favicon is SVG too.
- Sizes of 1 TB and more were shown in GB (for example "14900 GB"). They are now shown in TB.
- Shorter search placeholder on small screens.

## [0.6.0] - 2026-11-27
### Changed
- **Storage layout:** originals, thumbnails and HEIC previews are stored on disk under their SHA-256 hash only, with no extension (`ab/<hash>`, `.thumbs/<hash>`, `.previews/<hash>`).
- The extension is stored in the new `photos.ext` column (migration `0004`). It is taken from the file content, not the uploaded name. The original name stays in `original_name`.
- Download and ZIP export use the original name and add the extension when the name has none.
### Added
- On startup, files from older versions (`<hash>.<ext>`, `.thumbs/<hash>.jpg`) are renamed to the new layout automatically. Running it again does nothing.
- 4 new tests (34 in total): hash-only storage, extension taken from content, download names, and migration of the old layout. The HEIC test also checks the storage layout.

## [0.5.0] - 2026-11-27
### Added
- Accent color setting for each user, with 10 palettes. It is saved on the server and applied across the whole UI.
- The photo viewer's details panel can be shown or hidden (button or the `i` key). The browser remembers the choice.
- Test suite with 30 tests: unit tests plus API integration tests on throwaway databases created with `#[sqlx::test]`, including HEIC, EXIF, export and permissions. Run them with `docker compose run --rm test`.
- `README.md`, `CHANGELOG.md` and the MIT `LICENSE`.
### Changed
- The Download and album ZIP links are now styled as buttons.
- The app's routes and admin creation moved into `build_app` and `ensure_admin`, so the tests can call them.

## [0.4.0] - 2026-11-27
### Added
- Upload of HEIC/HEIF photos from iPhone, decoded with libheif. A JPEG preview is created for viewing. The original HEIC file is kept for download and export.
- Statistics page for admins only: totals, disk usage, uploads per month, users, cameras, formats, years, tags and the largest photos.
- Photo viewer: zoom with the mouse wheel (towards the cursor), drag to pan when zoomed, double-click to reset.
### Changed
- The upload dialog closes by itself when the upload finishes. Duplicates and errors are shown as notifications.
- The EXIF panel no longer has its own scrollbar.

## [0.3.0] - 2026-11-27
### Added
- Settings for each user: default sort order, photos per page, and either infinite scroll or numbered pages.
- Random sort order. It uses a seed, so pages stay stable, and it can be reshuffled.
- Full EXIF stored in the database (JSONB). It is searchable and shown on demand with "Show EXIF". Photos uploaded earlier get their EXIF filled in automatically.
- ZIP export of the current view, the current search, an album, or selected photos.
- The password change form opens in a modal dialog.
### Fixed
- The date taken was not read when EXIF dates used `YYYY.MM.DD` or `YYYY/MM/DD`.

## [0.2.0] - 2026-11-27
### Changed
- The app listens on port 5104.

## [0.1.0] - 2026-11-27
### Added
- First release: Rust + Axum + PostgreSQL, running in Docker.
- Upload with a SHA-256 check so the same photo cannot be stored twice, thumbnails, and EXIF date, camera and orientation.
- Albums, favorites, tags, titles and descriptions, and search in the metadata.
- Users and roles: a default `admin` account, the admin manages users, every user can change their password, and users see only their own photos.
- Modern responsive UI with dark and light themes, a masonry grid, a lightbox and drag & drop upload.
