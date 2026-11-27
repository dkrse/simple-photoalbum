use std::{io::Cursor, path::PathBuf};

use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::{
    async_trait,
    extract::{DefaultBodyLimit, FromRequestParts, Multipart, Path, Query, State},
    http::{header, request::Parts, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use chrono::{DateTime, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{postgres::PgPoolOptions, PgPool, QueryBuilder};
use tower_http::services::{ServeDir, ServeFile};

#[derive(Clone)]
struct AppState {
    db: PgPool,
    dir: PathBuf,
}

// ---------- errors ----------
struct AppError(StatusCode, String);
type R<T> = Result<T, AppError>;

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}
impl<E: Into<anyhow::Error>> From<E> for AppError {
    fn from(e: E) -> Self {
        let e = e.into();
        tracing::error!("{e:#}");
        AppError(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error".into())
    }
}
fn err(code: StatusCode, msg: &str) -> AppError {
    AppError(code, msg.to_string())
}
fn bad(msg: &str) -> AppError {
    err(StatusCode::BAD_REQUEST, msg)
}
fn not_found() -> AppError {
    err(StatusCode::NOT_FOUND, "Not found")
}

// ---------- auth ----------
#[derive(Clone, Serialize, sqlx::FromRow)]
struct User {
    id: i32,
    username: String,
    is_admin: bool,
}

#[async_trait]
impl FromRequestParts<AppState> for User {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        let jar = CookieJar::from_headers(&parts.headers);
        let token = jar
            .get("session")
            .map(|c| c.value().to_string())
            .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "Not logged in"))?;
        sqlx::query_as::<_, User>(
            "SELECT u.id, u.username, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
             WHERE s.token = $1 AND s.expires_at > now()",
        )
        .bind(token)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "Session expired"))
    }
}

fn require_admin(u: &User) -> R<()> {
    if u.is_admin { Ok(()) } else { Err(err(StatusCode::FORBIDDEN, "Admin only")) }
}

fn hash_pw(p: &str) -> anyhow::Result<String> {
    let salt = SaltString::generate(&mut rand::rngs::OsRng);
    Ok(Argon2::default()
        .hash_password(p.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!(e.to_string()))?
        .to_string())
}
fn verify_pw(p: &str, h: &str) -> bool {
    PasswordHash::new(h)
        .map(|ph| Argon2::default().verify_password(p.as_bytes(), &ph).is_ok())
        .unwrap_or(false)
}
fn check_new_pw(p: &str) -> R<()> {
    if p.chars().count() < 4 { Err(bad("Password must have at least 4 characters")) } else { Ok(()) }
}

#[derive(Deserialize)]
struct LoginReq {
    username: String,
    password: String,
}

async fn login(State(st): State<AppState>, jar: CookieJar, Json(b): Json<LoginReq>) -> R<(CookieJar, Json<User>)> {
    let row: Option<(i32, String, bool, String)> =
        sqlx::query_as("SELECT id, username, is_admin, password_hash FROM users WHERE username = $1")
            .bind(b.username.trim())
            .fetch_optional(&st.db)
            .await?;
    let (id, username, is_admin, _) = row
        .filter(|r| verify_pw(&b.password, &r.3))
        .ok_or_else(|| err(StatusCode::UNAUTHORIZED, "Invalid username or password"))?;
    let token = hex::encode(rand::random::<[u8; 32]>());
    sqlx::query("DELETE FROM sessions WHERE expires_at < now()").execute(&st.db).await?;
    sqlx::query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, now() + interval '30 days')")
        .bind(&token)
        .bind(id)
        .execute(&st.db)
        .await?;
    let c = Cookie::build(("session", token))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(30))
        .build();
    Ok((jar.add(c), Json(User { id, username, is_admin })))
}

async fn logout(State(st): State<AppState>, jar: CookieJar) -> R<CookieJar> {
    if let Some(c) = jar.get("session") {
        sqlx::query("DELETE FROM sessions WHERE token = $1").bind(c.value()).execute(&st.db).await?;
    }
    Ok(jar.remove(Cookie::build(("session", "")).path("/").build()))
}

async fn me(State(st): State<AppState>, user: User) -> R<Json<Value>> {
    let s = load_settings(&st, user.id).await?;
    Ok(Json(json!({ "id": user.id, "username": user.username, "is_admin": user.is_admin, "settings": s })))
}

