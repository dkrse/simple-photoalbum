# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project follows [Semantic Versioning](https://semver.org/).

## [0.14.0] - 2026-11-27
### Changed: browsing is fast and smooth
- **Rotation no longer costs any time.** The server used to re-encode rotated photos on every request (measured: 87 ms instead of 5 ms for a 400 kB photo, several times more for large ones). It now always sends the stored files, and the **browser turns them with CSS**. Measured afterwards: 4 ms rotated and unrotated alike, same bytes, same ETag. Rotation stays metadata only, one number in the database, and no file changes.
- **No flicker when switching photos:** the photo gets its final size straight away, so the thumbnail placeholder and the full photo use the same box. It no longer jumps from 640 px to full size.
- **Instant arrow navigation:** the previous and next photos are loaded in advance.
- The turning animation runs only when you click ↺/↻. It no longer runs while browsing, and the photo doesn't spin 360° after saving (−90° preview → 270° saved).
- Grid cards, album covers and the slideshow turn rotated photos with CSS. In the slideshow the rotation is on the inner image, so the Slide and Zoom animations still move the right way.
### Fixed
- Mouse-wheel zoom on turned photos drifted away from the cursor. Zoom now has its own layer above the rotation and stays on the point under the cursor at any angle.
### Tests
- E2E: no size jump while browsing (with full photos slowed down), no turning animation while browsing, preloaded neighbours, a turned photo in the grid and in the slideshow, and zoom on a turned photo (37 in total). Backend rotation tests now check that rotated photos are sent as the unchanged stored files (59 in total).

## [0.13.1] - 2026-11-27
### Fixed
- **A turned photo was not centred.** When the preview turned a portrait photo to landscape, it sat lower, with a black band only at the top (measured: 217 px at the top, 123 px at the bottom).
  - Cause: before turning, the image is taller than the stage, and the CSS grid then placed it from the top instead of the middle, so it pivoted around the wrong centre.
  - The photo is now centred absolutely in the viewer, so there are equal black bands at the top and bottom (or left and right) before, during and after saving.
### Added
- E2E test: a portrait photo stays centred after every quarter turn in the preview and after saving, and mouse-wheel zoom still stays on the point under the cursor (35 e2e tests).
### Documentation
- README: current version and test counts at the top, the 24-hour clock in the feature list, and rotation as metadata only in the storage layout. Test times now cover 59 backend and 35 e2e tests. The note about renaming files from old versions on startup is gone, since that migration was removed.

## [0.13.0] - 2026-11-27
### Added
- **Rotating photos** in the viewer: small ↺ ↻ buttons next to *Dimensions* in the details panel, or the `R` / `Shift+R` keys.
  - A click only shows the turn, with the note "Rotated 90° · not saved yet". It is stored with **Save changes**, together with title, description, tags and album. Moving to another photo without saving drops it.
  - **Metadata only:** the rotation and the displayed width/height are stored in the database (migration `0009`, column `rotation`). No file is ever written or changed: the original, the thumbnail and the HEIC preview stay as they are, and the hash and duplicate check stay valid. The rotated view and thumbnail are rendered in memory when requested, and the rotation is part of the URL and ETag, so the browser cache never shows the old orientation.
  - Downloads and ZIP exports give the untouched original. Album covers and the slideshow show the rotation.
  - API: `PATCH /api/photos/:id` with `rotation` (0/90/180/270), and `POST /api/photos/:id/rotate` (`degrees`: 90, -90, 180).
- Tests: 4 backend rotation tests, including that rotation touches no file at all (59 in total), and an e2e test for preview, keyboard, dropping and saving (34 in total).
### Removed
- The one-time storage migration (`<hash>.<ext>` to `<hash>`) and its tests. The only installation was converted long ago, and startup now never touches the photo disk. The table `app_meta` stays, because its migration has already run.

## [0.12.1] - 2026-11-27
### Fixed
- **The HDD can stay asleep:** the app no longer touches the photo disk when it starts. Before, every start (server reboot, Docker restart, deploy) created `.thumbs` and listed `.thumbs/` and `.previews/` for the old storage-layout migration, which woke the disk.
  - The one-time migration is now recorded in the new table `app_meta` (migration `0008`) and skipped afterwards.
  - Folders are created only when the first photo is stored.
  - Measured: 0 reads and writes on `sda` over 2 minutes idle (with health checks running) and during a restart.
