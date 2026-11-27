# Photoalbum

A self-hosted photo album for several users, written in **Rust** ([Axum](https://github.com/tokio-rs/axum)) with **PostgreSQL**. It runs in **Docker**.
Photo files are stored on disk, named only by their SHA-256 hash with **no extension**.
The database holds all metadata, including the original file name and the extension.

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
| ![Light theme](docs/screenshots/light.png) **Light theme** | ![Login](docs/screenshots/login.png) **Sign in** |

<p align="center"><img src="docs/screenshots/mobile.png" width="300" alt="Mobile"><br><b>Mobile</b></p>

## Features

- **Upload:** drag & drop, several files at once. Progress is shown as one ring with the percentage, the photo count and the data size. The dialog closes when the upload is done. If you change the album during the upload, **all** photos of that upload go to the new album, including the ones already uploaded. Formats: JPG, **HEIC/HEIF (iPhone)**, PNG, WEBP, GIF, TIFF, BMP.
- **Deduplication:** every file gets a SHA-256 hash, so the same photo cannot be stored twice.
- **Metadata:** title, description, tags and favorites. Date taken, camera, size and orientation are read from EXIF. The **full EXIF** is stored as JSONB and can be shown on demand.
- **Search:** searches title, description, tags, file name, camera, date, album, owner and EXIF values.
- **Albums:** create, rename and delete albums, with a cover image.
- **ZIP export:** export the current view or search, an album, or selected photos.
- **Bulk actions on selected photos:** move them to a chosen album (or take them out of an album) in one step, export them as a ZIP, or **delete** them (you are asked to confirm).
- **Viewer:** full-screen view, arrow keys, mouse-wheel zoom, drag to pan, and a details panel you can hide.
- **Slideshow:** start it from the viewer with **▶ Slideshow** or the `S` key. Photos play in full screen, starting from the open photo and wrapping around at the end. The animation (fade, slide, zoom, Ken Burns, none), the time per photo (1–120 s) and whether to show the progress bar are set per user in Settings. While it plays: Space pauses, ←/→ go back and forward, Esc exits. The controls hide when the mouse is idle, and a bar at the bottom shows the time left.
- **Users:**
  - a default `admin` account is created on first start,
  - the admin adds and deletes users and resets their passwords,
  - every user can change their own password,
  - users see only their own photos, the admin sees all photos.
- **User settings:** default sort order (including random, which reshuffles on every page load), photos per page, infinite scroll or numbered pages, and accent color. Changes are **saved automatically**, with no Save button.
- **Statistics** (admin only): storage and disk use, uploads per month, per-user numbers, cameras, formats, years and tags.
- Modern responsive UI with dark and light themes.

## Installation

### Requirements

- Linux server with **Docker** and **Docker Compose v2** (`docker compose version`)
- About **3 GB** of free disk space for the build images (Rust toolchain, Debian, PostgreSQL)
- Internet access during the build, to download base images and Rust crates
- A directory for photos. The default is `/mnt/data/media/photos`.

You do **not** need Rust or PostgreSQL on the host. Everything runs in containers.

### Steps

```bash
# 1. get the project
cd /opt/apps/photoalbum            # or wherever you cloned/copied it

# 2. set passwords: copy the template and edit it
cp .env.example .env
nano .env                          # POSTGRES_PASSWORD, ADMIN_PASSWORD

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

Database migrations run on startup. Photos and the database are kept, because they live in `/mnt/data/media/photos` and in the `pgdata` volume.

### Uninstalling

```bash
docker compose down                # stop and remove the containers; data is kept
docker compose down -v             # ALSO deletes the database volume (all metadata!)
```

Photo files in `/mnt/data/media/photos` are never deleted by Docker.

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
| Later test runs | **~1 min** | incremental compile, thanks to the `test-target` volume; the 34 tests run in ~20 s |
| ZIP export | seconds | files are stored without compression; ~1 GB takes about as long as copying 1 GB |

## Configuration

Set these environment variables in the `app` service in `docker-compose.yml`:

| Variable         | Default            | Description                                   |
|------------------|--------------------|-----------------------------------------------|
| `DATABASE_URL`   | required           | PostgreSQL connection string                  |
| `PHOTO_DIR`      | `/data/photos`     | Where photos are stored inside the container  |
| `BIND`           | `0.0.0.0:5104`     | Address and port the server listens on        |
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
Files saved by versions before 0.6.0 as `<hash>.<ext>` are renamed automatically on startup.

The database lives in the Docker volume `pgdata`. Database migrations in `migrations/` run on startup.

## Backup

- **Photos:** back up `/mnt/data/media/photos`.
- **Metadata:**
  ```bash
  docker compose exec db pg_dump -U postgres photos > photos-$(date +%F).sql
  ```

## Tests

There are two test suites:

```bash
docker compose run --rm test                 # backend: 38 Rust unit and API tests
docker compose --profile e2e run --rm e2e    # frontend: 15 browser end-to-end tests
docker compose --profile e2e rm -sf db-e2e app-e2e   # stop the e2e stack afterwards
```

### Backend tests (Rust)

The test container includes libheif, so the HEIC tests run too.
Every integration test uses `#[sqlx::test]`, which creates and later drops its own temporary database. The `photos` database and your photo files are never touched.
There are 38 tests: unit tests for EXIF and date parsing, HEIC detection, file names, passwords and disk usage, and API tests for:

- authentication and sessions,
- user management,
- access isolation between users,
- upload and duplicates, and bulk delete,
- hash-only file storage without extensions, and migration of the old layout,
- EXIF and orientation, and HEIC,
- search,
- pagination and random order,
- settings, including the slideshow animation, interval and progress bar,
- albums, including moving photos in bulk,
- ZIP export,
- statistics.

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
- slideshow: start from the viewer, full window, automatic advance, pause, navigation and wrap-around, exit back to the viewer, all 5 animations, the progress bar switched on and off, and auto-saved settings,
- the statistics page for admins.

A full run takes about 30 s, plus the time to start the stack.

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
docker-compose.yml app, db and test services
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

`slideshow.png` and `upload-progress.png` were taken by hand and are not produced by the script.

### API overview

All endpoints are under `/api` and use a session cookie.

| Method & path | Description |
|---|---|
| `POST /login`, `POST /logout`, `GET /me` | Sign in, sign out, current user and settings |
| `POST /me/password`, `GET/PUT /me/settings` | Change own password, user preferences |
| `GET/POST /photos` | List with `q`, `album`, `favorite`, `sort`, `seed`, `page`, `page_size`; upload as multipart (`files`, `album_id`) |
| `GET/PATCH/DELETE /photos/:id` | Photo metadata |
| `POST /photos/delete` | Delete several photos: `{ids}`. Users delete only their own photos, admins any |
| `POST /photos/album` | Put several photos into an album: `{ids, album_id}`, where `0` means no album |
| `GET /photos/:id/file[?download=1]`, `/thumb`, `/exif` | Original or preview, thumbnail, EXIF |
| `GET /export` | ZIP of the filtered list (`q`, `album`, `favorite`, `ids`) |
| `GET/POST /albums`, `PATCH/DELETE /albums/:id` | Albums |
| `GET /stats` | Your own totals |
| `GET/POST /users`, `DELETE /users/:id`, `POST /users/:id/password` | User management (admin) |
| `GET /admin/stats` | Library statistics (admin) |

## License

[MIT](LICENSE) © 2026 krse