#[derive(Deserialize)]
struct ChangePw {
    current: String,
    new: String,
}
async fn change_my_password(State(st): State<AppState>, user: User, Json(b): Json<ChangePw>) -> R<Json<Value>> {
    let (h,): (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1")
        .bind(user.id)
        .fetch_one(&st.db)
        .await?;
    if !verify_pw(&b.current, &h) {
        return Err(bad("Current password is incorrect"));
    }
    check_new_pw(&b.new)?;
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(hash_pw(&b.new)?)
        .bind(user.id)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- users (admin) ----------
#[derive(Serialize, sqlx::FromRow)]
struct UserRow {
    id: i32,
    username: String,
    is_admin: bool,
    created_at: DateTime<Utc>,
    photos: i64,
    bytes: i64,
}

async fn list_users(State(st): State<AppState>, user: User) -> R<Json<Vec<UserRow>>> {
    require_admin(&user)?;
    let rows = sqlx::query_as::<_, UserRow>(
        "SELECT u.id, u.username, u.is_admin, u.created_at,
                count(p.id) AS photos, COALESCE(sum(p.size_bytes), 0)::BIGINT AS bytes
         FROM users u LEFT JOIN photos p ON p.owner_id = u.id
         GROUP BY u.id ORDER BY u.username",
    )
    .fetch_all(&st.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
struct NewUser {
    username: String,
    password: String,
    #[serde(default)]
    is_admin: bool,
}
async fn create_user(State(st): State<AppState>, user: User, Json(b): Json<NewUser>) -> R<Json<Value>> {
    require_admin(&user)?;
    let name = b.username.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(bad("Invalid username"));
    }
    check_new_pw(&b.password)?;
    let r: Option<(i32,)> = sqlx::query_as(
        "INSERT INTO users (username, password_hash, is_admin) VALUES ($1, $2, $3)
         ON CONFLICT (username) DO NOTHING RETURNING id",
    )
    .bind(name)
    .bind(hash_pw(&b.password)?)
    .bind(b.is_admin)
    .fetch_optional(&st.db)
    .await?;
    let (id,) = r.ok_or_else(|| err(StatusCode::CONFLICT, "Username already exists"))?;
    Ok(Json(json!({ "id": id })))
}

#[derive(Deserialize)]
struct SetPw {
    new: String,
}
async fn set_user_password(State(st): State<AppState>, user: User, Path(id): Path<i32>, Json(b): Json<SetPw>) -> R<Json<Value>> {
    require_admin(&user)?;
    check_new_pw(&b.new)?;
    let r = sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2")
        .bind(hash_pw(&b.new)?)
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(not_found());
    }
    sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND $1 <> $2").bind(id).bind(user.id).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_user(State(st): State<AppState>, user: User, Path(id): Path<i32>) -> R<Json<Value>> {
    require_admin(&user)?;
    if id == user.id {
        return Err(bad("You cannot delete yourself"));
    }
    let files: Vec<(String, String)> = sqlx::query_as("SELECT stored_name, sha256 FROM photos WHERE owner_id = $1")
        .bind(id)
        .fetch_all(&st.db)
        .await?;
    let r = sqlx::query("DELETE FROM users WHERE id = $1").bind(id).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(not_found());
    }
    for (stored, hash) in files {
        remove_files(&st, &stored, &hash).await;
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------- photos ----------
#[derive(Serialize, sqlx::FromRow)]
struct Photo {
    id: i32,
    owner_id: i32,
    owner: String,
    album_id: Option<i32>,
    album_name: Option<String>,
    sha256: String,
    original_name: String,
    ext: String,
    mime: String,
    size_bytes: i64,
    width: Option<i32>,
    height: Option<i32>,
    title: String,
    description: String,
    tags: Vec<String>,
    taken_at: Option<DateTime<Utc>>,
    camera_make: Option<String>,
    camera_model: Option<String>,
    favorite: bool,
    uploaded_at: DateTime<Utc>,
}

const PHOTO_FROM: &str = " FROM photos p JOIN users u ON u.id = p.owner_id LEFT JOIN albums a ON a.id = p.album_id WHERE TRUE";
const PHOTO_SELECT: &str = "SELECT p.id, p.owner_id, u.username AS owner, p.album_id, a.name AS album_name, p.sha256,
    p.original_name, p.ext, p.mime, p.size_bytes, p.width, p.height, p.title, p.description, p.tags, p.taken_at,
    p.camera_make, p.camera_model, p.favorite, p.uploaded_at
    FROM photos p JOIN users u ON u.id = p.owner_id LEFT JOIN albums a ON a.id = p.album_id WHERE TRUE";

const SORTS: &[&str] = &["added", "oldest", "taken", "taken_asc", "name", "size", "random"];

#[derive(Deserialize)]
struct ListQ {
    q: Option<String>,
    album: Option<i32>,
    favorite: Option<bool>,
    page: Option<i64>,
    page_size: Option<i64>,
    sort: Option<String>,
    seed: Option<String>,
    /// comma separated photo ids (used by export)
    ids: Option<String>,
}

fn push_filters(qb: &mut QueryBuilder<'_, sqlx::Postgres>, user: &User, q: &ListQ) {
    if !user.is_admin {
        qb.push(" AND p.owner_id = ").push_bind(user.id);
    }
    if let Some(a) = q.album {
        qb.push(" AND p.album_id = ").push_bind(a);
    }
    if q.favorite == Some(true) {
        qb.push(" AND p.favorite");
    }
    if let Some(ids) = &q.ids {
        let v: Vec<i32> = ids.split(',').filter_map(|s| s.trim().parse().ok()).collect();
        qb.push(" AND p.id = ANY(").push_bind(v).push(")");
    }
    if let Some(s) = &q.q {
        for term in s.split_whitespace().take(10) {
            let pat = format!("%{}%", term.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
            qb.push(
                " AND concat_ws(' ', p.title, p.description, p.original_name, p.camera_make, p.camera_model,
                  array_to_string(p.tags, ' '), u.username, a.name, to_char(p.taken_at, 'YYYY-MM-DD'), p.mime,
                  p.exif::text) ILIKE ",
            )
            .push_bind(pat);
        }
    }
}

fn push_order(qb: &mut QueryBuilder<'_, sqlx::Postgres>, q: &ListQ, default_sort: &str) {
    let sort = q.sort.as_deref().filter(|s| SORTS.contains(s)).unwrap_or(default_sort);
    match sort {
        "random" => {
            let seed = q.seed.clone().unwrap_or_else(|| "0".into());
            qb.push(" ORDER BY md5(p.id::text || ").push_bind(seed).push("), p.id");
        }
        "taken" => { qb.push(" ORDER BY COALESCE(p.taken_at, p.uploaded_at) DESC, p.id DESC"); }
        "taken_asc" => { qb.push(" ORDER BY COALESCE(p.taken_at, p.uploaded_at) ASC, p.id ASC"); }
        "oldest" => { qb.push(" ORDER BY p.uploaded_at ASC, p.id ASC"); }
        "name" => { qb.push(" ORDER BY lower(p.title), p.id"); }
        "size" => { qb.push(" ORDER BY p.size_bytes DESC, p.id DESC"); }
        _ => { qb.push(" ORDER BY p.uploaded_at DESC, p.id DESC"); }
    }
}

async fn list_photos(State(st): State<AppState>, user: User, Query(q): Query<ListQ>) -> R<Json<Value>> {
    let s = load_settings(&st, user.id).await?;
    let size = q.page_size.unwrap_or(s.page_size as i64).clamp(1, 500);
    let page = q.page.unwrap_or(0).max(0);

    let mut cq = QueryBuilder::new(format!("SELECT count(*){PHOTO_FROM}"));
    push_filters(&mut cq, &user, &q);
    let (total,): (i64,) = cq.build_query_as().fetch_one(&st.db).await?;

    let mut qb = QueryBuilder::new(PHOTO_SELECT);
    push_filters(&mut qb, &user, &q);
    push_order(&mut qb, &q, &s.sort);
    qb.push(" LIMIT ").push_bind(size).push(" OFFSET ").push_bind(page * size);
    let rows = qb.build_query_as::<Photo>().fetch_all(&st.db).await?;
    let has_more = (page + 1) * size < total;
    Ok(Json(json!({ "photos": rows, "has_more": has_more, "total": total, "page": page, "page_size": size,
                    "pages": (total + size - 1) / size })))
}

// ---------- settings ----------
#[derive(Serialize, Deserialize, sqlx::FromRow)]
struct Settings {
    sort: String,
    page_size: i32,
    paging: String,
    #[serde(default = "default_accent")]
    accent: String,
    #[serde(default = "default_effect")]
    slideshow_effect: String,
    /// seconds between photos
    #[serde(default = "default_interval")]
    slideshow_interval: i32,
    /// show the time bar at the bottom of the slideshow
    #[serde(default = "default_true")]
    slideshow_progress: bool,
}
fn default_true() -> bool { true }
fn default_accent() -> String { "violet".into() }
fn default_effect() -> String { "fade".into() }
fn default_interval() -> i32 { 5 }
const EFFECTS: &[&str] = &["fade", "slide", "zoom", "kenburns", "none"];
const ACCENTS: &[&str] = &["violet", "blue", "cyan", "teal", "green", "amber", "orange", "rose", "red", "slate"];

async fn load_settings(st: &AppState, id: i32) -> R<Settings> {
    Ok(sqlx::query_as("SELECT sort, page_size, paging, accent, slideshow_effect, slideshow_interval, slideshow_progress FROM users WHERE id = $1").bind(id).fetch_one(&st.db).await?)
}

async fn get_settings(State(st): State<AppState>, user: User) -> R<Json<Settings>> {
    Ok(Json(load_settings(&st, user.id).await?))
}

async fn put_settings(State(st): State<AppState>, user: User, Json(b): Json<Settings>) -> R<Json<Settings>> {
    if !SORTS.contains(&b.sort.as_str()) {
        return Err(bad("Invalid sort"));
    }
    if !(1..=500).contains(&b.page_size) {
        return Err(bad("Photos per page must be between 1 and 500"));
    }
    if b.paging != "infinite" && b.paging != "pages" {
        return Err(bad("Invalid paging mode"));
    }
    if !ACCENTS.contains(&b.accent.as_str()) {
        return Err(bad("Invalid accent color"));
    }
    if !EFFECTS.contains(&b.slideshow_effect.as_str()) {
        return Err(bad("Invalid slideshow animation"));
    }
    if !(1..=120).contains(&b.slideshow_interval) {
        return Err(bad("Slideshow interval must be between 1 and 120 seconds"));
    }
    sqlx::query(
        "UPDATE users SET sort = $1, page_size = $2, paging = $3, accent = $4, slideshow_effect = $5, slideshow_interval = $6,
         slideshow_progress = $7 WHERE id = $8",
    )
        .bind(&b.sort).bind(b.page_size).bind(&b.paging).bind(&b.accent)
        .bind(&b.slideshow_effect).bind(b.slideshow_interval).bind(b.slideshow_progress).bind(user.id)
        .execute(&st.db).await?;
    Ok(Json(b))
}

// ---------- exif ----------
fn parse_dt(s: &str) -> Option<DateTime<Utc>> {
    ["%Y-%m-%d %H:%M:%S", "%Y:%m:%d %H:%M:%S", "%Y.%m.%d %H:%M:%S", "%Y/%m/%d %H:%M:%S"]
        .iter()
        .find_map(|f| NaiveDateTime::parse_from_str(s.trim(), f).ok())
        .map(|d| d.and_utc())
}

fn exif_to_json(data: &[u8]) -> Value {
    let mut m = serde_json::Map::new();
    if let Ok(e) = exif::Reader::new().read_from_container(&mut Cursor::new(data)) {
        for f in e.fields() {
            if f.ifd_num != exif::In::PRIMARY || f.tag == exif::Tag::MakerNote {
                continue;
            }
            if let exif::Value::Undefined(v, _) = &f.value {
                if v.len() > 64 { continue; }
            }
            let v = f.display_value().with_unit(&e).to_string();
            let v = v.trim_matches('"').trim();
            if v.is_empty() || v.len() > 500 {
                continue;
            }
            m.entry(f.tag.to_string()).or_insert_with(|| Value::String(v.to_string()));
        }
    }
    Value::Object(m)
}

async fn photo_exif(State(st): State<AppState>, user: User, Path(id): Path<i32>) -> R<Json<Value>> {
    fetch_photo(&st, &user, id).await?;
    let (e,): (Option<Value>,) = sqlx::query_as("SELECT exif FROM photos WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(e.unwrap_or_else(|| json!({}))))
}

/// Fill EXIF for photos imported before EXIF was stored.
async fn backfill_exif(st: AppState) {
    let rows: Vec<(i32, String)> = match sqlx::query_as("SELECT id, stored_name FROM photos WHERE exif IS NULL").fetch_all(&st.db).await {
        Ok(r) => r,
        Err(e) => return tracing::error!("exif backfill: {e}"),
    };
    if !rows.is_empty() {
        tracing::info!("Backfilling EXIF for {} photos", rows.len());
    }
    for (id, stored) in rows {
        let data = tokio::fs::read(st.dir.join(&stored)).await.unwrap_or_default();
        let v = tokio::task::spawn_blocking(move || exif_to_json(&data)).await.unwrap_or_else(|_| json!({}));
        let _ = sqlx::query("UPDATE photos SET exif = $1 WHERE id = $2").bind(v).bind(id).execute(&st.db).await;
    }
    // fill missing "taken" dates from stored EXIF
    let rows: Vec<(i32, Option<String>)> = sqlx::query_as(
        "SELECT id, COALESCE(exif->>'DateTimeOriginal', exif->>'DateTime') FROM photos WHERE taken_at IS NULL AND exif IS NOT NULL",
    ).fetch_all(&st.db).await.unwrap_or_default();
    for (id, d) in rows {
        if let Some(t) = d.as_deref().and_then(parse_dt) {
            let _ = sqlx::query("UPDATE photos SET taken_at = $1 WHERE id = $2").bind(t).bind(id).execute(&st.db).await;
        }
    }
}

// ---------- zip export ----------
fn safe_name(s: &str) -> String {
    let n: String = s.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let n = n.trim().trim_start_matches('.').to_string();
    if n.is_empty() { "photo".into() } else { n }
}

async fn export_zip(State(st): State<AppState>, user: User, Query(q): Query<ListQ>) -> R<Response> {
    let s = load_settings(&st, user.id).await?;
    let mut qb = QueryBuilder::new(format!("SELECT p.id, p.stored_name, p.original_name, p.ext, u.username, a.name{PHOTO_FROM}"));
    push_filters(&mut qb, &user, &q);
    push_order(&mut qb, &q, &s.sort);
    let rows: Vec<(i32, String, String, String, String, Option<String>)> = qb.build_query_as().fetch_all(&st.db).await?;
    if rows.is_empty() {
        return Err(bad("Nothing to export"));
    }
    let zip_name = match q.album {
        Some(_) => rows[0].5.clone().map(|n| safe_name(&n)).unwrap_or_else(|| "album".into()),
        None => format!("photos-{}", Utc::now().format("%Y%m%d-%H%M")),
    };
    let tmp_dir = st.dir.join(".tmp");
    tokio::fs::create_dir_all(&tmp_dir).await?;
    let tmp = tmp_dir.join(format!("{}.zip", hex::encode(rand::random::<[u8; 12]>())));
    let (dir, tmp2, multi_owner) = (st.dir.clone(), tmp.clone(), user.is_admin && q.album.is_none());

    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        use std::collections::HashSet;
        let mut zw = zip::ZipWriter::new(std::fs::File::create(&tmp2)?);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .large_file(true);
        let mut used = HashSet::new();
        for (id, stored, orig, ext, owner, _) in rows {
            let mut name = safe_name(&download_name(&orig, &ext));
            if multi_owner {
                name = format!("{}/{name}", safe_name(&owner));
            }
            if !used.insert(name.clone()) {
                let p = std::path::Path::new(&name);
                let stem = p.with_extension("").to_string_lossy().to_string();
                let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
                name = format!("{stem} ({id}){ext}");
                used.insert(name.clone());
            }
            let Ok(mut f) = std::fs::File::open(dir.join(&stored)) else { continue };
            zw.start_file(name, opts)?;
            std::io::copy(&mut f, &mut zw)?;
        }
        zw.finish()?;
        Ok(())
    })
    .await?;
    if let Err(e) = res {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e.into());
    }
    let file = tokio::fs::File::open(&tmp).await?;
    let len = file.metadata().await?.len();
    let _ = tokio::fs::remove_file(&tmp).await; // unlinked; open handle keeps data readable
    let body = axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file));
    let disp = format!("attachment; filename=\"{}.zip\"", zip_name.replace('"', ""));
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (header::CONTENT_LENGTH, len.to_string()),
            (header::CONTENT_DISPOSITION, disp),
        ],
        body,
    )
        .into_response())
}