### Added
- Tests: the storage migration runs only once and then does no directory scan. Health and metadata requests (`/api/me`, `/photos`, `/albums`, `/stats`, settings) don't touch the photo directory. 57 backend tests in total.

## [0.12.0] - 2026-11-27
### Changed
- **The app uses the existing PostgreSQL server** (container `postgres_db`, database **`photos`**, user `postgres`), as the original brief asked. It no longer starts its own database container. The app joins the network `postgresql-db_postgres_network`, which can be changed with `DB_HOST` and `DB_NETWORK`.
- Data moved from the old app database into `postgres_db/photos` with `pg_dump`/`psql` while the app was stopped. Everything matched: 4 users, 286 photos, 2 albums, 11 sessions, migration 7. Sessions were kept, so nobody had to sign in again.
- Backend tests run against their own throwaway PostgreSQL (`db-test`, in memory) and never create databases on the shared server.
- `.env.example` and the README (requirements, installation, configuration, backup, uninstall) describe the shared database.
- The old container `photoalbum-db-1` and its volume `photoalbum_pgdata` were deleted once the move was checked.

## [0.11.0] - 2026-11-27
Review for speed, stability and bugs.
### Performance
- Photos, thumbnails and previews are **streamed** instead of read into memory. They are sent with `Content-Length`, `ETag` (the content hash) and `Cache-Control: immutable`, and `If-None-Match` gets `304 Not Modified`.
- **gzip/brotli compression** for JSON and static files (photo list ~28 kB → ~5 kB). Images and ZIP files are not compressed.
- New database indexes (migration `0007`): album pages and covers, date-taken sort, favorites, and sessions by user.
- The viewer no longer loads the album list for every photo. It is cached for 60 s and shared between quick calls. Thumbnails use `decoding="async"`.
### Stability
- `GET /api/health` and a Docker healthcheck (`photoalbum --healthcheck`).
- Graceful shutdown on SIGTERM (`stop_grace_period: 60s`).
- A limit on how many images are decoded at once (one per CPU core, up to 8).
- A database connection pool with an acquire timeout.
### Fixed (found in the code review)
- **A hidden selection was deleted:** photos selected before a search, sort change or page change stayed selected without being visible, and Delete or Move acted on them too. A new result set now clears the selection.
- **Upload and delete of the same picture at the same time:** they could leave a row without a file, or delete files of a new upload. This includes two HEIC uploads of the same file sharing a work directory. Per-hash locks fix it, files are only deleted when no row uses them, and every HEIC conversion gets its own work directory.
- Files were left on disk when saving to the database failed (for example when the album was deleted during the upload).
- **ZIP export of an album with a non-ASCII name** ("Été 2024") failed with 500, and **downloads of non-ASCII file names** lost their name. Headers now carry an ASCII fallback plus `filename*=UTF-8''…`.
- Search matched EXIF **tag names** ("make", "gps" matched almost everything). It now searches only the values.
- The ZIP export could fail on rare name collisions. Names inside the archive are now always unique.
- `page` values that are too large caused a 500 (integer overflow). They are now clamped.
- Slow search answers could overwrite newer ones. Only the newest request updates the list now.
- With fast navigation in the viewer, the form could show a different photo than the one being saved. The panel and its buttons are now tied to their own photo.
- The slideshow counter was wrong on numbered pages.
- Esc in a viewer text field closed the viewer and discarded what you typed. It now only leaves the field.
- Changing your own password now signs out your other sessions.
- Two deletes of the same photo at once: the second now gets 404 instead of 500.
- The storage migration creates missing folders. The statistics page shows the real photo directory (`PHOTO_HOST_DIR`).
- The temporary ZIP is deleted even when the export worker fails.
### Tests
- Backend: **55** tests (+17). Frontend e2e: **33** tests (+7). The details are in the README.

## [0.10.1] - 2026-11-27
### Changed
- **24-hour clock:** all dates and times are shown in 24-hour format (for example "Oct 16, 2026, 19:20" instead of "7:20 PM").
- **Users page:** the "Add user" panel and the user table span the full width, up to the right edge.
- The screenshots were retaken (users page, 24-hour times).
### Added
- 11 new browser e2e tests (26 in total):
  - 24-hour dates,
  - users page (width, create, duplicate name, password reset, delete, no self-delete),
  - password change dialog,
  - albums in the UI (create, open, rename, ZIP, delete),
  - search and the empty state,
  - favorites,
  - numbered pages,
  - ZIP export of the view,
  - theme kept after a reload,
  - mobile menu,
  - logout.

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
