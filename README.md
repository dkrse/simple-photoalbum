# Photoalbum

A self-hosted photo album for several users, written in **Rust** ([Axum](https://github.com/tokio-rs/axum)) with **PostgreSQL**. It runs in **Docker**.
Photo files are stored on disk, named only by their SHA-256 hash with **no extension**.
The database holds all metadata, including the original file name and the extension.

**Current version:** 0.17.1. See [CHANGELOG.md](CHANGELOG.md). **Tests:** 77 backend and 56 browser end-to-end tests ([Tests](#tests)).

## Screenshots

| | |
|---|---|
| ![Library](docs/screenshots/library.png) **Library**: masonry grid of all photos | ![Viewer](docs/screenshots/viewer.png) **Viewer**: photo with the details panel, favorite and slideshow buttons |
| ![EXIF](docs/screenshots/exif.png) **EXIF**: full EXIF, shown on demand | ![Zoom](docs/screenshots/zoom.png) **Zoom**: mouse-wheel zoom and drag to pan, panel hidden |
| ![Search](docs/screenshots/search.png) **Search** in metadata and EXIF | ![Select](docs/screenshots/select.png) **Selection**: move to an album, export as ZIP, or delete |
| ![Albums](docs/screenshots/albums.png) **Albums** with covers and ZIP export | ![Upload](docs/screenshots/upload.png) **Upload**: drag & drop, HEIC supported |
| ![Upload progress](docs/screenshots/upload-progress.png) **Upload progress**: one progress ring, the album can be changed during the upload | ![Slideshow](docs/screenshots/slideshow.png) **Slideshow**: full screen, with the animation and interval set in Settings |
| ![Statistics](docs/screenshots/statistics.png) **Statistics** (admin only) | ![Users](docs/screenshots/users.png) **Users** (admin only) |
| ![Settings](docs/screenshots/settings.png) **Settings**: sorting, paging, slideshow and accent color, all saved automatically | ![Password](docs/screenshots/password.png) **Password change** in a dialog |
| ![Timeline](docs/screenshots/timeline.png) **Timeline**: months by date taken, with a year/month scrubber | ![Map](docs/screenshots/map.png) **Map**: photos placed by their GPS position |
| ![Filters](docs/screenshots/filters.png) **Filters**: date range (dd-mm-yyyy), camera, format, album, tags, location | ![Offline map](docs/screenshots/map-offline.png) **Map without internet**: the built-in country map |
| ![Light theme](docs/screenshots/light.png) **Light theme** | ![Login](docs/screenshots/login.png) **Sign in** |

<p align="center"><img src="docs/screenshots/mobile.png" width="300" alt="Mobile"><br><b>Mobile</b></p>

## Features

- **Upload:** drag & drop, several files at once. Progress is shown as one ring with the percentage, the photo count and the data size. The dialog closes when the upload is done. If you change the album during the upload, **all** photos of that upload go to the new album, including the ones already uploaded. Formats: JPG, **HEIC/HEIF (iPhone)**, PNG, WEBP, GIF, TIFF, BMP.
- **Deduplication:** every file gets a SHA-256 hash, so the same photo cannot be stored twice.
- **Metadata:** title, description, tags and favorites. Date taken, camera, size and orientation are read from EXIF. The **full EXIF** is stored as JSONB and can be shown on demand.
- **Search:** searches title, description, tags, file name, camera, date, album, owner and EXIF values.
- **Timeline:** all photos grouped by month of the date taken (or upload date when unknown), newest first, with the number of photos per month. A scrubber at the side lists years and months: click to jump there (further pages load as needed), and the current month is highlighted while you scroll. Selection, viewer, slideshow and export work as in the other views.
- **Map:** photos with GPS coordinates in their EXIF are shown on an OpenStreetMap map. Close photos are grouped into numbered clusters, and clicking one zooms in or spreads the photos out. A marker shows a thumbnail with the title and date, and **Open** starts the viewer. Coordinates are derived by the database from the stored EXIF (generated columns `lat` / `lon`), so existing photos are placed too, with no file access. Leaflet and Leaflet.markercluster are bundled in `static/vendor/` (MIT). **Map source per user** (Settings → Map): *Online*, with detailed OpenStreetMap tiles (the default), or *Offline*, with only the built-in map. Offline mode never sends a request to the internet, not even when it is available, and zoom stops at level 10. **Without internet** the online map still works too: a built-in base map with country shapes and borders (Natural Earth 1:50m, public domain, about 0.75 MB on disk and 230 kB transferred with gzip, loaded only when the map is opened) is drawn under the tiles. A note says that the detailed tiles are unavailable. Online, OpenStreetMap tiles are drawn on top.
- **Advanced filters** (the **Filters** button in the top bar): date taken from/to, entered and shown as **dd-mm-yyyy** (also accepts `1.2.2024`, `1/2/2024`, `01022024`; invalid dates such as 31-02 are refused), camera, file format, *not in an album*, *without tags*, *with location*. They work together with the search in All photos, Favorites, albums, the timeline and the map, and also limit **Export ZIP**. A badge shows how many filters are active, and **Clear filters** resets them.
- **Albums:** create, rename and delete albums, with a cover image.
- **ZIP export:** export the current view or search, an album, or selected photos.
- **Bulk actions on selected photos:** move them to a chosen album (or take them out of an album) in one step, export them as a ZIP, or **delete** them (you are asked to confirm).
- **Viewer:** full-screen view, arrow keys, mouse-wheel zoom, drag to pan, and a details panel you can hide.
- **Rotation:** small ↺ ↻ buttons next to *Dimensions* in the details panel (or `R` / `Shift+R`). The turn is only a preview until you click **Save changes**, together with title, tags and album, and it is dropped if you move to another photo first. Rotation is **metadata only**: no file is ever changed, so the original keeps its quality and its hash. The server always sends the stored files, exactly as fast as for unrotated photos, and the **browser turns them with CSS** in the viewer, grid, album covers and slideshow. Downloads and ZIP exports give the untouched original.
- **Fast, smooth browsing:** the viewer sizes the photo up front, so the thumbnail placeholder and the full photo use the same box and there is no jump or flicker. The previous and next photos are preloaded, so the arrow keys switch instantly. The turning animation runs only when you click ↺/↻.
- **Slideshow:** start it from the viewer with **▶ Slideshow** or the `S` key. Photos play in full screen, starting from the open photo and wrapping around at the end. The animation (fade, slide, zoom, Ken Burns, none), the time per photo (1–120 s) and whether to show the progress bar are set per user in Settings. While it plays: Space pauses, ←/→ go back and forward, Esc exits. The controls hide when the mouse is idle, and a bar at the bottom shows the time left.
- **Users:**
  - a default `admin` account is created on first start,
  - the admin adds and deletes users and resets their passwords,
  - every user can change their own password,
  - users see only their own photos, the admin sees all photos.
- **24-hour clock** for all dates and times (for example "Oct 16, 2026, 19:20"). The **date taken** is the camera's own clock time from EXIF and is shown exactly as recorded, never shifted into the browser's time zone. Upload times are real points in time and are shown in your local time.
- **User settings:** map source (online/offline), default sort order (including random, which reshuffles on every page load), photos per page, infinite scroll or numbered pages, and accent color. Changes are **saved automatically**, with no Save button.
- **Statistics** (admin only): storage and disk use, uploads per month, per-user numbers, cameras, formats, years and tags.
- Modern responsive UI with dark and light themes.

## Installation

### Requirements

- Linux server with **Docker** and **Docker Compose v2** (`docker compose version`)
- An **existing PostgreSQL server in Docker** with a database **`photos`** (owner `postgres`). By default the container is `postgres_db` on the network `postgresql-db_postgres_network`. The app joins that network and creates its tables in `photos` on the first start.
- About **3 GB** of free disk space for the build images (Rust toolchain, Debian, PostgreSQL)
- Internet access during the build, to download base images and Rust crates
- A directory for photos. The default is `/mnt/data/media/photos`.

You do **not** need Rust on the host. The app runs in a container and uses the existing PostgreSQL container.

### Steps

```bash
# 1. get the project
cd /opt/apps/photoalbum            # or wherever you cloned/copied it

# 2. set passwords: copy the template and edit it
cp .env.example .env
nano .env                          # POSTGRES_PASSWORD (existing server), ADMIN_PASSWORD; optional DB_HOST / DB_NETWORK

# 3. create the photo directory on the host
sudo mkdir -p /mnt/data/media/photos

# 4. build and start (the first run takes a few minutes, see below)
docker compose up -d --build

# 5. check that it is running
docker compose ps
docker compose logs -f app         # wait for "Listening on 0.0.0.0:5104"
```

Open **http://localhost:5104** (or `http://<server-ip>:5104`) and sign in as **admin / admin** (or your `ADMIN_PASSWORD`).
**Change the password after the first login.** `ADMIN_PASSWORD` is used only when the `admin` account is first created.

On the first start, the app:
- creates the database tables (migrations in `migrations/`),
- creates the `admin` account,
- creates the `.thumbs/` and `.previews/` directories in the photo directory.

### Updating

```bash
# copy in the new source code, then:
docker compose up -d --build app   # rebuilds the image, recreates only the app container
```

Database migrations run on startup. Photos and the database are kept, because they live in `/mnt/data/media/photos` and in the existing PostgreSQL server.

### Uninstalling

```bash
docker compose down                # stop and remove the app container; data is kept
```

The metadata stays in the `photos` database on the existing PostgreSQL server, and the photo files stay in `/mnt/data/media/photos`. Remove them yourself if you really want to.

## Build

The project is **built only inside Docker**. You don't need Rust installed, so there is no `target/` directory in the project.
The `Dockerfile` is a **multi-stage build**:

1. **Build stage** (`rust:1-bookworm`): runs `cargo build --release`. The binary is created inside this temporary stage.
2. **Runtime stage** (`debian:bookworm-slim` + `libheif` for HEIC): only the compiled binary (`/usr/local/bin/photoalbum`) and `static/` are copied in. The final image has no compiler and no source code.

| What | Where |
|---|---|
| Final image | `photoalbum-app:latest` (≈ 130 MB) |
| Application binary | `/usr/local/bin/photoalbum` in the container (≈ 16 MB) |
| Test build output | Docker volume `photoalbum_test-target` |
| Downloaded crates for tests | Docker volume `photoalbum_cargo-registry` |

Useful commands:

```bash
docker compose build app                                             # only build the image
docker compose up -d --build                                         # build and (re)start
docker cp photoalbum-app-1:/usr/local/bin/photoalbum ./photoalbum    # copy the binary out
docker image prune                                                   # remove old, unused images after rebuilds
```

### How long it takes

These are rough times measured on the reference server. They depend on CPU, disk and network speed.

| Step | Approx. time | Notes |
|---|---|---|
| First `docker compose up -d --build` | **4–8 min** | downloads base images (~1.5 GB) and compiles all crates |
| Later rebuilds after a code change | **3–6 min** | the build has no dependency cache, so every crate is compiled again |
| Rebuild with no changes | a few seconds | Docker reuses cached layers |
| App start | **1–3 s** | migrations and admin check; filling in EXIF for old photos runs in the background |
| First `docker compose run --rm test` | **4–6 min** | builds the test image (with libheif) and compiles in debug mode |
| Later test runs | **~1 min** | incremental compile, thanks to the `test-target` volume; the 77 backend tests run in ~45 s |
| `docker compose --profile e2e run --rm e2e` | **~1.5 min** | starts the isolated stack; the 56 browser tests run in ~130 s |
| ZIP export | seconds | files are stored without compression; ~1 GB takes about as long as copying 1 GB |

## Configuration

Set these environment variables in the `app` service in `docker-compose.yml`:

| Variable         | Default            | Description                                   |
|------------------|--------------------|-----------------------------------------------|
| `DATABASE_URL`   | required           | PostgreSQL connection string. In compose it is built from `POSTGRES_PASSWORD`, `DB_HOST` (default `postgres_db`) and the database `photos` |
| `DB_NETWORK`     | `postgresql-db_postgres_network` | Docker network of the existing PostgreSQL container (compose only) |
| `PHOTO_DIR`      | `/data/photos`     | Where photos are stored inside the container  |
| `BIND`           | `0.0.0.0:5104`     | Address and port the server listens on        |
| `EXPORT_TMP_DIR` | system temp dir    | Where ZIP exports are built before sending, never on the photo disk. A free-space check runs first |
| `PHOTO_HOST_DIR` | –                  | Host path of the photo directory, only shown on the statistics page |
| `ADMIN_PASSWORD` | `admin`            | Password of the default admin (first start only) |
| `RUST_LOG`       | `info`             | Log level                                     |

### Storage layout

The host directory `/mnt/data/media/photos` is mounted at `/data/photos`:

```
/data/photos/
├── ab/abcdef…           originals, named by their SHA-256 hash (no extension)
├── .thumbs/<hash>       640px JPEG thumbnails
├── .previews/<hash>     JPEG versions of HEIC photos, for browsers
└── .tmp/                temporary ZIP exports (deleted right away)
```

The file on disk carries no name or extension. These live in the database:

| Column          | Example            | Meaning                                                 |
|-----------------|--------------------|---------------------------------------------------------|
| `sha256`        | `abcdef…`          | Content hash, also the file name on disk                |
| `stored_name`   | `ab/abcdef…`       | Path relative to `PHOTO_DIR`                            |
| `original_name` | `IMG_0042.HEIC`    | Name of the uploaded file                               |
| `ext`           | `heic`             | Extension, taken from the **file content**, not the name |
| `mime`          | `image/heic`       | Content type sent to browsers                           |

Downloads and ZIP exports use `original_name`. If the original name has no extension, `ext` is added.
A user rotation is stored only in the `rotation` column. Files on disk are never changed after upload.

Metadata lives in the database **`photos`** on the existing PostgreSQL server (`postgres_db`). Migrations in `migrations/` run on startup, and the table `_sqlx_migrations` records which ones are applied.

## Resource usage

Measured on the production server (Nov 2026, 286 photos, 4 users):

| | Value |
|---|---|
| Memory (RSS) of the app container when idle | **~2 MB** |
| CPU when idle | ~0 % (no background jobs, the health check only queries the database) |
| Docker image | **~130 MB** (Debian slim + libheif + a 16 MB binary) |
| Startup | 1–3 s |
| Photo list (60 photos) / search / thumbnail / full photo | ~3 ms / ~15–25 ms / ~2 ms / ~4 ms |

### Why Rust

The app is meant to run unattended for years on a home server next to many other services. Rust gives it a very small memory and CPU footprint, steady performance with no garbage-collector pauses, a single self-contained binary with no runtime to maintain, and many errors (types, missing values, data races) caught at compile time rather than in production.
The price is a slower edit–build cycle. Each release build compiles all dependencies again (about 4–5 minutes, see *How long it takes*), because the Dockerfile has no dependency cache and the frontend is built into the image. Both could be changed (cargo-chef or a BuildKit cache mount, mounting `static/` as a volume) if the app is going to change often.

## Offline use

Everything the browser runs is served by the app itself: `app.js`, `app.css`, the icons (inline SVG, no web fonts) and the map libraries (`static/vendor/`). There is no CDN, and there are no external fonts or analytics. On a local network without internet, every part of the app works.
The one exception is the detailed **map tiles** from openstreetmap.org. Choose **Settings → Map → Offline** and the app never contacts the internet at all. In online mode without a connection, the map falls back to the built-in country map. An e2e test blocks every external request and checks that no script fails and nothing but map tiles is requested from outside.

## Performance & stability

- **Health check:** `GET /api/health` (no login) checks the database. Docker runs `photoalbum --healthcheck` every 30 s, and `docker compose ps` shows `healthy`.
- **Graceful shutdown:** on `docker stop` the app finishes running uploads and exports (up to 60 s) before it exits.
- **Files are streamed** from disk, never loaded whole into memory, and sent with `Content-Length`. Photos and thumbnails get the content hash as an `ETag` and `Cache-Control: immutable`, so the browser loads every thumbnail only once and revalidation answers `304`.
- **Compression:** JSON, HTML, JS and CSS are sent with gzip or brotli. API answers shrink about 6×. Images and ZIP files are left as they are, since they are already compressed.
- **Limited image processing:** at most one image decode per CPU core (up to 8) runs at a time, so many uploads at once can't exhaust memory.
- **Same picture at the same time:** uploads and deletes of the same content hash are serialised. A file is only removed when no row uses it any more, so there are never rows without files, or files deleted from under a new upload.
- **Search:** photo fields and EXIF values are precomputed in `photos.search_text` (kept current by a database trigger) with a trigram index (`pg_trgm`), so `ILIKE '%term%'` uses the index instead of rebuilding the text for every row (migration `0010`). Owner and album names are matched through the joins.
- **Database:** indexes for album pages, date-taken sort and favorites (migration `0007`), and for every sort order of the admin view (migration `0011`). Album list and cover come from one lateral lookup, and the monthly statistics read only the last 12 months. The disk path of a photo comes with the photo row, so images need one query less.
- **Exports** are built in the system temp dir (`EXPORT_TMP_DIR`), not on the photo HDD, after checking there is enough free space (otherwise HTTP 507 with a clear message). Connections are pooled, with a 10 s acquire timeout.
- **Idle HDD can sleep:** the photo disk (`/mnt/data/media/photos`) is only touched when photos are actually shown, uploaded, downloaded, exported or deleted. When nobody has the page open the app does no disk I/O there. The health check only asks the database, there are no background jobs, and a restart doesn't scan the folders. Measured: 0 reads and writes on the HDD over 2 minutes idle and during a restart.
- **Frontend:** only the newest search answer is shown, the album list is cached for the viewer, and thumbnails are decoded asynchronously and lazy-loaded.

## Backup

- **Photos:** back up `/mnt/data/media/photos`.
- **Metadata:**
  ```bash
  docker exec postgres_db pg_dump -U postgres photos > photos-$(date +%F).sql
  ```

## Tests

There are two test suites:

```bash
docker compose run --rm test                 # backend: 77 Rust unit and API tests
docker compose --profile e2e run --rm e2e    # frontend: 56 browser end-to-end tests
docker compose --profile e2e rm -sf db-e2e app-e2e   # stop the e2e stack afterwards
```

### Backend tests (Rust)

The test container includes libheif, so the HEIC tests run too.
Every integration test uses `#[sqlx::test]`, which creates and later drops its own temporary database on a **separate, throwaway PostgreSQL container** (`db-test`, in memory). The shared server, the `photos` database and your photo files are never touched. Stop it afterwards with `docker compose --profile test rm -sf db-test`.
There are 77 tests: unit tests for EXIF and date parsing, HEIC detection, file names, passwords and disk usage, and API tests for:

- authentication and sessions,
- user management,
- access isolation between users,
- upload and duplicates, and bulk delete,
- hash-only file storage without extensions, and migration of the old layout,
- EXIF and orientation, and HEIC,
- search,
- pagination and random order,
- settings, including the slideshow animation, interval and progress bar, and the map source (default, validation, per user, older clients),
- albums, including moving photos in bulk,
- ZIP export, including non-ASCII names and unique names inside the archive,
- statistics,
- performance and stability: the health endpoint, ETag/304 and caching headers, compression (and none for images and ZIP), streaming a large file, 12 uploads at once, the same picture uploaded 6× at the same time (stored once), delete racing a re-upload of the same picture, a failed INSERT leaving no files, a double delete giving 404 instead of 500, and huge page numbers,
- idle HDD: no access to the photo directory at startup, in health checks or in metadata requests, and the EXIF fill-in keeps retrying (never stores an empty EXIF) when a file can't be read,
- GPS coordinates from EXIF (north/south/east/west, EXIF added later, broken values), the map endpoint (only located photos, per user, filters), timeline counts per month in line with the list order, every advanced filter alone and combined (plus facets and export), whole-day date bounds (23:59:59 included, reversed ranges empty), and login and the album filter for the timeline, map and facets,
- `gps_coord` edge cases (N/S/E/W, ref inside the value, signed decimals, no fix at 0/0, out of range, garbage, absurdly long numbers), search by date independent of the database session's time zone, statistics counting GPS like the map, the 5000-photo map limit with `truncated`, and album plus *not in an album* together,
- search text kept current after edits, EXIF changes and album renames, matching across fields, the monthly statistics window, and no disk path in the photo JSON,
- rotation: width and height swapped (also with 8 turns at the same time, and racing absolute saves), a failed save storing nothing, rotated photos served as the unchanged stored files (same bytes, same ETag), all directions and a full turn, EXIF orientation plus rotation, permissions and validation, saved together with the form, and **no file written or changed**.

### Browser end-to-end tests (Puppeteer)

`tests/e2e/run.js` drives the real UI in headless Chrome. It runs in an **isolated stack**: `db-e2e` keeps its database in memory, `app-e2e` is a separate app instance with a temporary photo directory, and `e2e` is the test runner. Your library and the `photos` database are never touched.
The e2e app uses the `photoalbum-app` image, so after changing the code rebuild it first with `docker compose build app`.
The images used in the tests are generated in the browser. Every test runs in its own browser context, with separate cookies and storage. The tests cover:

- sign in with a wrong and the right password; members don't see the admin pages,
- no shuffle button, even with random sort,
- settings: full-width panels, no Save button, auto-save of sort, paging and page size, refusal of invalid values, and the accent color,
- upload: the progress ring with no per-file list, the dialog closing by itself, duplicates, and changing the album during an upload (with a slowed-down network),
- selection: the Select / Unselect toggle, moving to an album and back out, and deleting,
- viewer: hiding the details panel, EXIF on demand, and mouse-wheel zoom,
- rotation: preview only, `R` / `Shift+R`, preview dropped when moving on, album and rotation stored only on Save changes, grid card turned, photo turned on screen, no 360° spin after saving, the turned photo centred (equal black bands) in preview and after saving, zoom still anchored at the cursor (also for turned photos), no size jump between thumbnail and photo while browsing, preloaded neighbours, a turned photo in the grid and in the slideshow (covering exactly the window),
- slideshow: start from the viewer, full window, automatic advance, pause, navigation and wrap-around, exit back to the viewer, all 5 animations, the progress bar switched on and off, and auto-saved settings,
- users page (admin): full width; create, duplicate name, password reset and delete through the UI; no Delete button for your own account,
- the password change dialog: mismatch, wrong current password, success,
- albums in the UI: create, open, rename, ZIP export named after the album, delete keeps the photos,
- search with an empty-state message, and the `/` shortcut,
- favorites: the heart on a card, the Favorites view, unfavoriting,
- numbered pages: the pager and switching pages,
- ZIP export of the current view,
- dates on the 24-hour clock in the grid and the viewer,
- the theme toggle being kept after a reload, the mobile menu, and logout,
- regression tests: a selection is cleared on a new search, slow search answers never overwrite newer ones, fast viewer navigation loads the album list once, Esc in a text field doesn't close the viewer, a non-ASCII album exports as ZIP, the slideshow counter is right on numbered pages, the disk path on the statistics page,
- regression tests from the second review: Ctrl/Cmd shortcuts and open dialogs never trigger viewer actions, saving one photo keeps the unsaved turn of the next one, the slideshow re-fits a turned photo when the window changes, and the preload cache stays bounded,
- timeline (months, counts, order inside a month, scrubber jump and highlight, viewer), map (markers, coordinates, popup → viewer, search narrows the map), and filters (choices from the library, each filter, badge, empty state, clear, timeline and export with filters). The test photos get real EXIF dates, cameras and GPS, written in the browser. Also: dates typed as dd-mm-yyyy (other spellings normalised, invalid ones refused), the map with the internet cut off (built-in country map, markers, notice), the whole app with every external request blocked, the map source switch in Settings (offline: no request to the internet at all, built-in map, markers and viewer work; back online: OpenStreetMap tiles again), and a slow photo list never drawing over the page the user moved to,
- regression tests from the third review: date taken shown as the camera time in a UTC+1/+2 browser, timeline counts following the filter, quick searches on the map ending with the newest result and one map, deleting from the map viewer keeping the map's position, an invalid date showing the filter that is really active, a timeline jump stopping when the user switches view, and quick settings changes (accent, map, paging) all being kept,
- the statistics page for admins.

A full run takes about 75 s, plus the time to start the stack.

## Development

The project layout:

```
src/main.rs        server: routes, auth, photos, albums, EXIF, export, statistics
src/tests.rs       backend test suite
tests/e2e/run.js   browser end-to-end tests
scripts/           screenshots.js and seed-demo.js: regenerate docs/screenshots
migrations/        SQL migrations (run on startup)
static/            frontend (vanilla HTML/CSS/JS, no build step)
Dockerfile         multi-stage build (rust → debian-slim + libheif)
docker-compose.yml app (uses the existing postgres_db), test and e2e services
```

The frontend is served from `static/`. After changing it, rebuild the image: `docker compose up -d --build app`.

### Regenerating screenshots

Screenshots are taken from the **isolated e2e instance** filled with demo photos, never from the production library, so private photos of real users stay out of the docs:

```bash
# 1. start the isolated stack (in-memory database, temporary photo directory)
docker compose build app
docker compose --profile e2e up -d db-e2e app-e2e

# 2. fill it with demo photos: put the images into ./demo-photos first
docker compose --profile e2e run --rm --no-deps \
  -v $PWD/scripts:/s:ro -v $PWD/demo-photos:/seed/files:ro e2e node /s/seed-demo.js
#    → prints "photos N M51 id X"

# 3. take the screenshots (VIEW_PHOTO_ID = the photo opened in the viewer)
docker compose --profile e2e run --rm --no-deps -u root \
  -v $PWD/scripts:/w:ro -v $PWD/docs/screenshots:/out \
  -e APP_URL=http://app-e2e:5104/ -e VIEW_PHOTO_ID=12 \
  -e PUPPETEER_CACHE_DIR=/home/pptruser/.cache/puppeteer e2e node /w/screenshots.js

# 4. clean up
docker compose --profile e2e rm -sf db-e2e app-e2e
```

`slideshow.png`, `upload-progress.png`, `timeline.png`, `map.png`, `map-offline.png` and `filters.png` were taken separately and are not produced by the script.

### API overview

All endpoints are under `/api` and use a session cookie.

| Method & path | Description |
|---|---|
| `POST /login`, `POST /logout`, `GET /me` | Sign in, sign out, current user and settings |
| `POST /me/password`, `GET/PUT /me/settings` | Change own password, user preferences |
| `GET/POST /photos` | List with `q`, `album`, `favorite`, `sort`, `seed`, `page`, `page_size` and the filters `from`, `to` (YYYY-MM-DD), `camera`, `mime`, `no_album`, `untagged`, `has_gps`; upload as multipart (`files`, `album_id`) |
| `GET/PATCH/DELETE /photos/:id` | Photo metadata. `PATCH` also takes `rotation` (0/90/180/270), stored as metadata only |
| `POST /photos/:id/rotate` | Rotate by `{degrees: 90 / -90 / 180}` (metadata only) |
| `POST /photos/delete` | Delete several photos: `{ids}`. Users delete only their own photos, admins any |
| `POST /photos/album` | Put several photos into an album: `{ids, album_id}`, where `0` means no album |
| `GET /photos/:id/file[?download=1]`, `/thumb`, `/exif` | Original or preview, thumbnail, EXIF |
| `GET /photos/timeline` | Photos per month of the date taken (same filters as the list) |
| `GET /photos/map` | Photos with GPS coordinates (same filters, up to 5000) |
| `GET /photos/facets` | Cameras, formats, date range and GPS count for the filter panel |
| `GET /export` | ZIP of the filtered list (`q`, `album`, `favorite`, `ids`) |
| `GET/POST /albums`, `PATCH/DELETE /albums/:id` | Albums |
| `GET /stats` | Your own totals |
| `GET/POST /users`, `DELETE /users/:id`, `POST /users/:id/password` | User management (admin) |
| `GET /admin/stats` | Library statistics (admin) |

## License

[MIT](LICENSE) © 2026 krse