async fn fetch_photo(st: &AppState, user: &User, id: i32) -> R<Photo> {
    let mut qb = QueryBuilder::new(PHOTO_SELECT);
    qb.push(" AND p.id = ").push_bind(id);
    if !user.is_admin {
        qb.push(" AND p.owner_id = ").push_bind(user.id);
    }
    qb.build_query_as::<Photo>().fetch_optional(&st.db).await?.ok_or_else(not_found)
}

async fn get_photo(State(st): State<AppState>, user: User, Path(id): Path<i32>) -> R<Json<Photo>> {
    Ok(Json(fetch_photo(&st, &user, id).await?))
}

#[derive(Deserialize)]
struct UpdatePhoto {
    title: Option<String>,
    description: Option<String>,
    tags: Option<Vec<String>>,
    /// 0 = remove from album
    album_id: Option<i32>,
    favorite: Option<bool>,
}

async fn update_photo(State(st): State<AppState>, user: User, Path(id): Path<i32>, Json(b): Json<UpdatePhoto>) -> R<Json<Photo>> {
    let p = fetch_photo(&st, &user, id).await?;
    let album = match b.album_id {
        None => p.album_id,
        Some(0) => None,
        Some(a) => {
            check_album_owner(&st, a, p.owner_id).await?;
            Some(a)
        }
    };
    let tags = b.tags.map(|t| {
        let mut v: Vec<String> = t.iter().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect();
        v.sort();
        v.dedup();
        v
    });
    sqlx::query(
        "UPDATE photos SET title = COALESCE($1, title), description = COALESCE($2, description),
         tags = COALESCE($3, tags), album_id = $4, favorite = COALESCE($5, favorite) WHERE id = $6",
    )
    .bind(b.title.map(|s| s.trim().to_string()))
    .bind(b.description)
    .bind(tags)
    .bind(album)
    .bind(b.favorite)
    .bind(id)
    .execute(&st.db)
    .await?;
    Ok(Json(fetch_photo(&st, &user, id).await?))
}

