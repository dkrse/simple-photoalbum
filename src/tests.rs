//! Tests. Integration tests use `#[sqlx::test]`, which creates a fresh, migrated
//! database for every test (needs DATABASE_URL). Run with: `docker compose run --rm test`
use super::*;
use axum::{body::Body, http::{Method, Request}};
use http_body_util::BodyExt;
use tower::ServiceExt;

// ---------------- helpers ----------------
struct T {
    app: Router,
    dir: PathBuf,
}
impl Drop for T {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
struct Resp {
    status: StatusCode,
    headers: axum::http::HeaderMap,
    body: Vec<u8>,
}
impl Resp {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
}

async fn setup(pool: PgPool) -> T {
    ensure_admin(&pool, "admin").await.unwrap();
    let dir = std::env::temp_dir().join(format!("pa-test-{}", hex::encode(rand::random::<[u8; 8]>())));
    std::fs::create_dir_all(&dir).unwrap();
    T { app: build_app(AppState::new(pool, dir.clone())), dir }
}

fn png(seed: u8) -> Vec<u8> {
    let img = image::RgbImage::from_fn(16, 12, |x, y| image::Rgb([seed, (x * 10) as u8, (y * 10) as u8]));
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

impl T {
    async fn send(&self, req: Request<Body>) -> Resp {
        let r = self.app.clone().oneshot(req).await.unwrap();
        let (status, headers) = (r.status(), r.headers().clone());
        let body = r.into_body().collect().await.unwrap().to_bytes().to_vec();
        Resp { status, headers, body }
    }
    async fn call(&self, m: Method, uri: &str, cookie: Option<&str>, body: Option<Value>) -> Resp {
        let mut b = Request::builder().method(m).uri(uri);
        if let Some(c) = cookie {
            b = b.header(header::COOKIE, c);
        }
        let req = match body {
            Some(v) => b.header(header::CONTENT_TYPE, "application/json").body(Body::from(v.to_string())).unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        self.send(req).await
    }
    async fn get(&self, uri: &str, c: &str) -> Resp {
        self.call(Method::GET, uri, Some(c), None).await
    }
    async fn post(&self, uri: &str, c: &str, v: Value) -> Resp {
        self.call(Method::POST, uri, Some(c), Some(v)).await
    }
    async fn login(&self, u: &str, p: &str) -> String {
        let r = self.call(Method::POST, "/api/login", None, Some(json!({"username": u, "password": p}))).await;
        assert_eq!(r.status, StatusCode::OK, "login {u}");
        let sc = r.headers.get(header::SET_COOKIE).unwrap().to_str().unwrap();
        sc.split(';').next().unwrap().to_string()
    }
    async fn admin(&self) -> String {
        self.login("admin", "admin").await
    }
    /// creates a user via the admin API and returns its session cookie
    async fn user(&self, name: &str) -> String {
        let a = self.admin().await;
        let r = self.post("/api/users", &a, json!({"username": name, "password": "secret1"})).await;
        assert_eq!(r.status, StatusCode::OK);
        self.login(name, "secret1").await
    }
    async fn upload(&self, c: &str, files: &[(&str, Vec<u8>)], album: Option<i32>) -> Value {
        let r = self.upload_raw(c, files, album).await;
        assert_eq!(r.status, StatusCode::OK);
        r.json()
    }
    async fn upload_raw(&self, c: &str, files: &[(&str, Vec<u8>)], album: Option<i32>) -> Resp {
        let boundary = "XBOUNDARY1234";
        let mut body = Vec::new();
        if let Some(a) = album {
            body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"album_id\"\r\n\r\n{a}\r\n").as_bytes());
        }
        for (n, d) in files {
            body.extend(
                format!("--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{n}\"\r\nContent-Type: application/octet-stream\r\n\r\n")
                    .as_bytes(),
            );
            body.extend(d);
            body.extend(b"\r\n");
        }
        body.extend(format!("--{boundary}--\r\n").as_bytes());
        let req = Request::post("/api/photos")
            .header(header::COOKIE, c)
            .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
            .body(Body::from(body))
            .unwrap();
        self.send(req).await
    }
    async fn upload_one(&self, c: &str, name: &str, seed: u8) -> i64 {
        self.upload(c, &[(name, png(seed))], None).await["uploaded"][0].as_i64().expect("uploaded")
    }
}

// ---------------- unit tests ----------------
#[test]
fn parses_exif_dates() {
    for s in ["2024-07-15 10:20:30", "2024:07:15 10:20:30", "2024.07.15 10:20:30", "2024/07/15 10:20:30"] {
        assert_eq!(parse_dt(s).unwrap().to_rfc3339(), "2024-07-15T10:20:30+00:00", "{s}");
    }
    assert!(parse_dt("not a date").is_none());
}

#[test]
fn detects_heif() {
    let mut h = vec![0, 0, 0, 24];
    h.extend(b"ftypheic");
    h.extend([0; 8]);
    assert!(is_heif(&h));
    assert!(!is_heif(&png(1)));
    assert!(!is_heif(b"short"));
}

#[test]
fn sanitizes_zip_names() {
    assert_eq!(safe_name("a/b\\c:d.jpg"), "a_b_c_d.jpg");
    assert_eq!(safe_name("..hidden"), "hidden");
    assert_eq!(safe_name("   "), "photo");
}

#[test]
fn hashes_and_verifies_passwords() {
    let h = hash_pw("pass").unwrap();
    assert!(verify_pw("pass", &h));
    assert!(!verify_pw("nope", &h));
    assert!(!verify_pw("pass", "garbage"));
}

#[test]
fn exif_of_plain_png_is_empty() {
    assert_eq!(exif_to_json(&png(3)), json!({}));
}

// ---------------- auth & users ----------------
#[sqlx::test(migrations = "./migrations")]
async fn requires_login(pool: PgPool) {
    let t = setup(pool).await;
    assert_eq!(t.call(Method::GET, "/api/me", None, None).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(t.call(Method::GET, "/api/photos", None, None).await.status, StatusCode::UNAUTHORIZED);
    let bad = t.call(Method::POST, "/api/login", None, Some(json!({"username": "admin", "password": "x"}))).await;
    assert_eq!(bad.status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn default_admin_and_logout(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let me = t.get("/api/me", &c).await.json();
    assert_eq!(me["username"], "admin");
    assert_eq!(me["is_admin"], true);
    assert_eq!(me["settings"]["sort"], "added");
    t.call(Method::POST, "/api/logout", Some(&c), None).await;
    assert_eq!(t.get("/api/me", &c).await.status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn admin_manages_users(pool: PgPool) {
    let t = setup(pool).await;
    let a = t.admin().await;
    let u = t.user("bob").await;
    // duplicates and non-admins are rejected
    assert_eq!(t.post("/api/users", &a, json!({"username": "bob", "password": "xxxx"})).await.status, StatusCode::CONFLICT);
    assert_eq!(t.get("/api/users", &u).await.status, StatusCode::FORBIDDEN);
    assert_eq!(t.post("/api/users", &u, json!({"username": "eve", "password": "xxxx"})).await.status, StatusCode::FORBIDDEN);
    let users = t.get("/api/users", &a).await.json();
    let bob_id = users.as_array().unwrap().iter().find(|x| x["username"] == "bob").unwrap()["id"].as_i64().unwrap();
    // admin resets password -> old sessions invalidated, new password works
    assert_eq!(t.post(&format!("/api/users/{bob_id}/password"), &a, json!({"new": "newpw1"})).await.status, StatusCode::OK);
    assert_eq!(t.get("/api/me", &u).await.status, StatusCode::UNAUTHORIZED);
    t.login("bob", "newpw1").await;
    // admin can't delete himself, can delete bob
    let me_id = t.get("/api/me", &a).await.json()["id"].as_i64().unwrap();
    assert_eq!(t.call(Method::DELETE, &format!("/api/users/{me_id}"), Some(&a), None).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(t.call(Method::DELETE, &format!("/api/users/{bob_id}"), Some(&a), None).await.status, StatusCode::OK);
}

#[sqlx::test(migrations = "./migrations")]
async fn user_changes_own_password(pool: PgPool) {
    let t = setup(pool).await;
    let u = t.user("ann").await;
    let wrong = t.post("/api/me/password", &u, json!({"current": "bad", "new": "abcd"})).await;
    assert_eq!(wrong.status, StatusCode::BAD_REQUEST);
    let short = t.post("/api/me/password", &u, json!({"current": "secret1", "new": "ab"})).await;
    assert_eq!(short.status, StatusCode::BAD_REQUEST);
    assert_eq!(t.post("/api/me/password", &u, json!({"current": "secret1", "new": "abcd"})).await.status, StatusCode::OK);
    t.login("ann", "abcd").await;
}

// ---------------- settings ----------------
#[sqlx::test(migrations = "./migrations")]
async fn settings_roundtrip_and_validation(pool: PgPool) {
    let t = setup(pool).await;
    let u = t.user("sam").await;
    let ok = json!({"sort": "random", "page_size": 24, "paging": "pages", "accent": "teal",
                    "slideshow_effect": "kenburns", "slideshow_interval": 8, "slideshow_progress": false});
    assert_eq!(t.call(Method::PUT, "/api/me/settings", Some(&u), Some(ok.clone())).await.status, StatusCode::OK);
    assert_eq!(t.get("/api/me/settings", &u).await.json(), ok);
    for bad in [
        json!({"sort": "nope", "page_size": 24, "paging": "pages", "accent": "teal"}),
        json!({"sort": "added", "page_size": 0, "paging": "pages", "accent": "teal"}),
        json!({"sort": "added", "page_size": 24, "paging": "x", "accent": "teal"}),
        json!({"sort": "added", "page_size": 24, "paging": "pages", "accent": "#ff0000"}),
        json!({"sort": "added", "page_size": 24, "paging": "pages", "accent": "teal", "slideshow_effect": "spin"}),
        json!({"sort": "added", "page_size": 24, "paging": "pages", "accent": "teal", "slideshow_interval": 0}),
        json!({"sort": "added", "page_size": 24, "paging": "pages", "accent": "teal", "slideshow_interval": 121}),
    ] {
        assert_eq!(t.call(Method::PUT, "/api/me/settings", Some(&u), Some(bad)).await.status, StatusCode::BAD_REQUEST);
    }
}

// ---------------- photos ----------------
#[sqlx::test(migrations = "./migrations")]
async fn upload_dedup_and_files(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let r = t.upload(&c, &[("a.png", png(1)), ("a-copy.png", png(1)), ("notes.txt", b"hello".to_vec())], None).await;
    assert_eq!(r["uploaded"].as_array().unwrap().len(), 1);
    assert_eq!(r["duplicates"][0]["file"], "a-copy.png");
    assert_eq!(r["errors"][0]["file"], "notes.txt");
    let id = r["uploaded"][0].as_i64().unwrap();

    let p = t.get(&format!("/api/photos/{id}"), &c).await.json();
    assert_eq!(p["title"], "a");
    assert_eq!(p["width"], 16);
    assert_eq!(p["mime"], "image/png");
    let hash = p["sha256"].as_str().unwrap().to_string();
    assert!(t.dir.join(&hash[..2]).join(&hash).exists());
    assert!(thumb_path(&t.dir, &hash).exists());

    let f = t.get(&format!("/api/photos/{id}/file?download=1"), &c).await;
    assert_eq!(f.body, png(1));
    assert!(f.headers[header::CONTENT_DISPOSITION].to_str().unwrap().contains("a.png"));
    assert_eq!(t.get(&format!("/api/photos/{id}/thumb"), &c).await.headers[header::CONTENT_TYPE], "image/jpeg");

    // a second user also cannot upload the same picture
    let u = t.user("bob").await;
    assert_eq!(t.upload(&u, &[("same.png", png(1))], None).await["duplicates"][0]["owner"], "admin");

    // delete removes db row and files
    assert_eq!(t.call(Method::DELETE, &format!("/api/photos/{id}"), Some(&c), None).await.status, StatusCode::OK);
    assert!(!thumb_path(&t.dir, &hash).exists());
    assert_eq!(t.get(&format!("/api/photos/{id}"), &c).await.status, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn users_see_only_own_photos_admin_sees_all(pool: PgPool) {
    let t = setup(pool).await;
    let (a, b, admin) = (t.user("alice").await, t.user("bob").await, t.admin().await);
    let pa = t.upload_one(&a, "alice.png", 10).await;
    t.upload_one(&b, "bob.png", 20).await;

    assert_eq!(t.get("/api/photos", &a).await.json()["total"], 1);
    assert_eq!(t.get("/api/photos", &admin).await.json()["total"], 2);
    for path in ["", "/file", "/thumb", "/exif"] {
        assert_eq!(t.get(&format!("/api/photos/{pa}{path}"), &b).await.status, StatusCode::NOT_FOUND, "{path}");
    }
    let patch = t.call(Method::PATCH, &format!("/api/photos/{pa}"), Some(&b), Some(json!({"title": "x"}))).await;
    assert_eq!(patch.status, StatusCode::NOT_FOUND);
    assert_eq!(t.call(Method::DELETE, &format!("/api/photos/{pa}"), Some(&b), None).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.get(&format!("/api/photos/{pa}"), &admin).await.status, StatusCode::OK);
}

#[sqlx::test(migrations = "./migrations")]
async fn edit_and_search_metadata(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "IMG_0001.png", 1).await;
    t.upload_one(&c, "other.png", 2).await;
    let r = t
        .call(Method::PATCH, &format!("/api/photos/{id}"), Some(&c),
              Some(json!({"title": "Sunset at the lake", "description": "Golden hour", "tags": [" Beach ", "beach", "Summer"], "favorite": true})))
        .await
        .json();
    assert_eq!(r["tags"], json!(["beach", "summer"]));
    assert_eq!(r["favorite"], true);

    for (q, n) in [("sunset", 1), ("golden hour", 1), ("summer", 1), ("IMG_0001", 1), ("png", 2), ("zzz", 0), ("100%", 0)] {
        assert_eq!(t.get(&format!("/api/photos?q={}", q.replace(' ', "+").replace('%', "%25")), &c).await.json()["total"], n, "{q}");
    }
    assert_eq!(t.get("/api/photos?favorite=true", &c).await.json()["total"], 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn exif_is_stored_and_searchable(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "e.png", 5).await;
    // simulate EXIF that came from a camera
    sqlx::query("UPDATE photos SET exif = '{\"LensModel\": \"Super Zoom 70-200\"}' WHERE id = $1").bind(id as i32).execute(&pool).await.unwrap();
    assert_eq!(t.get(&format!("/api/photos/{id}/exif"), &c).await.json()["LensModel"], "Super Zoom 70-200");
    assert_eq!(t.get("/api/photos?q=70-200", &c).await.json()["total"], 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn pagination_and_sorting(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    for i in 0..5u8 {
        t.upload_one(&c, &format!("p{i}.png"), 100 + i).await;
    }
    let p0 = t.get("/api/photos?page_size=2&page=0", &c).await.json();
    assert_eq!((p0["total"].as_i64(), p0["pages"].as_i64(), p0["has_more"].as_bool()), (Some(5), Some(3), Some(true)));
    let p2 = t.get("/api/photos?page_size=2&page=2", &c).await.json();
    assert_eq!(p2["photos"].as_array().unwrap().len(), 1);
    assert_eq!(p2["has_more"], false);

    let titles = |v: &Value| v["photos"].as_array().unwrap().iter().map(|p| p["title"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(titles(&t.get("/api/photos?sort=name", &c).await.json()), ["p0", "p1", "p2", "p3", "p4"]);

    // random order is stable for one seed and pages don't overlap
    let r1 = titles(&t.get("/api/photos?sort=random&seed=abc", &c).await.json());
    assert_eq!(r1, titles(&t.get("/api/photos?sort=random&seed=abc", &c).await.json()));
    let mut all: Vec<String> = Vec::new();
    for page in 0..3 {
        all.extend(titles(&t.get(&format!("/api/photos?sort=random&seed=abc&page_size=2&page={page}"), &c).await.json()));
    }
    assert_eq!(all, r1);

    // the user's default page size is used when none is given
    t.call(Method::PUT, "/api/me/settings", Some(&c), Some(json!({"sort": "added", "page_size": 3, "paging": "pages", "accent": "violet"}))).await;
    assert_eq!(t.get("/api/photos", &c).await.json()["photos"].as_array().unwrap().len(), 3);
}

// ---------------- albums & export ----------------
#[sqlx::test(migrations = "./migrations")]
async fn albums_and_zip_export(pool: PgPool) {
    let t = setup(pool).await;
    let u = t.user("kate").await;
    let other = t.user("mike").await;
    let album = t.post("/api/albums", &u, json!({"name": "Trip"})).await.json()["id"].as_i64().unwrap() as i32;
    let r = t.upload(&u, &[("one.png", png(31)), ("two.png", png(32))], Some(album)).await;
    assert_eq!(r["uploaded"].as_array().unwrap().len(), 2);
    t.upload_one(&u, "loose.png", 33).await;

    // another user can't upload into kate's album or see it
    assert_eq!(t.upload_raw(&other, &[("x.png", png(40))], Some(album)).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(t.get("/api/photos", &other).await.json()["total"], 0);
    assert!(t.get("/api/albums", &other).await.json().as_array().unwrap().is_empty());

    let albums = t.get("/api/albums", &u).await.json();
    assert_eq!(albums[0]["count"], 2);
    assert_eq!(t.get(&format!("/api/photos?album={album}"), &u).await.json()["total"], 2);

    let zip = t.get(&format!("/api/export?album={album}"), &u).await;
    assert_eq!(zip.status, StatusCode::OK);
    assert_eq!(zip.headers[header::CONTENT_TYPE], "application/zip");
    assert!(zip.headers[header::CONTENT_DISPOSITION].to_str().unwrap().contains("Trip.zip"));
    let mut arch = zip::ZipArchive::new(Cursor::new(zip.body)).unwrap();
    let mut names: Vec<String> = arch.file_names().map(String::from).collect();
    names.sort();
    assert_eq!(names, ["one.png", "two.png"]);
    let mut buf = Vec::new();
    std::io::Read::read_to_end(&mut arch.by_name("one.png").unwrap(), &mut buf).unwrap();
    assert_eq!(buf, png(31));

    // export of selected ids / everything
    let all = t.get("/api/export", &u).await;
    assert_eq!(zip::ZipArchive::new(Cursor::new(all.body)).unwrap().len(), 3);
    assert_eq!(t.get("/api/export", &other).await.status, StatusCode::BAD_REQUEST); // nothing to export

    // deleting the album keeps the photos
    assert_eq!(t.call(Method::DELETE, &format!("/api/albums/{album}"), Some(&u), None).await.status, StatusCode::OK);
    assert_eq!(t.get("/api/photos", &u).await.json()["total"], 3);
}

#[sqlx::test(migrations = "./migrations")]
async fn admin_statistics_are_admin_only(pool: PgPool) {
    let t = setup(pool).await;
    let u = t.user("joe").await;
    t.upload_one(&u, "s.png", 77).await;
    assert_eq!(t.get("/api/admin/stats", &u).await.status, StatusCode::FORBIDDEN);
    let s = t.get("/api/admin/stats", &t.admin().await).await.json();
    assert_eq!(s["totals"]["photos"], 1);
    assert_eq!(s["totals"]["users"], 2);
    assert_eq!(s["formats"][0]["mime"], "image/png");
    assert_eq!(s["monthly"].as_array().unwrap().len(), 12);
}

// ---------------- EXIF / HEIC ----------------
/// JPEG (16x12) with a real EXIF block: Make, Model, DateTimeOriginal, Orientation.
fn jpeg_with_exif(seed: u8, orientation: u16) -> Vec<u8> {
    use exif::{experimental::Writer, Field, In, Tag, Value as EV};
    let img = image::RgbImage::from_fn(16, 12, |x, y| image::Rgb([seed, (x * 15) as u8, (y * 20) as u8]));
    let mut jpg = Cursor::new(Vec::new());
    img.write_to(&mut jpg, image::ImageFormat::Jpeg).unwrap();
    let jpg = jpg.into_inner();

    let ascii = |t, s: &str| Field { tag: t, ifd_num: In::PRIMARY, value: EV::Ascii(vec![s.as_bytes().to_vec()]) };
    let fields = [
        ascii(Tag::Make, "TestCam"),
        ascii(Tag::Model, "X100"),
        ascii(Tag::DateTimeOriginal, "2024:07:15 10:20:30"),
        ascii(Tag::LensModel, "Lens 35mm f/1.4"),
        Field { tag: Tag::Orientation, ifd_num: In::PRIMARY, value: EV::Short(vec![orientation]) },
    ];
    let mut w = Writer::new();
    for f in &fields {
        w.push_field(f);
    }
    let mut tiff = Cursor::new(Vec::new());
    w.write(&mut tiff, false).unwrap();
    let tiff = tiff.into_inner();

    let len = (2 + 6 + tiff.len()) as u16;
    let mut out = vec![0xFF, 0xD8, 0xFF, 0xE1];
    out.extend(len.to_be_bytes());
    out.extend(b"Exif\0\0");
    out.extend(tiff);
    out.extend(&jpg[2..]);
    out
}

#[test]
fn exif_to_json_reads_camera_fields() {
    let e = exif_to_json(&jpeg_with_exif(1, 1));
    assert_eq!(e["Make"], "TestCam");
    assert_eq!(e["Model"], "X100");
    assert_eq!(e["LensModel"], "Lens 35mm f/1.4");
    assert!(e["DateTimeOriginal"].as_str().unwrap().starts_with("2024-07-15"));
}

#[sqlx::test(migrations = "./migrations")]
async fn jpeg_exif_is_extracted_and_orientation_applied(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let id = t.upload(&c, &[("cam.jpg", jpeg_with_exif(9, 6))], None).await["uploaded"][0].as_i64().unwrap();
    let p = t.get(&format!("/api/photos/{id}"), &c).await.json();
    assert_eq!(p["mime"], "image/jpeg");
    assert_eq!(p["camera_make"], "TestCam");
    assert_eq!(p["camera_model"], "X100");
    assert_eq!(p["taken_at"], "2024-07-15T10:20:30Z");
    // orientation 6 = rotated 90°, so 16x12 becomes 12x16
    assert_eq!((p["width"].as_i64(), p["height"].as_i64()), (Some(12), Some(16)));
    let thumb = t.get(&format!("/api/photos/{id}/thumb"), &c).await.body;
    let th = image::load_from_memory(&thumb).unwrap();
    assert!(th.height() > th.width());

    assert_eq!(t.get(&format!("/api/photos/{id}/exif"), &c).await.json()["LensModel"], "Lens 35mm f/1.4");
    for q in ["TestCam", "35mm", "2024-07-15"] {
        assert_eq!(t.get(&format!("/api/photos?q={q}"), &c).await.json()["total"], 1, "{q}");
    }
    let taken = t.get("/api/photos?sort=taken", &c).await;
    assert_eq!(taken.status, StatusCode::OK);
}

#[sqlx::test(migrations = "./migrations")]
async fn backfill_restores_missing_exif_and_date(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let c = t.admin().await;
    let id = t.upload(&c, &[("old.jpg", jpeg_with_exif(3, 1))], None).await["uploaded"][0].as_i64().unwrap() as i32;
    // simulate a photo imported by an older version
    sqlx::query("UPDATE photos SET exif = NULL, taken_at = NULL WHERE id = $1").bind(id).execute(&pool).await.unwrap();
    backfill_exif(AppState::new(pool.clone(), t.dir.clone())).await;
    let (exif, taken): (Option<Value>, Option<DateTime<Utc>>) =
        sqlx::query_as("SELECT exif, taken_at FROM photos WHERE id = $1").bind(id).fetch_one(&pool).await.unwrap();
    assert_eq!(exif.unwrap()["Make"], "TestCam");
    assert_eq!(taken.unwrap().to_rfc3339(), "2024-07-15T10:20:30+00:00");
}

#[sqlx::test(migrations = "./migrations")]
async fn heic_upload_preview_and_original(pool: PgPool) {
    // needs libheif's heif-enc/heif-convert (installed in the test container)
    if std::process::Command::new("heif-enc").arg("--version").output().is_err() {
        eprintln!("skipping: heif-enc not installed");
        return;
    }
    let t = setup(pool).await;
    let src = t.dir.join("src.png");
    let dst = t.dir.join("src.heic");
    image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([200, (x * 3) as u8, (y * 5) as u8])).save(&src).unwrap();
    let o = std::process::Command::new("heif-enc").arg("-o").arg(&dst).arg(&src).output().unwrap();
    assert!(dst.exists(), "heif-enc failed: {}", String::from_utf8_lossy(&o.stderr));
    let heic = std::fs::read(&dst).unwrap();
    assert!(is_heif(&heic));

    let c = t.admin().await;
    let id = t.upload(&c, &[("IMG_0042.HEIC", heic.clone())], None).await["uploaded"][0].as_i64().unwrap();
    let p = t.get(&format!("/api/photos/{id}"), &c).await.json();
    assert_eq!(p["mime"], "image/heic");
    assert_eq!((p["width"].as_i64(), p["height"].as_i64()), (Some(64), Some(48)));
    let hash = p["sha256"].as_str().unwrap().to_string();
    assert!(preview_path(&t.dir, &hash).exists());
    assert_eq!(p["ext"], "heic");
    for f in stored_files(&t.dir) {
        assert!(!f.file_name().unwrap().to_string_lossy().contains('.'), "{f:?}");
    }
    let dl_name = t.get(&format!("/api/photos/{id}/file?download=1"), &c).await;
    assert!(dl_name.headers[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment; filename=\"IMG_0042.HEIC\""));

    let view = t.get(&format!("/api/photos/{id}/file"), &c).await;
    assert_eq!(view.headers[header::CONTENT_TYPE], "image/jpeg");
    assert!(image::load_from_memory(&view.body).is_ok());
    let dl = t.get(&format!("/api/photos/{id}/file?download=1"), &c).await;
    assert_eq!(dl.headers[header::CONTENT_TYPE], "image/heic");
    assert_eq!(dl.body, heic);

    t.call(Method::DELETE, &format!("/api/photos/{id}"), Some(&c), None).await;
    assert!(!preview_path(&t.dir, &hash).exists());
}

#[sqlx::test(migrations = "./migrations")]
async fn broken_heic_is_rejected_and_cleaned_up(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let mut fake = vec![0, 0, 0, 24];
    fake.extend(b"ftypheic");
    fake.extend([0u8; 64]);
    let r = t.upload(&c, &[("broken.heic", fake)], None).await;
    assert_eq!(r["errors"][0]["file"], "broken.heic");
    assert_eq!(t.get("/api/photos", &c).await.json()["total"], 0);
    // no orphaned originals left behind
    let leftovers = std::fs::read_dir(&t.dir).unwrap().flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .flat_map(|e| std::fs::read_dir(e.path()).into_iter().flatten().flatten())
        .count();
    assert_eq!(leftovers, 0);
}

// ---------------- sessions, misc ----------------
#[sqlx::test(migrations = "./migrations")]
async fn expired_session_is_rejected(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let c = t.admin().await;
    sqlx::query("UPDATE sessions SET expires_at = now() - interval '1 minute'").execute(&pool).await.unwrap();
    assert_eq!(t.get("/api/me", &c).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(t.get("/api/me", "session=forged").await.status, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn ensure_admin_is_idempotent(pool: PgPool) {
    ensure_admin(&pool, "admin").await.unwrap();
    ensure_admin(&pool, "other").await.unwrap(); // must not reset the password
    let t = setup(pool.clone()).await;
    t.login("admin", "admin").await;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM users").fetch_one(&pool).await.unwrap();
    assert_eq!(n, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn serves_frontend(pool: PgPool) {
    let t = setup(pool).await;
    for uri in ["/", "/some/client/route"] {
        let r = t.call(Method::GET, uri, None, None).await;
        assert_eq!(r.status, StatusCode::OK, "{uri}");
        assert!(String::from_utf8_lossy(&r.body).contains("Photoalbum"));
    }
    assert_eq!(t.call(Method::GET, "/app.js", None, None).await.status, StatusCode::OK);
}

#[test]
fn disk_usage_reports_sizes() {
    let (total, free) = disk_usage(&std::env::temp_dir()).expect("df works");
    assert!(total > 0 && free <= total);
}

#[sqlx::test(migrations = "./migrations")]
async fn user_stats_are_scoped(pool: PgPool) {
    let t = setup(pool).await;
    let (a, admin) = (t.user("amy").await, t.admin().await);
    let id = t.upload_one(&a, "x.png", 1).await;
    t.upload_one(&admin, "y.png", 2).await;
    t.call(Method::PATCH, &format!("/api/photos/{id}"), Some(&a), Some(json!({"favorite": true}))).await;
    let s = t.get("/api/stats", &a).await.json();
    assert_eq!((s["photos"].as_i64(), s["favorites"].as_i64()), (Some(1), Some(1)));
    assert_eq!(s["bytes"].as_i64(), Some(png(1).len() as i64));
    assert_eq!(t.get("/api/stats", &admin).await.json()["photos"], 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn deleting_user_removes_their_files(pool: PgPool) {
    let t = setup(pool).await;
    let (u, admin) = (t.user("gone").await, t.admin().await);
    let id = t.upload_one(&u, "bye.png", 66).await;
    let hash = t.get(&format!("/api/photos/{id}"), &admin).await.json()["sha256"].as_str().unwrap().to_string();
    assert!(thumb_path(&t.dir, &hash).exists());
    let uid = t.get("/api/users", &admin).await.json().as_array().unwrap().iter()
        .find(|x| x["username"] == "gone").unwrap()["id"].as_i64().unwrap();
    t.call(Method::DELETE, &format!("/api/users/{uid}"), Some(&admin), None).await;
    assert!(!thumb_path(&t.dir, &hash).exists());
    assert!(!t.dir.join(&hash[..2]).join(&hash).exists());
    assert_eq!(t.get("/api/photos", &admin).await.json()["total"], 0);
    assert_eq!(t.get("/api/me", &u).await.status, StatusCode::UNAUTHORIZED);
}

// ---------------- albums: edit, permissions, assignment ----------------
#[sqlx::test(migrations = "./migrations")]
async fn album_edit_permissions_and_assignment(pool: PgPool) {
    let t = setup(pool).await;
    let (u, other, admin) = (t.user("owner").await, t.user("intruder").await, t.admin().await);
    let album = t.post("/api/albums", &u, json!({"name": "Old", "description": "d"})).await.json()["id"].as_i64().unwrap();
    let other_album = t.post("/api/albums", &other, json!({"name": "Theirs"})).await.json()["id"].as_i64().unwrap();
    assert_eq!(t.post("/api/albums", &u, json!({"name": "  "})).await.status, StatusCode::BAD_REQUEST);

    // rename: owner and admin can, others can't
    let tr = &t;
    let patch = |c: &str, name: &str| {
        let (c, uri, body) = (c.to_string(), format!("/api/albums/{album}"), json!({"name": name}));
        async move { tr.call(Method::PATCH, &uri, Some(&c), Some(body)).await }
    };
    assert_eq!(patch(&other, "Hacked").await.status, StatusCode::NOT_FOUND);
    assert_eq!(patch(&u, "New name").await.status, StatusCode::OK);
    assert_eq!(patch(&admin, "By admin").await.status, StatusCode::OK);
    assert_eq!(t.get("/api/albums", &u).await.json()[0]["name"], "By admin");
    assert_eq!(t.call(Method::DELETE, &format!("/api/albums/{album}"), Some(&other), None).await.status, StatusCode::NOT_FOUND);
    // admin sees all albums
    assert_eq!(t.get("/api/albums", &admin).await.json().as_array().unwrap().len(), 2);

    // assign photo to album, cannot use someone else's album, 0 removes it
    let id = t.upload_one(&u, "a.png", 5).await;
    let ur = &u;
    let set = |a: i64| {
        let uri = format!("/api/photos/{id}");
        async move { tr.call(Method::PATCH, &uri, Some(ur), Some(json!({"album_id": a}))).await }
    };
    let r = set(album).await.json();
    assert_eq!((r["album_id"].as_i64(), r["album_name"].as_str()), (Some(album), Some("By admin")));
    assert_eq!(set(other_album).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(set(0).await.json()["album_id"], Value::Null);
    // a title-only patch keeps the album
    set(album).await;
    let r = t.call(Method::PATCH, &format!("/api/photos/{id}"), Some(&u), Some(json!({"title": "T"}))).await.json();
    assert_eq!(r["album_id"].as_i64(), Some(album));
    assert_eq!(t.get("/api/albums", &u).await.json()[0]["cover"].as_i64(), Some(id));
}

// ---------------- export variants ----------------
fn zip_names(body: Vec<u8>) -> Vec<String> {
    let arch = zip::ZipArchive::new(Cursor::new(body)).unwrap();
    let mut v: Vec<String> = arch.file_names().map(String::from).collect();
    v.sort();
    v
}

#[sqlx::test(migrations = "./migrations")]
async fn export_selection_names_and_owner_folders(pool: PgPool) {
    let t = setup(pool).await;
    let (a, b, admin) = (t.user("alice").await, t.user("bob").await, t.admin().await);
    let a1 = t.upload_one(&a, "pic.png", 1).await;
    let a2 = t.upload_one(&a, "pic.png", 2).await; // same name, different content
    let a3 = t.upload_one(&a, "other.png", 3).await;
    let b1 = t.upload_one(&b, "pic.png", 4).await;

    // selection + name collisions
    let r = t.get(&format!("/api/export?ids={a1},{a2}"), &a).await;
    assert!(r.headers[header::CONTENT_DISPOSITION].to_str().unwrap().contains("photos-"));
    let names = zip_names(r.body);
    assert_eq!(names.len(), 2);
    assert!(names.contains(&"pic.png".to_string()));
    assert!(names.iter().any(|n| n.starts_with("pic (") && n.ends_with(").png")));

    // users can't export others' photos by id
    assert_eq!(t.get(&format!("/api/export?ids={b1}"), &a).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(zip_names(t.get(&format!("/api/export?ids={a3},{b1}"), &a).await.body), ["other.png"]);

    // search filter is respected
    assert_eq!(zip_names(t.get("/api/export?q=other", &a).await.body), ["other.png"]);

    // admin export puts photos in per-owner folders
    let names = zip_names(t.get("/api/export", &admin).await.body);
    assert_eq!(names.len(), 4);
    assert!(names.contains(&"bob/pic.png".to_string()));
    assert!(names.iter().filter(|n| n.starts_with("alice/")).count() == 3);
    // temporary zip files are cleaned up
    assert_eq!(std::fs::read_dir(t.dir.join(".tmp")).unwrap().count(), 0);
}

// ---------------- extension-less storage ----------------
/// every file under the photo dir (except temp files), recursively
fn stored_files(dir: &std::path::Path) -> Vec<PathBuf> {
    let mut out = vec![];
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if e.file_name() == ".tmp" || e.file_name() == "src.png" || e.file_name() == "src.heic" {
            continue;
        }
        if p.is_dir() { out.extend(stored_files(&p)) } else { out.push(p) }
    }
    out
}

#[test]
fn download_name_adds_missing_extension() {
    assert_eq!(download_name("IMG_1.JPG", "jpg"), "IMG_1.JPG");
    assert_eq!(download_name("holiday.png", "png"), "holiday.png");
    assert_eq!(download_name("photo", "heic"), "photo.heic");
    assert_eq!(download_name("v1.2 final", "jpg"), "v1.2 final.jpg"); // " final" is not an extension
    assert_eq!(download_name("noext", ""), "noext");
}

#[sqlx::test(migrations = "./migrations")]
async fn files_are_stored_by_hash_without_extension(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let c = t.admin().await;
    let r = t.upload(&c, &[("a.png", png(1)), ("b.jpg", jpeg_with_exif(2, 1))], None).await;
    assert_eq!(r["uploaded"].as_array().unwrap().len(), 2);

    let files = stored_files(&t.dir);
    assert_eq!(files.len(), 4, "2 originals + 2 thumbnails: {files:?}");
    for f in &files {
        let name = f.file_name().unwrap().to_string_lossy();
        assert!(!name.contains('.'), "file has an extension: {f:?}");
        assert_eq!(name.len(), 64, "file is not named by its sha256: {f:?}");
    }
    // the name on disk is the content hash
    for f in files.iter().filter(|f| !f.starts_with(t.dir.join(".thumbs"))) {
        let data = std::fs::read(f).unwrap();
        assert_eq!(hex::encode(Sha256::digest(&data)), f.file_name().unwrap().to_string_lossy());
    }
    // the name and extension live in the database
    let rows: Vec<(String, String, String, String)> =
        sqlx::query_as("SELECT original_name, ext, mime, stored_name FROM photos ORDER BY original_name").fetch_all(&pool).await.unwrap();
    assert_eq!((rows[0].0.as_str(), rows[0].1.as_str(), rows[0].2.as_str()), ("a.png", "png", "image/png"));
    assert_eq!((rows[1].0.as_str(), rows[1].1.as_str(), rows[1].2.as_str()), ("b.jpg", "jpg", "image/jpeg"));
    assert!(rows.iter().all(|r| !r.3.contains('.')));
    let list = t.get("/api/photos?sort=name", &c).await.json();
    assert_eq!(list["photos"][0]["ext"], "png");
}

#[sqlx::test(migrations = "./migrations")]
async fn extension_comes_from_content_not_file_name(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    // a PNG uploaded with a wrong name and with no extension at all
    let id1 = t.upload(&c, &[("really-a-png.jpg", png(7))], None).await["uploaded"][0].as_i64().unwrap();
    let id2 = t.upload(&c, &[("scan", png(8))], None).await["uploaded"][0].as_i64().unwrap();
    for id in [id1, id2] {
        let p = t.get(&format!("/api/photos/{id}"), &c).await.json();
        assert_eq!((p["ext"].as_str(), p["mime"].as_str()), (Some("png"), Some("image/png")));
    }
    let f = t.get(&format!("/api/photos/{id1}/file"), &c).await;
    assert_eq!(f.headers[header::CONTENT_TYPE], "image/png");
    // download / export keep the original name, adding the extension only when missing
    let d = t.get(&format!("/api/photos/{id2}/file?download=1"), &c).await;
    assert!(d.headers[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment; filename=\"scan.png\""));
    let d = t.get(&format!("/api/photos/{id1}/file?download=1"), &c).await;
    assert!(d.headers[header::CONTENT_DISPOSITION].to_str().unwrap().starts_with("attachment; filename=\"really-a-png.jpg\""));
    assert_eq!(zip_names(t.get("/api/export", &c).await.body), ["admin/really-a-png.jpg", "admin/scan.png"]); // admin export: per-owner folders
}

#[sqlx::test(migrations = "./migrations")]
async fn move_photos_to_album(pool: PgPool) {
    let t = setup(pool).await;
    let (u, other, admin) = (t.user("uma").await, t.user("olaf").await, t.admin().await);
    let a1 = t.post("/api/albums", &u, json!({"name": "First"})).await.json()["id"].as_i64().unwrap();
    let a2 = t.post("/api/albums", &u, json!({"name": "Second"})).await.json()["id"].as_i64().unwrap();
    let oa = t.post("/api/albums", &other, json!({"name": "Other"})).await.json()["id"].as_i64().unwrap();
    // first files went to album 1 ...
    let r = t.upload(&u, &[("1.png", png(1)), ("2.png", png(2))], Some(a1 as i32)).await;
    let mut ids: Vec<i64> = r["uploaded"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()).collect();
    // ... then the user switched to album 2 for the rest
    ids.extend(t.upload(&u, &[("3.png", png(3))], Some(a2 as i32)).await["uploaded"].as_array().unwrap().iter().map(|v| v.as_i64().unwrap()));
    let foreign = t.upload_one(&other, "x.png", 9).await;

    let mv = |c: &str, ids: Vec<i64>, album: i64| {
        let c = c.to_string();
        let tr = &t;
        async move { tr.post("/api/photos/album", &c, json!({"ids": ids, "album_id": album})).await }
    };
    let r = mv(&u, ids.clone(), a2).await;
    assert_eq!(r.json()["updated"], 3);
    assert_eq!(t.get(&format!("/api/photos?album={a2}"), &u).await.json()["total"], 3);
    assert_eq!(t.get(&format!("/api/photos?album={a1}"), &u).await.json()["total"], 0);

    // someone else's photos are never moved; foreign albums are refused
    assert_eq!(mv(&u, vec![foreign], a2).await.json()["updated"], 0);
    assert_eq!(mv(&u, ids.clone(), oa).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(mv(&other, ids.clone(), 0).await.json()["updated"], 0);
    // admin can only put a user's photos into that user's album
    assert_eq!(mv(&admin, vec![foreign], a1).await.json()["updated"], 0);
    // 0 = no album
    assert_eq!(mv(&u, ids, 0).await.json()["updated"], 3);
    assert_eq!(t.get(&format!("/api/photos?album={a2}"), &u).await.json()["total"], 0);
}

// ---------------- bulk delete (selection) ----------------
#[sqlx::test(migrations = "./migrations")]
async fn bulk_delete_own_photos_and_files(pool: PgPool) {
    let t = setup(pool).await;
    let u = t.user("dora").await;
    let ids: Vec<i64> = vec![t.upload_one(&u, "a.png", 1).await, t.upload_one(&u, "b.png", 2).await, t.upload_one(&u, "c.png", 3).await];
    let hashes: Vec<String> = {
        let mut v = vec![];
        for id in &ids { v.push(t.get(&format!("/api/photos/{id}"), &u).await.json()["sha256"].as_str().unwrap().to_string()); }
        v
    };
    let r = t.post("/api/photos/delete", &u, json!({"ids": [ids[0], ids[2]]})).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["deleted"], 2);
    // rows and files of deleted photos are gone, the third photo is untouched
    let left = t.get("/api/photos", &u).await.json();
    assert_eq!(left["total"], 1);
    assert_eq!(left["photos"][0]["id"].as_i64(), Some(ids[1]));
    for (i, h) in hashes.iter().enumerate() {
        let exists = t.dir.join(&h[..2]).join(h).exists();
        assert_eq!(exists, i == 1, "original {i}");
        assert_eq!(thumb_path(&t.dir, h).exists(), i == 1, "thumb {i}");
    }
    // the same picture can be uploaded again after deleting it
    assert_eq!(t.upload(&u, &[("a-again.png", png(1))], None).await["uploaded"].as_array().unwrap().len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn bulk_delete_respects_ownership(pool: PgPool) {
    let t = setup(pool).await;
    let (a, b, admin) = (t.user("amos").await, t.user("bea").await, t.admin().await);
    let pa = t.upload_one(&a, "a.png", 11).await;
    let pb = t.upload_one(&b, "b.png", 12).await;
    let pb2 = t.upload_one(&b, "b2.png", 13).await;

    // a user can't delete someone else's photo; mixed selections delete only own photos
    assert_eq!(t.post("/api/photos/delete", &a, json!({"ids": [pb]})).await.json()["deleted"], 0);
    assert_eq!(t.post("/api/photos/delete", &a, json!({"ids": [pa, pb]})).await.json()["deleted"], 1);
    assert_eq!(t.get(&format!("/api/photos/{pb}"), &b).await.status, StatusCode::OK);

    // empty, unknown ids and bad input
    assert_eq!(t.post("/api/photos/delete", &b, json!({"ids": []})).await.json()["deleted"], 0);
    assert_eq!(t.post("/api/photos/delete", &b, json!({"ids": [999999]})).await.json()["deleted"], 0);
    assert!(t.post("/api/photos/delete", &b, json!({"ids": "x"})).await.status.is_client_error());
    assert_eq!(t.call(Method::POST, "/api/photos/delete", None, Some(json!({"ids": [pb]}))).await.status, StatusCode::UNAUTHORIZED);

    // admin can delete any user's photos
    assert_eq!(t.post("/api/photos/delete", &admin, json!({"ids": [pb, pb2]})).await.json()["deleted"], 2);
    assert_eq!(t.get("/api/photos", &b).await.json()["total"], 0);
    // album counts follow
    let st = t.get("/api/admin/stats", &admin).await.json();
    assert_eq!(st["totals"]["photos"], 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn slideshow_settings_defaults_and_all_effects(pool: PgPool) {
    let t = setup(pool).await;
    let u = t.user("sly").await;
    let me = t.get("/api/me", &u).await.json();
    assert_eq!(me["settings"]["slideshow_effect"], "fade");
    assert_eq!(me["settings"]["slideshow_interval"], 5);
    assert_eq!(me["settings"]["slideshow_progress"], true);
    for (effect, secs) in [("fade", 1), ("slide", 3), ("zoom", 10), ("kenburns", 60), ("none", 120)] {
        let body = json!({"sort": "added", "page_size": 60, "paging": "infinite", "accent": "violet",
                          "slideshow_effect": effect, "slideshow_interval": secs});
        assert_eq!(t.call(Method::PUT, "/api/me/settings", Some(&u), Some(body)).await.status, StatusCode::OK, "{effect}");
        let s = t.get("/api/me/settings", &u).await.json();
        assert_eq!((s["slideshow_effect"].as_str(), s["slideshow_interval"].as_i64()), (Some(effect), Some(secs)));
    }
    // older clients that don't send slideshow fields get the defaults
    let old = json!({"sort": "added", "page_size": 60, "paging": "infinite", "accent": "violet"});
    let r = t.call(Method::PUT, "/api/me/settings", Some(&u), Some(old)).await.json();
    assert_eq!((r["slideshow_effect"].as_str(), r["slideshow_progress"].as_bool()), (Some("fade"), Some(true)));
    // the progress bar can be switched off and on
    for on in [false, true] {
        let body = json!({"sort": "added", "page_size": 60, "paging": "infinite", "accent": "violet", "slideshow_progress": on});
        t.call(Method::PUT, "/api/me/settings", Some(&u), Some(body)).await;
        assert_eq!(t.get("/api/me/settings", &u).await.json()["slideshow_progress"], on);
    }
}

// ---------------- performance & stability ----------------
fn multipart_req(cookie: &str, files: &[(&str, Vec<u8>)]) -> Request<Body> {
    let boundary = "XBOUNDARY1234";
    let mut body = Vec::new();
    for (n, d) in files {
        body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{n}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
        body.extend(d);
        body.extend(b"\r\n");
    }
    body.extend(format!("--{boundary}--\r\n").as_bytes());
    Request::post("/api/photos")
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
        .body(Body::from(body))
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn health_endpoint(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let r = t.call(Method::GET, "/api/health", None, None).await;   // no login needed
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json()["status"], "ok");
    pool.close().await;   // database gone -> 503 instead of a hang or panic
    assert_eq!(t.call(Method::GET, "/api/health", None, None).await.status, StatusCode::SERVICE_UNAVAILABLE);
}

#[sqlx::test(migrations = "./migrations")]
async fn file_responses_are_cacheable_and_conditional(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "c.png", 61).await;
    let hash = t.get(&format!("/api/photos/{id}"), &c).await.json()["sha256"].as_str().unwrap().to_string();
    for (path, tag) in [("file", hash.clone()), ("thumb", format!("{hash}-thumb"))] {
        let r = t.get(&format!("/api/photos/{id}/{path}"), &c).await;
        assert_eq!(r.status, StatusCode::OK);
        assert_eq!(r.headers[header::ETAG], format!("\"{tag}\""), "{path} etag");
        assert!(r.headers[header::CACHE_CONTROL].to_str().unwrap().contains("immutable"), "{path} cache");
        assert_eq!(r.headers[header::CONTENT_LENGTH].to_str().unwrap(), r.body.len().to_string(), "{path} length");
        // revalidation: 304 without a body
        let req = Request::get(format!("/api/photos/{id}/{path}"))
            .header(header::COOKIE, &c)
            .header(header::IF_NONE_MATCH, format!("\"other\", \"{tag}\""))
            .body(Body::empty())
            .unwrap();
        let r304 = t.send(req).await;
        assert_eq!(r304.status, StatusCode::NOT_MODIFIED, "{path} 304");
        assert!(r304.body.is_empty());
    }
    // a 304 is never given to someone without access
    let u = t.user("nosy").await;
    let req = Request::get(format!("/api/photos/{id}/file")).header(header::COOKIE, &u)
        .header(header::IF_NONE_MATCH, format!("\"{hash}\"")).body(Body::empty()).unwrap();
    assert_eq!(t.send(req).await.status, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrations = "./migrations")]
async fn responses_are_compressed_except_images_and_zip(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    for i in 0..5u8 { t.upload_one(&c, &format!("z{i}.png"), 150 + i).await; }
    let get = |uri: &str| Request::get(uri).header(header::COOKIE, &c).header(header::ACCEPT_ENCODING, "gzip").body(Body::empty()).unwrap();
    let json = t.send(get("/api/photos")).await;
    assert_eq!(json.headers.get(header::CONTENT_ENCODING).map(|v| v.to_str().unwrap()), Some("gzip"), "JSON is gzipped");
    let js = t.send(get("/app.js")).await;
    assert_eq!(js.headers.get(header::CONTENT_ENCODING).map(|v| v.to_str().unwrap()), Some("gzip"), "static files are gzipped");
    let id = t.get("/api/photos", &c).await.json()["photos"][0]["id"].as_i64().unwrap();
    assert!(t.send(get(&format!("/api/photos/{id}/file"))).await.headers.get(header::CONTENT_ENCODING).is_none(), "images untouched");
    let zip = t.send(get("/api/export")).await;
    assert!(zip.headers.get(header::CONTENT_ENCODING).is_none(), "zip untouched");
    assert_eq!(zip::ZipArchive::new(Cursor::new(zip.body)).unwrap().len(), 5);
}

#[sqlx::test(migrations = "./migrations")]
async fn concurrent_uploads_all_succeed(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let mut set = tokio::task::JoinSet::new();
    for i in 0..12u8 {
        let (app, req) = (t.app.clone(), multipart_req(&c, &[(&format!("p{i}.png"), png(200 + i))]));
        set.spawn(async move { app.oneshot(req).await.unwrap().status() });
    }
    while let Some(s) = set.join_next().await { assert_eq!(s.unwrap(), StatusCode::OK); }
    assert_eq!(t.get("/api/photos", &c).await.json()["total"], 12);
}

#[sqlx::test(migrations = "./migrations")]
async fn same_photo_uploaded_concurrently_is_stored_once(pool: PgPool) {
    let t = setup(pool).await;
    let (a, b) = (t.user("racer1").await, t.user("racer2").await);
    let mut set = tokio::task::JoinSet::new();
    for (i, c) in [&a, &b, &a, &b, &a, &b].into_iter().enumerate() {
        let (app, req) = (t.app.clone(), multipart_req(c, &[(&format!("same{i}.png"), png(99))]));
        set.spawn(async move {
            let r = app.oneshot(req).await.unwrap();
            let body = r.into_body().collect().await.unwrap().to_bytes();
            serde_json::from_slice::<Value>(&body).unwrap()
        });
    }
    let (mut uploaded, mut dups) = (0, 0);
    while let Some(r) = set.join_next().await {
        let v = r.unwrap();
        uploaded += v["uploaded"].as_array().unwrap().len();
        dups += v["duplicates"].as_array().unwrap().len();
    }
    assert_eq!((uploaded, dups), (1, 5), "exactly one copy is kept");
    let admin = t.admin().await;
    let p = &t.get("/api/photos", &admin).await.json()["photos"][0];
    let hash = p["sha256"].as_str().unwrap();
    // the stored file and thumbnail are intact (no loser of the race deleted them)
    assert_eq!(std::fs::read(t.dir.join(&hash[..2]).join(hash)).unwrap(), png(99));
    assert!(thumb_path(&t.dir, hash).exists());
}

#[sqlx::test(migrations = "./migrations")]
async fn huge_page_numbers_do_not_overflow(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    t.upload_one(&c, "o.png", 7).await;
    for q in ["page=9223372036854775807", "page=-5", "page_size=99999", "page_size=0", "page_size=-3"] {
        let r = t.get(&format!("/api/photos?{q}"), &c).await;
        assert_eq!(r.status, StatusCode::OK, "{q}");
    }
    assert_eq!(t.get("/api/photos?page=9223372036854775807", &c).await.json()["photos"].as_array().unwrap().len(), 0);
    assert_eq!(t.get("/api/photos?page=-5", &c).await.json()["photos"].as_array().unwrap().len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn large_file_round_trip(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    // ~3 MB of noise: PNG barely compresses it
    let mut x: u32 = 12345;
    let img = image::RgbImage::from_fn(1000, 1000, |_, _| { x = x.wrapping_mul(1103515245).wrapping_add(12345); image::Rgb([(x >> 8) as u8, (x >> 16) as u8, (x >> 24) as u8]) });
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
    let data = buf.into_inner();
    assert!(data.len() > 2_000_000);
    let id = t.upload(&c, &[("big.png", data.clone())], None).await["uploaded"][0].as_i64().unwrap();
    let r = t.get(&format!("/api/photos/{id}/file"), &c).await;
    assert_eq!(r.headers[header::CONTENT_LENGTH].to_str().unwrap(), data.len().to_string());
    assert!(r.body == data, "streamed body equals the original");
    let th = image::load_from_memory(&t.get(&format!("/api/photos/{id}/thumb"), &c).await.body).unwrap();
    assert_eq!((th.width(), th.height()), (640, 640));
}

// ---------------- regressions found in the bug review ----------------
#[test]
fn content_disposition_handles_any_name() {
    let v = content_disposition("Été 2024 \"best\".zip");
    let s = v.to_str().unwrap();
    assert!(s.starts_with("attachment; filename=\"_t_ 2024 best.zip\""), "{s}");
    assert!(s.contains("filename*=UTF-8''%C3%89t%C3%A9%202024%20best.zip"), "{s}");
    assert!(content_disposition("a\r\nX-Evil: 1").to_str().unwrap().contains("aX-Evil"), "no header injection");
}

#[sqlx::test(migrations = "./migrations")]
async fn non_ascii_names_in_downloads_and_album_zip(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let album = t.post("/api/albums", &c, json!({"name": "Été 2024 – Ürlaub"})).await.json()["id"].as_i64().unwrap();
    let id = t.upload(&c, &[("Café.png", png(171))], Some(album as i32)).await["uploaded"][0].as_i64().unwrap();
    let d = t.get(&format!("/api/photos/{id}/file?download=1"), &c).await;
    assert_eq!(d.status, StatusCode::OK);
    assert!(d.headers[header::CONTENT_DISPOSITION].to_str().unwrap().contains("filename*=UTF-8''Caf%C3%A9.png"));
    let z = t.get(&format!("/api/export?album={album}"), &c).await;
    assert_eq!(z.status, StatusCode::OK, "export no longer fails on non-ASCII album names");
    assert!(z.headers[header::CONTENT_DISPOSITION].to_str().unwrap().contains("%C3%89t%C3%A9"));
    assert_eq!(zip_names(z.body), ["Café.png"]);
}

#[sqlx::test(migrations = "./migrations")]
async fn exif_search_matches_values_not_tag_names(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "plain.png", 181).await;
    sqlx::query(r#"UPDATE photos SET exif = '{"Make": "Foocam", "GPSLatitude": "48 deg"}' WHERE id = $1"#).bind(id as i32).execute(&pool).await.unwrap();
    assert_eq!(t.get("/api/photos?q=foocam", &c).await.json()["total"], 1, "value matches");
    assert_eq!(t.get("/api/photos?q=48+deg", &c).await.json()["total"], 1, "value matches");
    for key in ["make", "gpslatitude"] {
        assert_eq!(t.get(&format!("/api/photos?q={key}"), &c).await.json()["total"], 0, "tag name {key} must not match");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn zip_names_stay_unique_even_with_tricky_originals(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let u = t.user("zed").await;
    let r1 = t.upload_one(&u, "x.png", 191).await;
    let r2 = t.upload_one(&u, "x.png", 192).await;
    let r3 = t.upload_one(&u, "other.png", 193).await;
    // r3 is literally called like the name r2 would be renamed to; export by title: r1, r3, r2
    for (id, title, name) in [(r1, "a", "x.png".to_string()), (r3, "b", format!("x ({r2}).png")), (r2, "c", "x.png".to_string())] {
        sqlx::query("UPDATE photos SET title = $1, original_name = $2 WHERE id = $3").bind(title).bind(name).bind(id as i32).execute(&pool).await.unwrap();
    }
    let z = t.get("/api/export?sort=name", &u).await;
    assert_eq!(z.status, StatusCode::OK);
    let names = zip_names(z.body);
    assert_eq!(names.len(), 3);
    assert!(names.contains(&"x.png".to_string()) && names.contains(&format!("x ({r2}).png")) && names.contains(&format!("x ({r2}-2).png")), "{names:?}");
}

#[sqlx::test(migrations = "./migrations")]
async fn changing_own_password_signs_out_other_sessions(pool: PgPool) {
    let t = setup(pool).await;
    let here = t.user("multi").await;
    let other = t.login("multi", "secret1").await;
    assert_eq!(t.post("/api/me/password", &here, json!({"current": "secret1", "new": "fresh123"})).await.status, StatusCode::OK);
    assert_eq!(t.get("/api/me", &here).await.status, StatusCode::OK, "current session stays");
    assert_eq!(t.get("/api/me", &other).await.status, StatusCode::UNAUTHORIZED, "other session ended");
}

#[sqlx::test(migrations = "./migrations")]
async fn files_are_kept_while_another_row_uses_the_hash(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "keep.png", 201).await;
    let hash = t.get(&format!("/api/photos/{id}"), &c).await.json()["sha256"].as_str().unwrap().to_string();
    let st = AppState::new(pool.clone(), t.dir.clone());
    // e.g. a delete of an older row with this hash finishing after a re-upload: files must survive
    remove_files(&st, &format!("{}/{hash}", &hash[..2]), &hash).await;
    assert!(t.dir.join(&hash[..2]).join(&hash).exists() && thumb_path(&t.dir, &hash).exists());
    assert_eq!(t.get(&format!("/api/photos/{id}/file"), &c).await.body, png(201));
}

#[sqlx::test(migrations = "./migrations")]
async fn delete_then_reupload_same_picture_concurrently(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    for round in 0..5u8 {
        let id = t.upload_one(&c, "loop.png", 211).await;
        let (app1, app2) = (t.app.clone(), t.app.clone());
        let del = Request::post("/api/photos/delete").header(header::COOKIE, &c).header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({"ids": [id]}).to_string())).unwrap();
        let up = multipart_req(&c, &[("loop.png", png(211))]);
        let (a, b) = tokio::join!(app1.oneshot(del), app2.oneshot(up));
        assert_eq!(a.unwrap().status(), StatusCode::OK);
        assert_eq!(b.unwrap().status(), StatusCode::OK);
        // whatever the order: if a row exists, its file and thumbnail exist too
        let list = t.get("/api/photos", &c).await.json();
        if let Some(p) = list["photos"].as_array().unwrap().first() {
            let h = p["sha256"].as_str().unwrap();
            assert!(t.dir.join(&h[..2]).join(h).exists(), "round {round}: row without file");
            assert!(thumb_path(&t.dir, h).exists(), "round {round}: row without thumbnail");
            t.post("/api/photos/delete", &c, json!({"ids": [p["id"]]})).await;
        }
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn failed_insert_leaves_no_files(pool: PgPool) {
    let t = setup(pool.clone()).await;
    let st = AppState::new(pool.clone(), t.dir.clone());
    let admin = User { id: 1, username: "admin".into(), is_admin: true };
    // album id that does not exist -> foreign key error at INSERT time
    let r = store_photo(&st, &admin, Some(987654), "orphan.png", png(221)).await;
    assert!(matches!(r, Err(AppError(StatusCode::BAD_REQUEST, _))));
    let leftovers: Vec<_> = std::fs::read_dir(&t.dir).unwrap().flatten()
        .flat_map(|e| std::fs::read_dir(e.path()).into_iter().flatten().flatten()).collect();
    assert!(leftovers.is_empty(), "files left behind: {:?}", leftovers.iter().map(|e| e.path()).collect::<Vec<_>>());
}

#[sqlx::test(migrations = "./migrations")]
async fn concurrent_delete_of_one_photo_gives_404_not_500(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "twice.png", 231).await;
    let mk = || Request::delete(format!("/api/photos/{id}")).header(header::COOKIE, &c).body(Body::empty()).unwrap();
    let (a, b) = tokio::join!(t.app.clone().oneshot(mk()), t.app.clone().oneshot(mk()));
    let mut codes = [a.unwrap().status().as_u16(), b.unwrap().status().as_u16()];
    codes.sort();
    assert_eq!(codes, [200, 404]);
}

#[sqlx::test(migrations = "./migrations")]
async fn statistics_report_the_photo_directory(pool: PgPool) {
    let t = setup(pool).await;
    let s = t.get("/api/admin/stats", &t.admin().await).await.json();
    assert!(s["disk"]["path"].as_str().is_some_and(|p| !p.is_empty()));
}

// ---------------- idle HDD: no disk access at startup / for health checks ----------------
#[sqlx::test(migrations = "./migrations")]
async fn health_and_listing_do_not_touch_the_photo_directory(pool: PgPool) {
    ensure_admin(&pool, "admin").await.unwrap();
    // photo directory that does not exist: any access to it would fail or create it
    let dir = std::env::temp_dir().join(format!("pa-nodisk-{}", hex::encode(rand::random::<[u8; 6]>())));
    let app = build_app(AppState::new(pool, dir.clone()));
    let t = T { app, dir: dir.clone() };
    assert_eq!(t.call(Method::GET, "/api/health", None, None).await.status, StatusCode::OK);
    let c = t.admin().await;
    for uri in ["/api/me", "/api/photos", "/api/albums", "/api/stats", "/api/me/settings"] {
        assert_eq!(t.get(uri, &c).await.status, StatusCode::OK, "{uri}");
    }
    assert!(!dir.exists(), "metadata requests must not touch the photo disk");
}

// ---------------- rotation ----------------
#[sqlx::test(migrations = "./migrations")]
async fn rotate_photo_updates_view_and_thumbnail_but_not_the_original(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "landscape.png", 241).await;   // 16 x 12
    let hash0 = t.get(&format!("/api/photos/{id}"), &c).await.json()["sha256"].as_str().unwrap().to_string();
    let files_before: Vec<(PathBuf, Vec<u8>, std::time::SystemTime)> = stored_files(&t.dir).into_iter()
        .map(|f| { let m = std::fs::metadata(&f).unwrap().modified().unwrap(); (f.clone(), std::fs::read(&f).unwrap(), m) }).collect();
    let (tr, cr) = (&t, &c);
    let rot = |deg: i64| { let uri = format!("/api/photos/{id}/rotate"); async move { tr.post(&uri, cr, json!({"degrees": deg})).await } };

    let r = rot(90).await;
    assert_eq!(r.status, StatusCode::OK);
    let p = r.json();
    assert_eq!((p["rotation"].as_i64(), p["width"].as_i64(), p["height"].as_i64()), (Some(90), Some(12), Some(16)));
    // the server sends the stored files unchanged (the browser turns them with CSS): no re-encoding,
    // same bytes, same ETag, same speed as an unrotated photo
    let view = t.get(&format!("/api/photos/{id}/file"), &c).await;
    assert_eq!(view.headers[header::CONTENT_TYPE], "image/png");
    assert!(view.body == png(241), "original bytes");
    let hash = p["sha256"].as_str().unwrap().to_string();
    assert_eq!(view.headers[header::ETAG], format!("\"{hash}\""));
    let th = t.get(&format!("/api/photos/{id}/thumb"), &c).await;
    assert_eq!(th.headers[header::ETAG], format!("\"{hash}-thumb\""));
    let th = image::load_from_memory(&th.body).unwrap();
    assert!(th.width() > th.height(), "stored thumbnail unchanged (landscape)");
    // download and the file on disk are the untouched original
    assert_eq!(t.get(&format!("/api/photos/{id}/file?download=1"), &c).await.body, png(241));
    assert_eq!(std::fs::read(t.dir.join(&hash[..2]).join(&hash)).unwrap(), png(241));

    // metadata only: no file on disk was written, changed, added or removed
    let files_after: Vec<(PathBuf, Vec<u8>, std::time::SystemTime)> = stored_files(&t.dir).into_iter()
        .map(|f| { let m = std::fs::metadata(&f).unwrap().modified().unwrap(); (f.clone(), std::fs::read(&f).unwrap(), m) }).collect();
    assert_eq!(files_before, files_after, "rotation must not touch any file");
    assert_eq!(hash0, hash);
    // -90 / 180 / full circle
    assert_eq!(rot(-90).await.json()["rotation"], 0);
    assert_eq!(rot(-90).await.json()["rotation"], 270);
    let p = rot(180).await.json();
    assert_eq!((p["rotation"].as_i64(), p["width"].as_i64(), p["height"].as_i64()), (Some(90), Some(12), Some(16)));
    rot(270).await;
    let p = t.get(&format!("/api/photos/{id}"), &c).await.json();
    assert_eq!((p["rotation"].as_i64(), p["width"].as_i64(), p["height"].as_i64()), (Some(0), Some(16), Some(12)));
    // back at 0: the original is served again, with the plain hash as ETag
    let f = t.get(&format!("/api/photos/{id}/file"), &c).await;
    assert_eq!((f.body == png(241), f.headers[header::ETAG].to_str().unwrap()), (true, format!("\"{hash}\"").as_str()));
}

#[sqlx::test(migrations = "./migrations")]
async fn rotate_validation_and_permissions(pool: PgPool) {
    let t = setup(pool).await;
    let (a, b, admin) = (t.user("rota").await, t.user("rotb").await, t.admin().await);
    let id = t.upload_one(&a, "r.png", 251).await;
    for deg in [0, 45, 360, -180, 91] {
        assert_eq!(t.post(&format!("/api/photos/{id}/rotate"), &a, json!({"degrees": deg})).await.status, StatusCode::BAD_REQUEST, "{deg}");
    }
    assert_eq!(t.post(&format!("/api/photos/{id}/rotate"), &b, json!({"degrees": 90})).await.status, StatusCode::NOT_FOUND, "other user");
    assert_eq!(t.call(Method::POST, &format!("/api/photos/{id}/rotate"), None, Some(json!({"degrees": 90}))).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(t.post(&format!("/api/photos/{id}/rotate"), &admin, json!({"degrees": 90})).await.json()["rotation"], 90, "admin may");
    // the rotation shows up in listings and album covers
    let alb = t.post("/api/albums", &a, json!({"name": "R"})).await.json()["id"].as_i64().unwrap();
    t.post("/api/photos/album", &a, json!({"ids": [id], "album_id": alb})).await;
    assert_eq!(t.get("/api/photos", &a).await.json()["photos"][0]["rotation"], 90);
    assert_eq!(t.get("/api/albums", &a).await.json()[0]["cover_rotation"], 90);
}

#[sqlx::test(migrations = "./migrations")]
async fn rotation_respects_exif_orientation(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    // JPEG with EXIF orientation 6: shown as 12 x 16 portrait
    let id = t.upload(&c, &[("o6.jpg", jpeg_with_exif(5, 6))], None).await["uploaded"][0].as_i64().unwrap();
    let p = t.post(&format!("/api/photos/{id}/rotate"), &c, json!({"degrees": 90})).await.json();
    // displayed size = EXIF orientation (12 x 16) turned once more -> 16 x 12
    assert_eq!((p["width"].as_i64(), p["height"].as_i64(), p["rotation"].as_i64()), (Some(16), Some(12), Some(90)));
}

#[sqlx::test(migrations = "./migrations")]
async fn rotation_is_saved_with_the_form(pool: PgPool) {
    let t = setup(pool).await;
    let c = t.admin().await;
    let id = t.upload_one(&c, "f.png", 255).await;
    let alb = t.post("/api/albums", &c, json!({"name": "Target"})).await.json()["id"].as_i64().unwrap();
    // one "Save changes": title, album and rotation together
    let p = t.call(Method::PATCH, &format!("/api/photos/{id}"), Some(&c),
                   Some(json!({"title": "Saved", "album_id": alb, "rotation": 270}))).await.json();
    assert_eq!((p["title"].as_str(), p["album_id"].as_i64(), p["rotation"].as_i64()), (Some("Saved"), Some(alb), Some(270)));
    assert_eq!((p["width"].as_i64(), p["height"].as_i64()), (Some(12), Some(16)));
    // a form without rotation keeps it
    let p = t.call(Method::PATCH, &format!("/api/photos/{id}"), Some(&c), Some(json!({"title": "Again"}))).await.json();
    assert_eq!(p["rotation"], 270);
    // invalid absolute values are refused and nothing else is changed
    let r = t.call(Method::PATCH, &format!("/api/photos/{id}"), Some(&c), Some(json!({"title": "Nope", "rotation": 45}))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert_eq!(t.get(&format!("/api/photos/{id}"), &c).await.json()["title"], "Again");
}
