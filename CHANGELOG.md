# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project follows [Semantic Versioning](https://semver.org/).

## [0.10.0] - 2026-11-27
### Added
- Slideshow setting **"Show progress bar (time to the next photo)"**, a checkbox in Settings → Slideshow (migration `0006`, `slideshow_progress`, on by default). When it is off, the time bar at the bottom of the slideshow is hidden.
- Tests: the Rust slideshow test also checks the default value and switching the bar off and on. The e2e tests check that the checkbox is saved and that the bar is shown or hidden in the slideshow.
- `scripts/seed-demo.js`: fills the isolated e2e instance with demo photos, so screenshots never show private photos of real users.
### Changed
- The 15 original screenshots in the README were retaken with the current UI: Unselect, selection bar with Move and Delete, Slideshow button in the viewer, settings with auto-save and the slideshow panel. They come from the isolated instance with demo astro photos. The statistics and settings screenshots now show the whole page.
- Checkboxes use the accent color.
### Fixed
- The selection bar wrapped onto two lines even on wide screens, because it was centred with `left: 50%` and so only had half the window width. It now fits on one line and wraps only on small screens.
- The e2e tests set the slideshow settings they need, so they no longer depend on the order the tests run in.

## [0.9.1] - 2026-11-27
### Changed
- The **▶ Slideshow** button in the viewer moved to the top of the details panel, next to **♥ Favorite**.
### Fixed
- The e2e slideshow test now waits for the counter to update, so it no longer fails depending on timing.

## [0.9.0] - 2026-11-27
### Added
- **Slideshow.** Start it from the viewer with the **▶ Slideshow** button (in the details panel or at the top right of the photo) or the `S` key. Photos play in full screen (browser fullscreen), starting from the open photo and wrapping around at the end. With infinite scroll, more photos are loaded as needed.
  - Controls: pause and play (Space or clicking the photo), previous and next (←/→), exit (Esc or ✕). The controls and the title hide when the mouse is idle. A bar at the bottom shows the time left for the current photo. The next photo is loaded in advance.
  - When the slideshow ends, the viewer stays on the last photo shown.
- **Slideshow settings** for each user (migration `0005`): animation (`fade`, `slide`, `zoom`, `kenburns`, `none`) and time per photo (1–120 s, default 5). They are saved automatically like the other settings.
- Tests: Rust `slideshow_settings_defaults_and_all_effects` plus validation cases (38 in total). Two browser tests for the slideshow and its settings (15 in total). New screenshot `slideshow.png`.

## [0.8.0] - 2026-11-27
### Changed
- **Settings:** the panels span the full width of the page, and the preferences sit side by side. There is no **Save preferences** button any more: every change is saved right away and confirmed with "Saved". The page size is saved on blur or Enter. Invalid values are refused and the field goes back to the saved value.
### Removed
- The 🎲 shuffle button in the top bar. Random order is reshuffled anyway when the page is reloaded.
### Added
- **Browser end-to-end tests** (`tests/e2e/run.js`, 13 tests, Puppeteer). They run in an isolated Docker stack (`db-e2e` with an in-memory database, `app-e2e` and `e2e`): `docker compose --profile e2e run --rm e2e`.

## [0.7.3] - 2026-11-27
### Changed
- The **Select** button works as a toggle. In selection mode it reads **✕ Unselect** and is highlighted. Clicking it clears the selection, hides the selection bar and changes back to **☑ Select**. The state is kept when the view is redrawn, for example after a search or a sort change.

## [0.7.2] - 2026-11-27
### Added
- Selection bar: **Delete** removes all selected photos after a confirmation. The database rows, the originals, the thumbnails and the HEIC previews are all deleted.
- `POST /api/photos/delete` (`{ids}`): users delete only their own photos, admins any. In a mixed selection only your own photos are deleted, and a notification says how many could not be deleted.
- 2 tests (37 in total): `bulk_delete_own_photos_and_files` and `bulk_delete_respects_ownership`.

## [0.7.1] - 2026-11-27
### Added
- Selection bar: **Move to album…**. Pick an album (or "Remove from album") and click **Move** to put all selected photos there in one step. Admins see every album, with the owner's name.
- Photos can only go into their owner's albums. Photos that can't be moved are skipped, and a notification says how many.
- On small screens the selection bar wraps onto more lines.

## [0.7.0] - 2026-11-27
### Changed
- **Upload dialog:** the list of files is gone. Progress is shown as one **progress ring** with the percentage, "x / y photos" and the data size. The dialog closes when the upload is done, and the result is shown in a notification (duplicates and errors as separate notifications).
- Changing the album **during an upload** puts **all** photos of that upload into the new album, including the ones already uploaded (choosing "None" takes them out).
### Added
- `POST /api/photos/album` moves several photos into an album at once. It checks ownership: only the album owner's photos can go into an album.
- Test `move_photos_to_album` (35 tests in total), and a screenshot of the upload progress.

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