#[derive(Deserialize)]
struct MoveReq {
    ids: Vec<i32>,
    /// 0 = remove from album
    album_id: i32,
}

/// Put several photos into one album (or none). Used when the album is changed during an upload.
async fn move_to_album(State(st): State<AppState>, user: User, Json(b): Json<MoveReq>) -> R<Json<Value>> {
    let r = if b.album_id == 0 {
        sqlx::query("UPDATE photos SET album_id = NULL WHERE id = ANY($1) AND (owner_id = $2 OR $3)")
            .bind(&b.ids).bind(user.id).bind(user.is_admin)
            .execute(&st.db).await?
    } else {
        // only photos of the album's owner can go into it; non-admins only to their own albums
        let owner: Option<(i32,)> = sqlx::query_as("SELECT owner_id FROM albums WHERE id = $1 AND (owner_id = $2 OR $3)")
            .bind(b.album_id).bind(user.id).bind(user.is_admin)
            .fetch_optional(&st.db).await?;
        let (owner,) = owner.ok_or_else(|| bad("Album not found or belongs to another user"))?;
        sqlx::query("UPDATE photos SET album_id = $1 WHERE id = ANY($2) AND owner_id = $3")
            .bind(b.album_id).bind(&b.ids).bind(owner)
            .execute(&st.db).await?
    };
    Ok(Json(json!({ "updated": r.rows_affected() })))
}

#[derive(Deserialize)]
struct IdsReq {
    ids: Vec<i32>,
}

/// Delete several photos at once (selection). Users delete only their own photos; admins any.
async fn delete_photos(State(st): State<AppState>, user: User, Json(b): Json<IdsReq>) -> R<Json<Value>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "DELETE FROM photos WHERE id = ANY($1) AND (owner_id = $2 OR $3) RETURNING stored_name, sha256",
    )
    .bind(&b.ids).bind(user.id).bind(user.is_admin)
    .fetch_all(&st.db).await?;
    for (stored, hash) in &rows {
        remove_files(&st, stored, hash).await;
    }
    Ok(Json(json!({ "deleted": rows.len() })))
}

async fn remove_files(st: &AppState, stored: &str, hash: &str) {
    let _ = tokio::fs::remove_file(st.dir.join(stored)).await;
    let _ = tokio::fs::remove_file(thumb_path(&st.dir, hash)).await;
    let _ = tokio::fs::remove_file(preview_path(&st.dir, hash)).await;
}

async fn delete_photo(State(st): State<AppState>, user: User, Path(id): Path<i32>) -> R<Json<Value>> {
    let p = fetch_photo(&st, &user, id).await?;
    let (stored,): (String,) = sqlx::query_as("DELETE FROM photos WHERE id = $1 RETURNING stored_name")
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    remove_files(&st, &stored, &p.sha256).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct FileQ {
    download: Option<u8>,
}

async fn photo_file(State(st): State<AppState>, user: User, Path(id): Path<i32>, Query(fq): Query<FileQ>) -> R<Response> {
    let p = fetch_photo(&st, &user, id).await?;
    let (stored,): (String,) = sqlx::query_as("SELECT stored_name FROM photos WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    // browsers can't show HEIC: serve the JPEG preview for viewing, the original for download
    let (path, mime) = if p.mime == "image/heic" && fq.download != Some(1) {
        (preview_path(&st.dir, &p.sha256), "image/jpeg".to_string())
    } else {
        (st.dir.join(&stored), p.mime.clone())
    };
    let data = tokio::fs::read(path).await.map_err(|_| not_found())?;
    let mut resp = (
        [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=86400".into())],
        data,
    )
        .into_response();
    if fq.download == Some(1) {
        let name: String = download_name(&p.original_name, &p.ext).chars().filter(|c| !c.is_control() && *c != '"' && *c != '\\').collect();
        if let Ok(v) = format!("attachment; filename=\"{name}\"").parse() {
            resp.headers_mut().insert(header::CONTENT_DISPOSITION, v);
        }
    }
    Ok(resp)
}

async fn photo_thumb(State(st): State<AppState>, user: User, Path(id): Path<i32>) -> R<Response> {
    let p = fetch_photo(&st, &user, id).await?;
    match tokio::fs::read(thumb_path(&st.dir, &p.sha256)).await {
        Ok(data) => Ok((
            [(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=604800")],
            data,
        )
            .into_response()),
        Err(_) => photo_file(State(st), user, Path(id), Query(FileQ { download: None })).await,
    }
}

/// File name for download/export: the original name, with the stored extension added if it has none.
fn download_name(original: &str, ext: &str) -> String {
    let has_ext = std::path::Path::new(original).extension().is_some_and(|e| (1..=5).contains(&e.len()));
    if has_ext || ext.is_empty() { original.to_string() } else { format!("{original}.{ext}") }
}

/// One-time move of files stored by older versions as `<hash>.<ext>` to plain `<hash>`.
async fn migrate_storage(db: &PgPool, dir: &std::path::Path) -> anyhow::Result<()> {
    let rows: Vec<(i32, String, String)> =
        sqlx::query_as("SELECT id, sha256, stored_name FROM photos WHERE stored_name LIKE '%.%'").fetch_all(db).await?;
    if !rows.is_empty() {
        tracing::info!("Renaming {} stored files to extension-less names", rows.len());
    }
    for (id, hash, old) in rows {
        let new = format!("{}/{hash}", &hash[..2]);
        let (from, to) = (dir.join(&old), dir.join(&new));
        if from.exists() {
            tokio::fs::rename(&from, &to).await?;
        }
        if to.exists() {
            sqlx::query("UPDATE photos SET stored_name = $1 WHERE id = $2").bind(&new).bind(id).execute(db).await?;
        }
    }
    for sub in [".thumbs", ".previews"] {
        let Ok(mut rd) = tokio::fs::read_dir(dir.join(sub)).await else { continue };
        while let Some(e) = rd.next_entry().await? {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(stem) = name.strip_suffix(".jpg") {
                tokio::fs::rename(e.path(), dir.join(sub).join(stem)).await?;
            }
        }
    }
    Ok(())
}

fn thumb_path(dir: &std::path::Path, hash: &str) -> PathBuf {
    dir.join(".thumbs").join(hash)
}

struct Analyzed {
    stored_name: String,
    ext: String,
    mime: String,
    width: i32,
    height: i32,
    taken_at: Option<DateTime<Utc>>,
    make: Option<String>,
    model: Option<String>,
    exif: Value,
}

fn is_heif(data: &[u8]) -> bool {
    data.len() > 12
        && &data[4..8] == b"ftyp"
        && matches!(&data[8..12], b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis" | b"mif1" | b"msf1")
}

fn preview_path(dir: &std::path::Path, hash: &str) -> PathBuf {
    dir.join(".previews").join(hash)
}

/// Convert a HEIC/HEIF file to JPEG using libheif's `heif-convert` (orientation is applied by libheif).
fn heif_to_jpeg(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    let work = dst.with_extension("work");
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let out = work.join("out.jpg");
    let res = std::process::Command::new("heif-convert")
        .arg("-q").arg("90").arg(src).arg(&out)
        .output()
        .map_err(|e| format!("HEIC converter not available: {e}"));
    let result = res.and_then(|o| {
        // primary image is out.jpg, or out-1.jpg when the file contains several images
        let pick = [out.clone(), work.join("out-1.jpg")].into_iter().find(|p| p.exists());
        match pick {
            Some(p) => std::fs::rename(p, dst).map_err(|e| e.to_string()),
            None => Err(format!("Cannot decode HEIC: {}", String::from_utf8_lossy(&o.stderr).trim())),
        }
    });
    let _ = std::fs::remove_dir_all(&work);
    result
}

fn analyze(dir: PathBuf, hash: String, data: Vec<u8>) -> Result<Analyzed, String> {
    use image::ImageFormat as F;
    let heif = is_heif(&data);
    let fmt = if heif { None } else {
        Some(image::guess_format(&data).map_err(|_| "Unsupported file type (not an image)".to_string())?)
    };
    let (ext, mime) = match fmt {
        None => ("heic", "image/heic"),
        Some(F::Jpeg) => ("jpg", "image/jpeg"),
        Some(F::Png) => ("png", "image/png"),
        Some(F::Gif) => ("gif", "image/gif"),
        Some(F::WebP) => ("webp", "image/webp"),
        Some(F::Bmp) => ("bmp", "image/bmp"),
        Some(F::Tiff) => ("tiff", "image/tiff"),
        _ => return Err("Unsupported image format".into()),
    };

    let sub = dir.join(&hash[..2]);
    for d in [sub.clone(), dir.join(".thumbs"), dir.join(".previews")] {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let stored_name = format!("{}/{hash}", &hash[..2]); // no extension on disk
    let stored_path = dir.join(&stored_name);
    std::fs::write(&stored_path, &data).map_err(|e| e.to_string())?;
    let cleanup = |e: String| {
        let _ = std::fs::remove_file(&stored_path);
        let _ = std::fs::remove_file(preview_path(&dir, &hash));
        e
    };

    let img = match fmt {
        Some(f) => image::load_from_memory_with_format(&data, f).map_err(|e| cleanup(format!("Cannot decode image: {e}")))?,
        None => {
            let prev = preview_path(&dir, &hash);
            heif_to_jpeg(&stored_path, &prev).map_err(cleanup)?;
            std::fs::read(&prev).map_err(|e| e.to_string())
                .and_then(|b| image::load_from_memory_with_format(&b, F::Jpeg).map_err(|e| e.to_string()))
                .map_err(|e| cleanup(format!("Cannot decode HEIC preview: {e}")))?
        }
    };

    let exif = exif::Reader::new().read_from_container(&mut Cursor::new(&data)).ok();
    let field = |tag| exif.as_ref().and_then(|e| e.get_field(tag, exif::In::PRIMARY));
    let text = |tag| {
        field(tag)
            .map(|f| f.display_value().to_string().trim_matches('"').trim().to_string())
            .filter(|s| !s.is_empty())
    };
    // libheif already applies HEIF orientation; only rotate other formats
    let orientation = if heif { 1 } else { field(exif::Tag::Orientation).and_then(|f| f.value.get_uint(0)).unwrap_or(1) };
    let taken_at = text(exif::Tag::DateTimeOriginal)
        .or_else(|| text(exif::Tag::DateTime))
        .and_then(|s| parse_dt(&s));

    let img = match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    };
    let thumb = image::DynamicImage::ImageRgb8(img.thumbnail(640, 640).to_rgb8());
    thumb.save_with_format(thumb_path(&dir, &hash), F::Jpeg).map_err(|e| cleanup(e.to_string()))?;

    Ok(Analyzed {
        stored_name,
        ext: ext.into(),
        mime: mime.into(),
        width: img.width() as i32,
        height: img.height() as i32,
        taken_at,
        make: text(exif::Tag::Make),
        model: text(exif::Tag::Model),
        exif: exif_to_json(&data),
    })
}

enum Stored {
    New(i32),
    Duplicate(String),
}

async fn store_photo(st: &AppState, user: &User, album: Option<i32>, fname: &str, data: Vec<u8>) -> R<Stored> {
    let hash = hex::encode(Sha256::digest(&data));
    let dup: Option<(String,)> = sqlx::query_as("SELECT u.username FROM photos p JOIN users u ON u.id = p.owner_id WHERE p.sha256 = $1")
        .bind(&hash)
        .fetch_optional(&st.db)
        .await?;
    if let Some((owner,)) = dup {
        return Ok(Stored::Duplicate(owner));
    }
    let size = data.len() as i64;
    let a = tokio::task::spawn_blocking({
        let (dir, hash) = (st.dir.clone(), hash.clone());
        move || analyze(dir, hash, data)
    })
    .await?
    .map_err(|e| bad(&e))?;
    let title = std::path::Path::new(fname).file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let r: Option<(i32,)> = sqlx::query_as(
        "INSERT INTO photos (owner_id, album_id, sha256, original_name, stored_name, mime, size_bytes, width, height,
            title, taken_at, camera_make, camera_model, exif, ext)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (sha256) DO NOTHING RETURNING id",
    )
    .bind(user.id)
    .bind(album)
    .bind(&hash)
    .bind(fname)
    .bind(&a.stored_name)
    .bind(&a.mime)
    .bind(size)
    .bind(a.width)
    .bind(a.height)
    .bind(title)
    .bind(a.taken_at)
    .bind(a.make)
    .bind(a.model)
    .bind(a.exif)
    .bind(&a.ext)
    .fetch_optional(&st.db)
    .await?;
    Ok(match r {
        Some((id,)) => Stored::New(id),
        None => Stored::Duplicate(String::new()),
    })
}

async fn upload(State(st): State<AppState>, user: User, mut mp: Multipart) -> R<Json<Value>> {
    let mut album: Option<i32> = None;
    let (mut uploaded, mut duplicates, mut errors) = (vec![], vec![], vec![]);
    while let Some(field) = mp.next_field().await.map_err(|e| bad(&e.to_string()))? {
        match field.name().unwrap_or("") {
            "album_id" => {
                let t = field.text().await.map_err(|e| bad(&e.to_string()))?;
                album = t.trim().parse().ok().filter(|a| *a > 0);
                if let Some(a) = album {
                    check_album_owner(&st, a, user.id).await?;
                }
            }
            "files" => {
                let fname = field.file_name().unwrap_or("photo").to_string();
                let data = field.bytes().await.map_err(|e| bad(&e.to_string()))?;
                match store_photo(&st, &user, album, &fname, data.to_vec()).await {
                    Ok(Stored::New(id)) => uploaded.push(id),
                    Ok(Stored::Duplicate(owner)) => duplicates.push(json!({ "file": fname, "owner": owner })),
                    Err(e) => errors.push(json!({ "file": fname, "error": e.1 })),
                }
            }
            _ => {}
        }
    }
    Ok(Json(json!({ "uploaded": uploaded, "duplicates": duplicates, "errors": errors })))
}

async fn stats(State(st): State<AppState>, user: User) -> R<Json<Value>> {
    let (photos, bytes, favs): (i64, i64, i64) = sqlx::query_as(
        "SELECT count(*), COALESCE(sum(size_bytes),0)::BIGINT, count(*) FILTER (WHERE favorite)
         FROM photos WHERE owner_id = $1 OR $2",
    )
    .bind(user.id)
    .bind(user.is_admin)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "photos": photos, "bytes": bytes, "favorites": favs })))
}

// ---------- admin statistics ----------
fn disk_usage(dir: &std::path::Path) -> Option<(i64, i64)> {
    let o = std::process::Command::new("df").arg("-P").arg("-B1").arg(dir).output().ok()?;
    let out = String::from_utf8_lossy(&o.stdout);
    let cols: Vec<&str> = out.lines().nth(1)?.split_whitespace().collect();
    Some((cols.get(1)?.parse().ok()?, cols.get(3)?.parse().ok()?))
}

async fn admin_stats(State(st): State<AppState>, user: User) -> R<Json<Value>> {
    require_admin(&user)?;
    let db = &st.db;
    let (photos, bytes, favs, with_gps, with_exif): (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT count(*), COALESCE(sum(size_bytes),0)::BIGINT, count(*) FILTER (WHERE favorite),
                count(*) FILTER (WHERE exif ? 'GPSLatitude'), count(*) FILTER (WHERE exif IS NOT NULL AND exif <> '{}')
         FROM photos").fetch_one(db).await?;
    let (users,): (i64,) = sqlx::query_as("SELECT count(*) FROM users").fetch_one(db).await?;
    let (albums,): (i64,) = sqlx::query_as("SELECT count(*) FROM albums").fetch_one(db).await?;
    let (tagged,): (i64,) = sqlx::query_as("SELECT count(*) FROM photos WHERE cardinality(tags) > 0").fetch_one(db).await?;

    let per_user: Vec<(String, bool, i64, i64, i64, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT u.username, u.is_admin, count(p.id), COALESCE(sum(p.size_bytes),0)::BIGINT,
                (SELECT count(*) FROM albums a WHERE a.owner_id = u.id), max(p.uploaded_at)
         FROM users u LEFT JOIN photos p ON p.owner_id = u.id GROUP BY u.id ORDER BY 3 DESC, u.username").fetch_all(db).await?;
    let monthly: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT to_char(m, 'YYYY-MM'), count(p.id), COALESCE(sum(p.size_bytes),0)::BIGINT
         FROM generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') m
         LEFT JOIN photos p ON date_trunc('month', p.uploaded_at) = m GROUP BY m ORDER BY m").fetch_all(db).await?;
    let formats: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT mime, count(*), sum(size_bytes)::BIGINT FROM photos GROUP BY mime ORDER BY 2 DESC").fetch_all(db).await?;
    let cameras: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(NULLIF(trim(concat_ws(' ', camera_make, camera_model)), ''), 'Unknown'), count(*)
         FROM photos GROUP BY 1 ORDER BY 2 DESC LIMIT 10").fetch_all(db).await?;
    let years: Vec<(Option<i32>, i64)> = sqlx::query_as(
        "SELECT extract(year FROM taken_at)::INT, count(*) FROM photos GROUP BY 1 ORDER BY 1 DESC NULLS LAST").fetch_all(db).await?;
    let tags: Vec<(String, i64)> = sqlx::query_as(
        "SELECT t, count(*) FROM photos, unnest(tags) t GROUP BY t ORDER BY 2 DESC, t LIMIT 15").fetch_all(db).await?;
    let largest: Vec<(i32, String, String, i64)> = sqlx::query_as(
        "SELECT p.id, COALESCE(NULLIF(p.title,''), p.original_name), u.username, p.size_bytes
         FROM photos p JOIN users u ON u.id = p.owner_id ORDER BY p.size_bytes DESC LIMIT 5").fetch_all(db).await?;

    let disk = {
        let dir = st.dir.clone();
        tokio::task::spawn_blocking(move || disk_usage(&dir)).await.ok().flatten()
    };
    Ok(Json(json!({
        "totals": { "photos": photos, "bytes": bytes, "favorites": favs, "users": users, "albums": albums,
                    "with_gps": with_gps, "with_exif": with_exif, "tagged": tagged,
                    "avg_bytes": if photos > 0 { bytes / photos } else { 0 } },
        "disk": disk.map(|(t, f)| json!({ "total": t, "free": f })),
        "per_user": per_user.into_iter().map(|(n, a, c, b, al, l)| json!({"username": n, "is_admin": a, "photos": c, "bytes": b, "albums": al, "last_upload": l})).collect::<Vec<_>>(),
        "monthly": monthly.into_iter().map(|(m, c, b)| json!({"month": m, "photos": c, "bytes": b})).collect::<Vec<_>>(),
        "formats": formats.into_iter().map(|(m, c, b)| json!({"mime": m, "photos": c, "bytes": b})).collect::<Vec<_>>(),
        "cameras": cameras.into_iter().map(|(n, c)| json!({"name": n, "photos": c})).collect::<Vec<_>>(),
        "years": years.into_iter().map(|(y, c)| json!({"year": y, "photos": c})).collect::<Vec<_>>(),
        "tags": tags.into_iter().map(|(t, c)| json!({"tag": t, "photos": c})).collect::<Vec<_>>(),
        "largest": largest.into_iter().map(|(i, t, o, b)| json!({"id": i, "title": t, "owner": o, "bytes": b})).collect::<Vec<_>>(),
    })))
}

// ---------- albums ----------
#[derive(Serialize, sqlx::FromRow)]
struct Album {
    id: i32,
    owner_id: i32,
    owner: String,
    name: String,
    description: String,
    created_at: DateTime<Utc>,
    count: i64,
    cover: Option<i32>,
}

async fn check_album_owner(st: &AppState, album: i32, owner: i32) -> R<()> {
    let ok: Option<(i32,)> = sqlx::query_as("SELECT id FROM albums WHERE id = $1 AND owner_id = $2")
        .bind(album)
        .bind(owner)
        .fetch_optional(&st.db)
        .await?;
    ok.map(|_| ()).ok_or_else(|| bad("Album not found or belongs to another user"))
}

async fn list_albums(State(st): State<AppState>, user: User) -> R<Json<Vec<Album>>> {
    let rows = sqlx::query_as::<_, Album>(
        "SELECT a.id, a.owner_id, u.username AS owner, a.name, a.description, a.created_at,
            (SELECT count(*) FROM photos p WHERE p.album_id = a.id) AS count,
            (SELECT p.id FROM photos p WHERE p.album_id = a.id ORDER BY p.uploaded_at DESC LIMIT 1) AS cover
         FROM albums a JOIN users u ON u.id = a.owner_id
         WHERE a.owner_id = $1 OR $2 ORDER BY lower(a.name)",
    )
    .bind(user.id)
    .bind(user.is_admin)
    .fetch_all(&st.db)
    .await?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
struct AlbumReq {
    name: String,
    #[serde(default)]
    description: String,
}

async fn create_album(State(st): State<AppState>, user: User, Json(b): Json<AlbumReq>) -> R<Json<Value>> {
    let name = b.name.trim();
    if name.is_empty() {
        return Err(bad("Album name is required"));
    }
    let (id,): (i32,) = sqlx::query_as("INSERT INTO albums (owner_id, name, description) VALUES ($1,$2,$3) RETURNING id")
        .bind(user.id)
        .bind(name)
        .bind(b.description.trim())
        .fetch_one(&st.db)
        .await?;
    Ok(Json(json!({ "id": id })))
}

async fn update_album(State(st): State<AppState>, user: User, Path(id): Path<i32>, Json(b): Json<AlbumReq>) -> R<Json<Value>> {
    let name = b.name.trim();
    if name.is_empty() {
        return Err(bad("Album name is required"));
    }
    let r = sqlx::query("UPDATE albums SET name = $1, description = $2 WHERE id = $3 AND (owner_id = $4 OR $5)")
        .bind(name)
        .bind(b.description.trim())
        .bind(id)
        .bind(user.id)
        .bind(user.is_admin)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

async fn delete_album(State(st): State<AppState>, user: User, Path(id): Path<i32>) -> R<Json<Value>> {
    let r = sqlx::query("DELETE FROM albums WHERE id = $1 AND (owner_id = $2 OR $3)")
        .bind(id)
        .bind(user.id)
        .bind(user.is_admin)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(not_found());
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------- main ----------
async fn ensure_admin(db: &PgPool, password: &str) -> anyhow::Result<()> {
    let exists: Option<(i32,)> = sqlx::query_as("SELECT id FROM users WHERE username = 'admin'").fetch_optional(db).await?;
    if exists.is_none() {
        sqlx::query("INSERT INTO users (username, password_hash, is_admin) VALUES ('admin', $1, TRUE)")
            .bind(hash_pw(password)?)
            .execute(db)
            .await?;
        tracing::info!("Created default admin user 'admin'");
    }
    Ok(())
}

fn build_app(st: AppState) -> Router {
    let api = Router::new()
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/me", get(me))
        .route("/me/password", post(change_my_password))
        .route("/me/settings", get(get_settings).put(put_settings))
        .route("/photos/:id/exif", get(photo_exif))
        .route("/export", get(export_zip))
        .route("/users", get(list_users).post(create_user))
        .route("/users/:id", axum::routing::delete(delete_user))
        .route("/users/:id/password", post(set_user_password))
        .route("/photos", get(list_photos).post(upload))
        .route("/photos/album", post(move_to_album))
        .route("/photos/delete", post(delete_photos))
        .route("/photos/:id", get(get_photo).patch(update_photo).delete(delete_photo))
        .route("/photos/:id/file", get(photo_file))
        .route("/photos/:id/thumb", get(photo_thumb))
        .route("/stats", get(stats))
        .route("/admin/stats", get(admin_stats))
        .route("/albums", get(list_albums).post(create_album))
        .route("/albums/:id", axum::routing::patch(update_album).delete(delete_album))
        .layer(DefaultBodyLimit::max(512 * 1024 * 1024));

    Router::new()
        .nest("/api", api)
        .fallback_service(ServeDir::new("static").fallback(ServeFile::new("static/index.html")))
        .layer(tower_http::trace::TraceLayer::new_for_http())
        .with_state(st)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let db_url = std::env::var("DATABASE_URL")?;
    let dir = PathBuf::from(std::env::var("PHOTO_DIR").unwrap_or_else(|_| "/data/photos".into()));
    let bind = std::env::var("BIND").unwrap_or_else(|_| "0.0.0.0:5104".into());
    std::fs::create_dir_all(dir.join(".thumbs"))?;

    let db = PgPoolOptions::new().max_connections(10).connect(&db_url).await?;
    sqlx::migrate!("./migrations").run(&db).await?;
    migrate_storage(&db, &dir).await?;
    ensure_admin(&db, &std::env::var("ADMIN_PASSWORD").unwrap_or_else(|_| "admin".into())).await?;

    let st = AppState { db, dir };
    tokio::spawn(backfill_exif(st.clone()));
    let app = build_app(st);

    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!("Listening on {bind}");
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests;
