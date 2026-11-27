// Browser end-to-end tests (Puppeteer). Run: docker compose --profile e2e run --rm e2e
// Runs against the isolated app-e2e instance (own in-memory database, temp photo dir).
const puppeteer = require('puppeteer');

const URL = process.env.APP_URL || 'http://localhost:5104/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- tiny test runner ----------
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }

// ---------- API helpers (from Node) ----------
async function apiLogin(user, pass) {
  const r = await fetch(URL + 'api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
  if (!r.ok) throw new Error(`login ${user}: ${r.status}`);
  return r.headers.get('set-cookie').split(';')[0];
}
async function api(cookie, path, opt = {}) {
  const r = await fetch(URL + 'api' + path, {
    method: opt.method || (opt.body ? 'POST' : 'GET'),
    headers: { Cookie: cookie, ...(opt.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  const t = await r.text();
  return { status: r.status, json: t ? JSON.parse(t) : null };
}
async function waitForApp() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(URL + 'api/me'); if (r.status === 401) return; } catch {}
    await sleep(500);
  }
  throw new Error('app did not start');
}

// ---------- page helpers ----------
let browser;
async function newPage() {
  // every test gets its own incognito context: separate cookies / localStorage
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  const close = p.close.bind(p);
  p.close = async () => { await close(); await ctx.close(); };
  await p.setViewport({ width: 1440, height: 900 });
  // native confirm() dialogs are auto-accepted
  await p.evaluateOnNewDocument(() => { window.confirm = () => true; });
  return p;
}
const click = (p, sel) => p.evaluate(s => { const e = document.querySelector(s); if (!e) throw new Error('no element ' + s); e.click(); }, sel);
const text = (p, sel) => p.$eval(sel, e => e.textContent.trim());
const exists = (p, sel) => p.$(sel).then(Boolean);
const visible = (p, sel) => p.evaluate(s => { const e = document.querySelector(s); return !!e && !e.closest('.hidden') && e.getClientRects().length > 0; }, sel);
const toasts = p => p.$$eval('.toast', ts => ts.map(t => t.textContent));
async function waitFor(p, fn, arg, timeout = 15000) { await p.waitForFunction(fn, { timeout, polling: 100 }, arg); }

async function login(p, user, pass) {
  await p.goto(URL);
  await p.waitForSelector('#loginForm input[name=username]');
  await p.type('input[name=username]', user);
  await p.type('input[name=password]', pass);
  await click(p, '#loginForm button');
  await waitFor(p, () => !document.querySelector('#app').classList.contains('hidden') && document.querySelector('#nav a'));
  await sleep(300);
}
/** pageApi: call the app's own API from inside the page (uses the page's session cookie) */
const pageApi = (p, path, opt) => p.evaluate((path, opt) => api(path, opt), path, opt || {});

/** Upload n unique generated images through the real upload dialog code. */
async function uploadGenerated(p, n, { album = null, prefix = 'e2e', wait = true, seed = Math.random() } = {}) {
  await p.evaluate(async (n, album, prefix, seed, wait) => {
    const files = [];
    for (let i = 0; i < n; i++) {
      const c = document.createElement('canvas'); c.width = 640; c.height = 480;
      const g = c.getContext('2d');
      const img = g.createImageData(640, 480);
      let x = Math.floor(seed * 1e9) + i * 7919;
      for (let k = 0; k < img.data.length; k++) { x = (x * 1103515245 + 12345) & 0x7fffffff; img.data[k] = k % 4 === 3 ? 255 : x & 255; }
      g.putImageData(img, 0, 0);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      files.push(new File([blob], `${prefix}-${i + 1}.png`, { type: 'image/png' }));
    }
    await uploadModal();
    if (album !== null) $('#upAlbum').value = String(album);
    const done = uploadFiles(files);
    if (wait) await done;
  }, n, album, prefix, seed, wait);
}
const cards = p => p.$$eval('.card', cs => cs.length);

/** Upload JPEGs with real EXIF (date taken, camera make, optional GPS) through the upload dialog code. */
async function uploadExif(p, items) {
  await p.evaluate(async items => {
    const files = [];
    for (const [k, it] of items.entries()) {
      const c = document.createElement('canvas'); c.width = 320; c.height = 200;
      const g = c.getContext('2d'); g.fillStyle = `hsl(${(k * 67 + Math.random() * 360) % 360} 60% 45%)`; g.fillRect(0, 0, 320, 200);
      g.fillStyle = '#fff'; g.font = '40px sans-serif'; g.fillText(it.name + Math.random().toFixed(5), 10, 110);
      const jpg = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
      // --- little-endian TIFF: IFD0 (Make, ExifIFD, GPS) + Exif IFD (DateTimeOriginal) + GPS IFD ---
      const b = [], u16 = v => b.push(v & 255, (v >> 8) & 255), u32 = v => b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
      const make = [...new TextEncoder().encode(it.make), 0], date = [...new TextEncoder().encode(it.date), 0];
      const hasGps = it.lat != null, n0 = hasGps ? 3 : 2;   // no GPS entry at all when there is no position
      const mk = make.length + (make.length % 2), ifd0 = 8, makeAt = ifd0 + 2 + n0 * 12 + 4, exifAt = makeAt + mk, dateAt = exifAt + 18, gpsAt = dateAt + 20;
      const latAt = gpsAt + 2 + 4 * 12 + 4, lonAt = latAt + 24;
      b.push(0x49, 0x49); u16(42); u32(8);
      u16(n0);
      u16(0x010f); u16(2); u32(make.length); u32(makeAt);
      u16(0x8769); u16(4); u32(1); u32(exifAt);
      if (hasGps) { u16(0x8825); u16(4); u32(1); u32(gpsAt); }
      u32(0);
      b.push(...make); if (make.length % 2) b.push(0);
      u16(1); u16(0x9003); u16(2); u32(20); u32(dateAt); u32(0);
      b.push(...date);
      if (it.lat != null) {
        const dms = x => { x = Math.abs(x); const d = Math.floor(x), m = Math.floor((x - d) * 60), s = Math.round(((x - d) * 60 - m) * 6000); return [d, 1, m, 1, s, 100]; };
        u16(4);
        u16(1); u16(2); u32(2); b.push(it.lat < 0 ? 83 : 78, 0, 0, 0);
        u16(2); u16(5); u32(3); u32(latAt);
        u16(3); u16(2); u32(2); b.push(it.lon < 0 ? 87 : 69, 0, 0, 0);
        u16(4); u16(5); u32(3); u32(lonAt);
        u32(0);
        dms(it.lat).forEach(u32); dms(it.lon).forEach(u32);
      }
      const tiff = new Uint8Array(b), app1 = 2 + 6 + tiff.length;
      const out = new Uint8Array(jpg.length + 4 + 6 + tiff.length);
      out.set([0xff, 0xd8, 0xff, 0xe1, app1 >> 8, app1 & 255]); out.set(new TextEncoder().encode('Exif\0\0'), 6); out.set(tiff, 12); out.set(jpg.subarray(2), 12 + tiff.length);
      files.push(new File([out], it.name + '.jpg', { type: 'image/jpeg' }));
    }
    await uploadModal(); await uploadFiles(files);
  }, items);
}
async function freshUser(name) {
  const admin = await apiLogin('admin', 'admin');
  await api(admin, '/users', { body: { username: name, password: name + 'pw123' } });
  const p = await newPage();
  await login(p, name, name + 'pw123');
  return p;
}

// ======================================================================
// tests
// ======================================================================
test('login: wrong password shows an error, right one opens the library', async () => {
  const p = await newPage();
  await p.goto(URL);
  await p.waitForSelector('#loginForm input[name=username]');
  await p.type('input[name=username]', 'admin');
  await p.type('input[name=password]', 'nope');
  await click(p, '#loginForm button');
  await waitFor(p, () => document.querySelector('#loginErr').textContent.length > 0);
  assert((await text(p, '#loginErr')).includes('Invalid'), 'error message');
  await login(p, 'admin', 'admin');
  assert(await visible(p, '#nav a[data-v="statistics"]'), 'admin sees Statistics');
  assert(await visible(p, '#nav a[data-v="users"]'), 'admin sees Users');
  await p.close();
});

test('member does not see admin pages', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  assert(!(await exists(p, '#nav a[data-v="statistics"]')), 'no Statistics for members');
  assert(!(await exists(p, '#nav a[data-v="users"]')), 'no Users for members');
  const r = await p.evaluate(() => fetch('/api/admin/stats').then(r => r.status));
  eq(r, 403, 'admin stats API');
  await p.close();
});

test('no shuffle button, not even with random sort', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  assert(!(await exists(p, '#shuffleBtn')), 'shuffle button must not exist');
  await p.select('#sort', 'random');
  await sleep(500);
  assert(!(await exists(p, '#shuffleBtn')), 'shuffle button must not exist with random sort');
  eq(await p.$eval('#sort', e => e.value), 'random', 'random sort selected');
  await p.close();
});

test('settings: full-width panels, no Save button, changes are saved automatically', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await click(p, '#nav a[data-v="settings"]');
  await p.waitForSelector('#prefForm');
  // no save button
  const buttons = await p.$$eval('#content button', bs => bs.map(b => b.textContent));
  assert(!buttons.some(b => /save/i.test(b)), 'no Save button: ' + buttons.join(', '));
  // panels span the whole content width
  const w = await p.evaluate(() => {
    const c = document.querySelector('#content'), cs = getComputedStyle(c);
    const inner = c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    return { inner, panels: [...document.querySelectorAll('#content .panel')].map(e => e.getBoundingClientRect().width) };
  });
  eq(w.panels.length, 5, 'five panels (preferences, slideshow, map, security, appearance)');
  w.panels.forEach((pw, i) => assert(Math.abs(pw - w.inner) < 2, `panel ${i} width ${pw} != ${w.inner}`));

  // sort: saved on change and applied to the top bar
  await p.select('#prefForm select[name=sort]', 'name');
  await waitFor(p, () => [...document.querySelectorAll('.toast')].some(t => t.textContent === 'Saved'));
  eq((await pageApi(p, '/me/settings')).sort, 'name', 'sort saved');
  eq(await p.$eval('#sort', e => e.value), 'name', 'top bar sort follows');

  // paging
  await p.select('#prefForm select[name=paging]', 'pages');
  await waitFor(p, () => true); await sleep(600);
  eq((await pageApi(p, '/me/settings')).paging, 'pages', 'paging saved');

  // page size: valid value saved on Enter
  await p.$eval('#prefForm input[name=page_size]', e => { e.value = ''; });
  await p.type('#prefForm input[name=page_size]', '24');
  await p.keyboard.press('Enter');
  await sleep(700);
  eq((await pageApi(p, '/me/settings')).page_size, 24, 'page size saved');

  // page size: invalid value is refused and reverted
  await p.$eval('#prefForm input[name=page_size]', e => { e.value = '0'; e.dispatchEvent(new Event('change', { bubbles: true })); });
  await sleep(500);
  eq(await p.$eval('#prefForm input[name=page_size]', e => e.value), '24', 'invalid value reverted');
  assert((await toasts(p)).some(t => t.includes('between 1 and 500')), 'error toast shown');
  eq((await pageApi(p, '/me/settings')).page_size, 24, 'server value unchanged');

  // reset for other tests
  await pageApi(p, '/me/settings', { method: 'PUT', body: { sort: 'added', page_size: 60, paging: 'infinite', accent: 'violet' } });
  await p.close();
});

test('settings: accent color applies at once and is stored', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await click(p, '#nav a[data-v="settings"]');
  await p.waitForSelector('#swatches');
  await click(p, '#swatches [data-acc="blue"]');
  await sleep(600);
  eq(await p.evaluate(() => document.documentElement.style.getPropertyValue('--accent')), '#3b82f6', 'css variable');
  eq((await pageApi(p, '/me/settings')).accent, 'blue', 'stored on the server');
  await pageApi(p, '/me/settings', { method: 'PUT', body: { sort: 'added', page_size: 60, paging: 'infinite', accent: 'violet' } });
  await p.close();
});

test('upload: progress ring, dialog closes by itself, photos appear', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const cdp = await p.createCDPSession();
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: -1, uploadThroughput: 400 * 1024 });
  await uploadGenerated(p, 4, { prefix: 'ring', wait: false });
  await waitFor(p, () => !document.querySelector('#upring').classList.contains('hidden'));
  assert(!(await exists(p, '#uplist .uprow')), 'no per-file list');
  assert(/^\d+%$/.test(await text(p, '#ringPct')), 'percentage shown');
  assert((await text(p, '#ringCount')).endsWith('/ 4 photos'), 'photo counter shown');
  await waitFor(p, () => document.querySelector('#modal').classList.contains('hidden'), null, 60000);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  assert((await toasts(p)).some(t => t.startsWith('4 uploaded')), 'summary toast: ' + (await toasts(p)));
  await waitFor(p, () => document.querySelectorAll('.card').length >= 4);
  await p.close();
});

test('upload: duplicates are reported', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await uploadGenerated(p, 1, { prefix: 'dup', seed: 0.42 });
  await uploadGenerated(p, 1, { prefix: 'dup', seed: 0.42 });
  await sleep(300);
  const t = await toasts(p);
  assert(t.some(x => x.includes('1 duplicates skipped')), 'duplicate summary: ' + t);
  assert(t.some(x => x.includes('duplicate')), 'duplicate detail');
  await p.close();
});

test('upload: changing the album during upload moves ALL photos of that upload', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const a = (await pageApi(p, '/albums', { body: { name: 'Before' } })).id;
  const b = (await pageApi(p, '/albums', { body: { name: 'After' } })).id;
  const cdp = await p.createCDPSession();
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: -1, uploadThroughput: 250 * 1024 });
  await uploadGenerated(p, 4, { album: a, prefix: 'switch', wait: false });
  // wait until at least one photo is already stored in album "Before"
  await waitFor(p, () => /^[1-3] \//.test(document.querySelector('#ringCount').textContent), null, 60000);
  await p.select('#upAlbum', String(b));
  await waitFor(p, () => document.querySelector('#modal').classList.contains('hidden'), null, 60000);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  eq((await pageApi(p, `/photos?album=${b}`)).total, 4, 'all in "After"');
  eq((await pageApi(p, `/photos?album=${a}`)).total, 0, 'none left in "Before"');
  await p.close();
});

test('selection: Select / Unselect toggle', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  eq(await text(p, '#selBtn'), '☑ Select', 'initial label');
  await click(p, '#selBtn');
  await click(p, '.card[data-i="0"]'); await click(p, '.card[data-i="1"]');
  eq(await text(p, '#selBtn'), '✕ Unselect', 'label in selection mode');
  eq(await p.$$eval('.card.sel', c => c.length), 2, 'two selected');
  assert(await visible(p, '#selbar'), 'selection bar shown');
  await click(p, '#selBtn');
  eq(await text(p, '#selBtn'), '☑ Select', 'label after unselect');
  eq(await p.$$eval('.card.sel', c => c.length), 0, 'selection cleared');
  assert(!(await visible(p, '#selbar')), 'selection bar hidden');
  // clicking a card outside selection mode opens the viewer, not a selection
  await click(p, '.card[data-i="0"]');
  assert(await visible(p, '#lightbox'), 'viewer opens');
  await p.close();
});

test('selection: move selected photos to an album and remove them again', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const album = (await pageApi(p, '/albums', { body: { name: 'Picked' } })).id;
  await p.goto(URL); await waitFor(p, () => document.querySelectorAll('.card').length > 2);
  const ids = await p.evaluate(() => S.photos.slice(0, 3).map(x => x.id));
  await click(p, '#selBtn');
  for (const i of [0, 1, 2]) await click(p, `.card[data-i="${i}"]`);
  await sleep(300);
  await p.select('#selAlbum', String(album));
  await click(p, '#selMove');
  await sleep(800);
  assert((await toasts(p)).some(t => t.startsWith('3 photos moved to')), 'toast');
  const inAlbum = (await pageApi(p, `/photos?album=${album}`)).photos.map(x => x.id).sort();
  eq(inAlbum, [...ids].sort(), 'photos in album');
  assert(!(await visible(p, '#selbar')), 'selection closed');
  // remove from album
  await click(p, '#selBtn');
  await click(p, '.card[data-i="0"]');
  await p.select('#selAlbum', '0');
  await click(p, '#selMove');
  await sleep(800);
  eq((await pageApi(p, `/photos?album=${album}`)).total, 2, 'one removed from album');
  await p.close();
});

test('selection: delete selected photos', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const before = (await pageApi(p, '/photos')).total;
  const ids = await p.evaluate(() => S.photos.slice(0, 2).map(x => x.id));
  await click(p, '#selBtn');
  await click(p, '.card[data-i="0"]'); await click(p, '.card[data-i="1"]');
  await click(p, '#selDelete');
  await sleep(1000);
  assert((await toasts(p)).some(t => t === '2 photos deleted'), 'toast: ' + (await toasts(p)));
  eq((await pageApi(p, '/photos')).total, before - 2, 'two fewer photos');
  for (const id of ids) eq(await p.evaluate(id => fetch('/api/photos/' + id).then(r => r.status), id), 404, `photo ${id} gone`);
  eq(await cards(p), before - 2, 'grid updated');
  await p.close();
});

test('viewer: details panel toggle, EXIF on demand, wheel zoom', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  await click(p, '.card[data-i="0"]');
  await p.waitForSelector('#lightbox:not(.hidden)');
  await p.evaluate(() => { localStorage.lbHideInfo = ''; toggleInfo(false); });
  assert(await visible(p, '#lbInfo'), 'details panel visible');
  await click(p, '#lbToggle');
  assert(await p.$eval('#lightbox', e => e.classList.contains('noinfo')), 'panel hidden');
  await click(p, '#lbToggle');
  assert(!(await p.$eval('#lightbox', e => e.classList.contains('noinfo'))), 'panel shown again');
  // EXIF only after the button
  await p.waitForSelector('#iExif');
  eq(await p.$eval('#exifBox', e => e.innerHTML), '', 'EXIF hidden by default');
  await click(p, '#iExif');
  await waitFor(p, () => document.querySelector('#exifBox').innerHTML.length > 0);
  // zoom with the mouse wheel
  await p.waitForFunction(() => document.querySelector('#lbImg').complete);
  const box = await (await p.$('#lbImg')).boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) { await p.mouse.wheel({ deltaY: -100 }); await sleep(50); }
  const scale = await p.evaluate(() => Z.s);
  assert(scale > 1.5, 'zoomed in, scale=' + scale);
  await p.keyboard.press('Escape');
  assert(!(await visible(p, '#lightbox')), 'viewer closed');
  await p.close();
});

test('settings: slideshow animation and interval are saved automatically', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await click(p, '#nav a[data-v="settings"]');
  await p.waitForSelector('#slideForm');
  const effects = await p.$$eval('#slideForm select[name=slideshow_effect] option', o => o.map(x => x.value));
  eq(effects, ['fade', 'slide', 'zoom', 'kenburns', 'none'], 'animation choices');
  eq(await p.$eval('#slideForm input[name=slideshow_interval]', e => e.value), '5', 'default interval');
  await p.select('#slideForm select[name=slideshow_effect]', 'kenburns');
  await sleep(600);
  await p.$eval('#slideForm input[name=slideshow_interval]', e => { e.value = ''; });
  await p.type('#slideForm input[name=slideshow_interval]', '9');
  await p.keyboard.press('Enter');
  await sleep(600);
  let st = await pageApi(p, '/me/settings');
  eq([st.slideshow_effect, st.slideshow_interval], ['kenburns', 9], 'saved');
  // invalid interval is refused
  await p.$eval('#slideForm input[name=slideshow_interval]', e => { e.value = '0'; e.dispatchEvent(new Event('change', { bubbles: true })); });
  await sleep(500);
  eq(await p.$eval('#slideForm input[name=slideshow_interval]', e => e.value), '9', 'reverted');
  assert((await toasts(p)).some(t => t.includes('between 1 and 120')), 'error toast');
  // progress bar checkbox
  eq(await p.$eval('#slideForm input[name=slideshow_progress]', e => e.checked), true, 'progress bar on by default');
  await click(p, '#slideForm input[name=slideshow_progress]');
  await sleep(600);
  eq((await pageApi(p, '/me/settings')).slideshow_progress, false, 'progress bar off saved');
  st = await pageApi(p, '/me/settings');
  eq([st.slideshow_effect, st.slideshow_interval], ['kenburns', 9], 'other slideshow values kept');
  // other settings are not touched by slideshow changes
  eq((await pageApi(p, '/me/settings')).page_size, 60, 'page size unchanged');
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, slideshow_effect: 'fade', slideshow_interval: 5, slideshow_progress: true } });
  await p.close();
});

test('slideshow: starts from the viewer, advances by itself, pause, navigation, exit', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const st = { ...(await pageApi(p, '/me/settings')), slideshow_progress: true };
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, slideshow_effect: 'slide', slideshow_interval: 1 } });
  await p.goto(URL); await waitFor(p, () => document.querySelectorAll('.card').length >= 3);
  const n = await p.evaluate(() => S.photos.length);
  await click(p, '.card[data-i="1"]');
  await p.waitForSelector('#iPlay');
  eq(await text(p, '#iPlay'), '▶ Slideshow', 'button in the viewer');
  await click(p, '#iPlay');
  assert(await visible(p, '#slideshow'), 'slideshow visible');
  assert(await p.$eval('#slideshow', e => e.classList.contains('fx-slide')), 'animation from settings');
  // covers the whole window
  const r = await p.$eval('#slideshow', e => { const b = e.getBoundingClientRect(); return [b.width, b.height]; });
  eq(r, [1440, 900], 'full window');
  eq(await p.evaluate(() => SS.idx), 1, 'starts at the opened photo');
  await waitFor(p, () => document.querySelector('.ss-img.show')?.dataset.has);
  // advances automatically after ~1 s
  await waitFor(p, () => SS.idx === 2, null, 5000);
  await waitFor(p, () => document.querySelector('#ssInfo').textContent.startsWith('3 /'), null, 5000);   // counter follows
  // pause: nothing moves
  await p.keyboard.press('Space');
  eq(await text(p, '#ssPlay'), '▶', 'pause icon');
  const paused = await p.evaluate(() => SS.idx);
  await sleep(2000);
  eq(await p.evaluate(() => SS.idx), paused, 'paused');
  // manual navigation and wrap-around
  await p.keyboard.press('ArrowLeft'); await sleep(300);
  eq(await p.evaluate(() => SS.idx), paused - 1, 'previous');
  await p.evaluate(() => ssGo(-(SS.idx + 1))); await sleep(300);
  eq(await p.evaluate(() => SS.idx), n - 1, 'wraps to the last photo');
  await p.keyboard.press('Space');
  eq(await text(p, '#ssPlay'), '❚❚', 'playing again');
  // Esc ends it; the viewer shows the photo the slideshow stopped at
  await p.keyboard.press('Escape'); await sleep(300);
  assert(!(await visible(p, '#slideshow')), 'slideshow closed');
  assert(await visible(p, '#lightbox'), 'back in the viewer');
  eq(await p.evaluate(() => S.idx), await p.evaluate(() => SS.idx), 'viewer synced to last slide');
  // progress bar visible by default, hidden when switched off in settings
  await p.keyboard.press('s'); await sleep(300);
  assert(await visible(p, '.ss-bar'), 'progress bar shown');
  await p.keyboard.press('Escape'); await sleep(200);
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, slideshow_effect: 'slide', slideshow_interval: 1, slideshow_progress: false } });
  await p.evaluate(async () => { S.settings = await api('/me/settings'); });
  await p.keyboard.press('s'); await sleep(300);
  assert(await visible(p, '#slideshow'), 'slideshow running');
  assert(!(await visible(p, '.ss-bar')), 'progress bar hidden');
  await p.keyboard.press('Escape'); await sleep(200);
  // keyboard shortcut S in the viewer + every animation renders a visible photo
  for (const fx of ['fade', 'zoom', 'kenburns', 'none']) {
    await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, slideshow_effect: fx, slideshow_interval: 1 } });
    await p.evaluate(async () => { S.settings = await api('/me/settings'); });
    await p.keyboard.press('s');
    await waitFor(p, () => { const i = document.querySelector('.ss-img.show'); return i && i.dataset.has && +getComputedStyle(i).opacity > 0.5; }, null, 5000);
    assert(await p.$eval('#slideshow', (e, fx) => e.classList.contains('fx-' + fx), fx), fx + ' class');
    await p.keyboard.press('Escape'); await sleep(200);
  }
  await pageApi(p, '/me/settings', { method: 'PUT', body: st });
  await p.close();
});

test('dates use the 24-hour clock', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  // a fixed afternoon time is shown as 13:05, never "1:05 PM"
  eq(await p.evaluate(() => fmtDate('2026-03-04T13:05:00')).then(s => /13:05/.test(s)), true, 'fmtDate 13:05');
  const all = await p.$$eval('.card .ov small', e => e.map(x => x.textContent));
  assert(all.length > 0, 'card dates');
  for (const t of all) assert(!/\b(AM|PM)\b/i.test(t) && /\b\d{2}:\d{2}\b/.test(t), 'card date: ' + t);
  await click(p, '.card[data-i="0"]');
  await p.waitForSelector('.meta');
  const meta = await p.$$eval('.meta dd', e => e.map(x => x.textContent));
  assert(meta.some(t => /\b\d{2}:\d{2}\b/.test(t)) && !meta.some(t => /\b(AM|PM)\b/.test(t)), 'viewer dates: ' + meta.slice(0, 2));
  await p.close();
});

test('users page (admin): full width, create, reset password, delete', async () => {
  const p = await newPage();
  await login(p, 'admin', 'admin');
  await click(p, '#nav a[data-v="users"]');
  await p.waitForSelector('#uForm');
  const w = await p.evaluate(() => {
    const c = document.querySelector('#content'), cs = getComputedStyle(c);
    const inner = c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    return { inner, panels: [...document.querySelectorAll('#content .panel')].map(e => e.getBoundingClientRect().width) };
  });
  eq(w.panels.length, 2, 'two panels');
  w.panels.forEach((pw, i) => assert(Math.abs(pw - w.inner) < 2, `panel ${i} width ${pw} != ${w.inner}`));
  // the admin cannot delete himself: no Delete button in his row
  const adminRow = await p.evaluate(() => [...document.querySelectorAll('tbody tr')].find(r => r.cells[0].textContent.trim() === 'admin').querySelector('[data-del]'));
  eq(adminRow, null, 'no delete for own account');
  // create
  await p.type('#uForm input[name=username]', 'bob');
  await p.type('#uForm input[name=password]', 'bobpass1');
  await click(p, '#uForm button');
  await waitFor(p, () => [...document.querySelectorAll('tbody td b')].some(b => b.textContent === 'bob'));
  eq((await apiLogin('bob', 'bobpass1')).startsWith('session='), true, 'bob can sign in');
  // duplicate name is refused
  await p.type('#uForm input[name=username]', 'bob');
  await p.type('#uForm input[name=password]', 'whatever1');
  await click(p, '#uForm button'); await sleep(500);
  assert((await toasts(p)).some(t => t.includes('already exists')), 'duplicate refused');
  // reset password (prompt)
  await p.evaluate(() => { window.prompt = () => 'bobnew22'; });
  const bobId = await p.evaluate(() => [...document.querySelectorAll('[data-del]')].find(b => b.dataset.name === 'bob').dataset.del);
  await click(p, `[data-pw="${bobId}"]`); await sleep(600);
  assert((await toasts(p)).some(t => t === 'Password changed'), 'reset toast');
  eq((await apiLogin('bob', 'bobnew22')).startsWith('session='), true, 'new password works');
  // delete (confirm auto-accepted)
  await click(p, `[data-del="${bobId}"]`);
  await waitFor(p, () => ![...document.querySelectorAll('tbody td b')].some(b => b.textContent === 'bob'));
  const r = await fetch(URL + 'api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'bob', password: 'bobnew22' }) });
  eq(r.status, 401, 'deleted user cannot sign in');
  await p.close();
});

test('password change dialog: validation and success', async () => {
  const admin = await apiLogin('admin', 'admin');
  await api(admin, '/users', { body: { username: 'pat', password: 'patpass1' } });
  const p = await newPage();
  await login(p, 'pat', 'patpass1');
  await click(p, '#nav a[data-v="settings"]');
  await click(p, '#pwBtn');
  await p.waitForSelector('#pwForm');
  assert(await visible(p, '#modal'), 'opens as a modal dialog');
  const fill = async (cur, n, c) => {
    for (const [name, v] of [['current', cur], ['new', n], ['confirm', c]]) {
      await p.$eval(`#pwForm input[name=${name}]`, (e, v) => { e.value = v; }, v);
    }
    await p.$eval('#pwForm', f => f.requestSubmit()); await sleep(500);
  };
  await fill('patpass1', 'newpass1', 'different');
  eq(await text(p, '#pwErr'), 'Passwords do not match', 'mismatch');
  await fill('wrong', 'newpass1', 'newpass1');
  eq(await text(p, '#pwErr'), 'Current password is incorrect', 'wrong current');
  await fill('patpass1', 'newpass1', 'newpass1');
  assert(!(await visible(p, '#modal')), 'dialog closed');
  assert((await toasts(p)).includes('Password updated'), 'toast');
  eq((await apiLogin('pat', 'newpass1')).startsWith('session='), true, 'new password works');
  await p.close();
});

test('albums in the UI: create, open, rename, export ZIP, delete keeps photos', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const total = (await pageApi(p, '/photos')).total;
  await click(p, '#nav a[data-v="albums"]');
  await p.waitForSelector('#newAlbum');
  await click(p, '#newAlbum');
  await p.waitForSelector('#aForm');
  await p.type('#aForm input[name=name]', 'Holidays');
  await p.type('#aForm textarea[name=description]', 'Summer trip');
  await p.$eval('#aForm', f => f.requestSubmit());
  await waitFor(p, () => [...document.querySelectorAll('.album b')].some(b => b.textContent === 'Holidays'));
  const id = (await pageApi(p, '/albums')).find(a => a.name === 'Holidays').id;
  await pageApi(p, '/photos/album', { body: { ids: (await pageApi(p, '/photos')).photos.slice(0, 2).map(x => x.id), album_id: id } });
  await click(p, '#nav a[data-v="albums"]'); await sleep(600);
  // ZIP button on the album card
  const href = await p.evaluate(id => document.querySelector(`a[href="/api/export?album=${id}"]`)?.getAttribute('href'), id);
  eq(href, `/api/export?album=${id}`, 'ZIP button');
  const zip = await p.evaluate(h => fetch(h).then(r => [r.status, r.headers.get('content-type'), r.headers.get('content-disposition')]), href);
  eq(zip.slice(0, 2), [200, 'application/zip'], 'zip response');
  assert(zip[2].includes('Holidays.zip'), 'zip named after the album');
  // open the album
  await p.evaluate(id => { const i = [...document.querySelectorAll('.album')].findIndex(a => a.querySelector('b').textContent === 'Holidays'); document.querySelectorAll('.album')[i].click(); }, id);
  await p.waitForSelector('#editAlbum');
  eq(await text(p, '.head h1'), 'Holidays', 'album title');
  eq(await cards(p), 2, 'album photos');
  // rename
  await click(p, '#editAlbum');
  await p.waitForSelector('#aForm');
  await p.$eval('#aForm input[name=name]', e => { e.value = 'Holidays 2026'; });
  await p.$eval('#aForm', f => f.requestSubmit());
  await waitFor(p, () => document.querySelector('.head h1').textContent === 'Holidays 2026');
  // delete (confirm auto-accepted) -> back to albums, photos still there
  await click(p, '#delAlbum');
  await waitFor(p, () => document.querySelector('.head h1').textContent === 'Albums');
  assert(!(await pageApi(p, '/albums')).some(a => a.id === id), 'album gone');
  eq((await pageApi(p, '/photos')).total, total, 'photos kept');
  await p.close();
});

test('search filters the grid and shows an empty state', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const title = await p.evaluate(() => S.photos[0].title);
  await p.type('#search', title);
  await waitFor(p, t => S.q === t && !S.loading, title);
  await sleep(300);
  eq(await cards(p), 1, 'one match');
  assert((await text(p, '.head p')).includes('Results for'), 'results subtitle');
  await p.$eval('#search', e => { e.value = 'zzz-nothing-matches'; e.dispatchEvent(new Event('input')); });
  await waitFor(p, () => document.querySelector('.empty h3')?.textContent === 'Nothing found');
  // "/" focuses the search box
  await p.$eval('#search', e => e.blur());
  await p.keyboard.press('/');
  eq(await p.evaluate(() => document.activeElement.id), 'search', 'slash focuses search');
  await p.close();
});

test('favorites: heart on a card, Favorites view, unfavorite', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  for (const x of (await pageApi(p, '/photos?favorite=true')).photos) await pageApi(p, '/photos/' + x.id, { method: 'PATCH', body: { favorite: false } });
  await p.goto(URL); await p.waitForSelector('.card');
  const id = await p.evaluate(() => S.photos[0].id);
  await click(p, '[data-fav="0"]'); await sleep(500);
  assert(await p.$eval('[data-fav="0"]', e => e.classList.contains('on')), 'heart on');
  await click(p, '#nav a[data-v="favorites"]');
  await waitFor(p, () => S.view === 'favorites' && !S.loading);
  eq(await p.evaluate(() => S.photos.map(x => x.id)), [id], 'only the favorite');
  await click(p, '[data-fav="0"]'); await sleep(500);
  eq((await pageApi(p, '/photos?favorite=true')).total, 0, 'unfavorited');
  await p.close();
});

test('numbered pages: pager and page switching', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const st = await pageApi(p, '/me/settings');
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, page_size: 2, paging: 'pages' } });
  await p.goto(URL); await p.waitForSelector('#pager [data-pg]');
  const total = (await pageApi(p, '/photos')).total;
  eq(await cards(p), 2, 'two per page');
  const first = await p.evaluate(() => S.photos.map(x => x.id));
  const pages = await p.$$eval('#pager [data-pg]', b => b.map(x => x.textContent));
  assert(pages.includes('2') && pages.includes('Next ›'), 'pager buttons: ' + pages);
  await click(p, '#pager [data-pg="1"]');
  await waitFor(p, () => S.curPage === 1 && !S.loading);
  const second = await p.evaluate(() => S.photos.map(x => x.id));
  assert(second.every(x => !first.includes(x)), 'different photos on page 2');
  assert(await p.$eval('#pager .cur', b => b.textContent === '2'), 'current page highlighted');
  assert((await text(p, '.head p')).includes(`${total} photos`), 'total shown');
  await pageApi(p, '/me/settings', { method: 'PUT', body: st });
  await p.close();
});

test('export ZIP of the current view', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('#expBtn');
  const r = await p.evaluate(() => fetch('/api/export?' + listParams()).then(async r => [r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength]));
  eq(r.slice(0, 2), [200, 'application/zip'], 'zip');
  assert(r[2] > 1000, 'zip has content');
  await p.close();
});

test('theme toggle persists after reload', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const before = await p.evaluate(() => document.documentElement.dataset.theme);
  await click(p, '#themeBtn');
  const after = await p.evaluate(() => document.documentElement.dataset.theme);
  assert(before !== after, 'theme switched');
  await p.reload(); await sleep(800);
  eq(await p.evaluate(() => document.documentElement.dataset.theme), after, 'kept after reload');
  await p.close();
});

test('mobile: menu button opens the sidebar', async () => {
  const p = await newPage();
  await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await login(p, 'alice', 'alice123');
  assert(await visible(p, '#menuBtn'), 'menu button visible');
  const x0 = await p.$eval('.sidebar', e => e.getBoundingClientRect().right);
  assert(x0 <= 0, 'sidebar hidden off-screen');
  await click(p, '#menuBtn'); await sleep(400);
  assert(await p.$eval('.sidebar', e => e.getBoundingClientRect().left) >= 0, 'sidebar slid in');
  await click(p, '#nav a[data-v="albums"]'); await sleep(400);
  assert(!(await p.$eval('.sidebar', e => e.classList.contains('open'))), 'closes after navigation');
  await p.close();
});

test('logout returns to the sign-in screen and ends the session', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await click(p, '#logoutBtn');
  await waitFor(p, () => !document.querySelector('#login').classList.contains('hidden'));
  eq(await p.evaluate(() => fetch('/api/me').then(r => r.status)), 401, 'session ended');
  await p.close();
});

test('regression: a selection does not survive a new search (no hidden deletes)', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  await click(p, '#selBtn');
  await click(p, '.card[data-i="0"]'); await click(p, '.card[data-i="1"]');
  eq(await p.evaluate(() => S.sel.size), 2, 'two selected');
  await p.type('#search', 'e');
  await waitFor(p, () => S.q === 'e' && !S.loading); await sleep(200);
  eq(await p.evaluate(() => S.sel.size), 0, 'selection cleared');
  assert(!(await visible(p, '#selbar')), 'selection bar hidden');
  eq(await text(p, '#selBtn'), '☑ Select', 'button back to Select');
  await p.close();
});

test('regression: slow search results never overwrite newer ones', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const titles = await p.evaluate(() => S.photos.map(x => x.title));
  const [first, second] = [titles[0], titles[1]];
  // the response for the FIRST query is delayed by 2 s
  await p.setRequestInterception(true);
  p.on('request', r => {
    if (r.url().includes('/api/photos?') && r.url().includes('q=' + encodeURIComponent(first))) setTimeout(() => r.continue().catch(() => {}), 2000);
    else r.continue().catch(() => {});
  });
  await p.$eval('#search', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, first);
  await sleep(500);   // debounce fired, slow request in flight
  await p.$eval('#search', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, second);
  await sleep(3000);  // both answers are back by now
  eq(await p.evaluate(() => S.photos.map(x => x.title)), [second], 'list shows the newest query');
  eq(await p.evaluate(() => S.loading), false, 'not stuck in loading');
  await p.close();
});

test('regression: fast viewer navigation does not refetch albums per photo', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  let albumCalls = 0;
  p.on('request', r => { if (r.url().endsWith('/api/albums')) albumCalls++; });
  await click(p, '.card[data-i="0"]');
  for (let i = 0; i < 5; i++) { await p.keyboard.press('ArrowRight'); await sleep(80); }
  await sleep(800);
  assert(albumCalls <= 1, 'album list requests: ' + albumCalls);
  // the details panel belongs to the photo that is shown
  eq(await p.evaluate(() => document.querySelector('#iForm input[name=title]').value), await p.evaluate(() => S.photos[S.idx].title), 'panel matches photo');
  await p.close();
});

test('regression: Esc in a viewer text field leaves the field, not the viewer', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  await click(p, '.card[data-i="0"]');
  await p.waitForSelector('#iForm textarea');
  await p.focus('#iForm textarea');
  await p.keyboard.type('unsaved note');
  await p.keyboard.press('Escape');
  assert(await visible(p, '#lightbox'), 'viewer still open');
  eq(await p.$eval('#iForm textarea', e => e.value), 'unsaved note', 'text kept');
  await p.keyboard.press('Escape');
  assert(!(await visible(p, '#lightbox')), 'second Esc closes the viewer');
  await p.close();
});

test('regression: album with a non-ASCII name exports as ZIP', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const id = (await pageApi(p, '/albums', { body: { name: 'Été – Ürlaub' } })).id;
  await pageApi(p, '/photos/album', { body: { ids: [(await pageApi(p, '/photos')).photos[0].id], album_id: id } });
  const r = await p.evaluate(id => fetch('/api/export?album=' + id).then(r => [r.status, r.headers.get('content-disposition')]), id);
  eq(r[0], 200, 'status');
  assert(r[1].includes("filename*=UTF-8''%C3%89t%C3%A9"), 'utf-8 file name: ' + r[1]);
  await pageApi(p, '/albums/' + id, { method: 'DELETE' });
  await p.close();
});

test('regression: slideshow counter is right on numbered pages', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  const st = await pageApi(p, '/me/settings');
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, page_size: 2, paging: 'pages', slideshow_interval: 60 } });
  await p.goto(URL); await p.waitForSelector('#pager [data-pg="1"]');
  await click(p, '#pager [data-pg="1"]');
  await waitFor(p, () => S.curPage === 1 && !S.loading);
  await click(p, '.card[data-i="0"]');
  await p.waitForSelector('#iPlay');
  await click(p, '#iPlay');
  await waitFor(p, () => document.querySelector('#ssInfo').textContent.length > 0);
  assert((await text(p, '#ssInfo')).startsWith('3 /'), 'first photo of page 2 is #3: ' + (await text(p, '#ssInfo')));
  await p.keyboard.press('Escape');
  await pageApi(p, '/me/settings', { method: 'PUT', body: st });
  await p.close();
});

test('statistics show the photo directory from the server', async () => {
  const p = await newPage();
  await login(p, 'admin', 'admin');
  await click(p, '#nav a[data-v="statistics"]');
  await p.waitForSelector('.tiles');
  const path = (await pageApi(p, '/admin/stats')).disk.path;
  assert((await p.$$eval('.panel h3', h => h.map(x => x.textContent))).includes(`Disk (${path})`), 'disk title uses server path');
  await p.close();
});

test('rotation: preview only, dropped when leaving, stored on Save changes', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const ph = await p.evaluate(() => S.photos[0]);
  await click(p, '.card[data-i="0"]');
  await p.waitForSelector('#rotR');
  // small buttons next to the dimensions
  eq(await p.$eval('#rotR', b => b.closest('dd').previousElementSibling.textContent), 'Dimensions', 'placed in the details');
  // preview: turned on screen, nothing saved
  await click(p, '#rotR');
  eq(await p.$eval('#lbRot', e => e.style.rotate), '90deg', 'preview rotated');
  assert((await text(p, '#rotNote')).includes('not saved'), 'unsaved note');
  eq((await pageApi(p, '/photos/' + ph.id)).rotation, 0, 'not stored yet');
  // keyboard: R right, Shift+R left
  await p.keyboard.press('r');
  eq(await p.$eval('#lbRot', e => e.style.rotate), '180deg', 'R rotates right');
  await p.keyboard.down('Shift'); await p.keyboard.press('R'); await p.keyboard.up('Shift');
  eq(await p.$eval('#lbRot', e => e.style.rotate), '90deg', 'Shift+R rotates left');
  // leaving the photo drops the preview
  await p.keyboard.press('ArrowRight'); await sleep(300);
  await p.keyboard.press('ArrowLeft'); await sleep(300);
  eq(await p.$eval('#lbRot', e => e.style.rotate), '0deg', 'preview dropped');
  eq((await pageApi(p, '/photos/' + ph.id)).rotation, 0, 'still not stored');
  // album choice is also only stored on Save
  const alb = (await pageApi(p, '/albums', { body: { name: 'RotAlb' } })).id;
  await p.evaluate(() => { S.albumsAt = 0; renderInfo(); }); await sleep(500);
  await p.select('#iForm select[name=album_id]', String(alb));
  eq((await pageApi(p, '/photos/' + ph.id)).album_id, ph.album_id, 'album not stored before Save');
  // rotate + Save changes stores both
  await click(p, '#rotL');
  await p.$eval('#iForm', f => f.requestSubmit());
  await waitFor(p, id => S.photos.find(x => x.id === id).rotation === 270, ph.id);
  const saved = await pageApi(p, '/photos/' + ph.id);
  eq([saved.rotation, saved.album_id], [270, alb], 'rotation and album saved together');
  eq([saved.width, saved.height], [ph.height, ph.width], 'width/height swapped');
  eq(await p.$eval('#lbRot', e => e.style.rotate), '270deg', 'saved rotation shown (by CSS)');
  assert(!(await text(p, '#rotNote')), 'no "not saved" note any more');
  eq(await p.$eval('.card[data-i="0"] img', i => i.style.rotate), '270deg', 'grid thumbnail turned');
  assert(await p.$eval('.card[data-i="0"] img', i => !i.src.includes('?')), 'same file URL as before (served unchanged)');
  // on screen the photo is really turned (landscape test image -> portrait footprint)
  const r = await p.$eval('#lbImg', i => { const b = i.getBoundingClientRect(); return [b.width, b.height]; });
  eq(r[0] < r[1], ph.width > ph.height, 'orientation on screen');
  await pageApi(p, '/photos/' + ph.id, { method: 'PATCH', body: { rotation: 0, album_id: ph.album_id || 0 } });
  await p.close();
});

test('rotation: a turned photo stays centred (equal bands top/bottom and left/right)', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  // a portrait photo: taller than the stage once its width limit is swapped for the preview
  await uploadGenerated(p, 1, { prefix: 'portrait' });
  await p.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 600; c.height = 1100;
    const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 600, 1100); g.fillStyle = '#fff'; g.fillRect(100, 100, 50, 900);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    await uploadModal(); await uploadFiles([new File([blob], 'tall.png', { type: 'image/png' })]);
  });
  await p.goto(URL); await p.waitForSelector('.card');
  const i = await p.evaluate(() => S.photos.findIndex(x => x.original_name === 'tall.png'));
  await click(p, `.card[data-i="${i}"]`);
  await waitFor(p, () => document.querySelector('#lbImg').src.includes('/file') && document.querySelector('#lbImg').complete);
  const gaps = () => p.evaluate(() => {
    const s = document.querySelector('.lb-stage').getBoundingClientRect(), r = document.querySelector('#lbImg').getBoundingClientRect();
    return { top: r.top - s.top, bottom: s.bottom - r.bottom, left: r.left - s.left, right: s.right - r.right, w: r.width, h: r.height };
  });
  const centred = (g, label) => {
    assert(Math.abs(g.top - g.bottom) <= 2, `${label}: top ${g.top} vs bottom ${g.bottom}`);
    assert(Math.abs(g.left - g.right) <= 2, `${label}: left ${g.left} vs right ${g.right}`);
    assert(g.top >= -1 && g.left >= -1, `${label}: fits inside the stage`);
  };
  let g = await gaps(); centred(g, 'portrait'); assert(g.h > g.w, 'portrait shape');
  for (const turns of [1, 2, 3]) {
    await p.keyboard.press('r'); await sleep(450);
    g = await gaps(); centred(g, `preview ${turns * 90}°`);
    eq(g.w > g.h, turns % 2 === 1, `shape after ${turns * 90}°`);
  }
  await p.keyboard.press('r'); await sleep(450);   // back to 0
  await p.keyboard.press('r'); await sleep(450);   // 90 again, then save
  await p.$eval('#iForm', f => f.requestSubmit());
  await waitFor(p, () => S.photos[S.idx].rotation === 90 && document.querySelector('#lbImg').complete);
  await sleep(300);
  g = await gaps(); centred(g, 'saved 90°'); assert(g.w > g.h, 'landscape after save');
  // zoom still anchors on the point under the cursor
  const box = await (await p.$('#lbImg')).boundingBox();
  const pt = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.4 };
  const rel = await p.evaluate(pt => { const r = document.querySelector('#lbImg').getBoundingClientRect(); return [(pt.x - r.left) / r.width, (pt.y - r.top) / r.height]; }, pt);
  await p.mouse.move(pt.x, pt.y);
  for (let k = 0; k < 3; k++) { await p.mouse.wheel({ deltaY: -100 }); await sleep(60); }
  const after = await p.evaluate(pt => { const r = document.querySelector('#lbImg').getBoundingClientRect(); return [(pt.x - r.left) / r.width, (pt.y - r.top) / r.height]; }, pt);
  assert(Math.abs(after[0] - rel[0]) < 0.02 && Math.abs(after[1] - rel[1]) < 0.02, `zoom anchor moved: ${rel} -> ${after}`);
  await pageApi(p, '/photos/' + (await p.evaluate(() => S.photos[S.idx].id)), { method: 'PATCH', body: { rotation: 0 } });
  await p.close();
});

test('browsing is instant: no size jump from thumbnail to photo, no turning animation', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  // one rotated photo in the middle of the list
  const target = await p.evaluate(() => S.photos[1]);
  await pageApi(p, '/photos/' + target.id, { method: 'PATCH', body: { rotation: 90 } });
  await p.goto(URL); await p.waitForSelector('.card');
  // slow down full-size images so the thumbnail placeholder is visible for a while
  await p.setRequestInterception(true);
  p.on('request', r => { if (/\/api\/photos\/\d+\/file$/.test(r.url())) setTimeout(() => r.continue().catch(() => {}), 700); else r.continue().catch(() => {}); });
  await click(p, '.card[data-i="0"]');
  await waitFor(p, () => document.querySelector('#lbImg').src.includes('/file') && document.querySelector('#lbImg').complete, null, 10000);
  const size = () => p.$eval('#lbImg', i => { const b = i.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), i.src.includes('/thumb') ? 'thumb' : 'file']; });
  await p.keyboard.press('ArrowRight');
  const first = await size();
  await waitFor(p, () => document.querySelector('#lbImg').src.includes('/file') && document.querySelector('#lbImg').complete, null, 10000);
  const last = await size();
  assert(Math.abs(first[0] - last[0]) <= 1 && Math.abs(first[1] - last[1]) <= 1, `size jump ${first} -> ${last}`);
  // the rotated photo is shown turned immediately, without an animation
  eq(await p.$eval('#lbRot', e => [e.style.rotate, e.classList.contains('spin')]), ['90deg', false], 'turned at once, no spin');
  eq(last[0] < last[1], target.width > target.height, 'footprint turned');
  // the neighbour was preloaded: going back shows the full photo straight away
  await p.keyboard.press('ArrowLeft');
  assert((await size())[2] === 'file', 'previous photo comes from the preload, not the thumbnail');
  await p.setRequestInterception(false);
  await pageApi(p, '/photos/' + target.id, { method: 'PATCH', body: { rotation: 0 } });
  await p.close();
});

test('rotated photo in the grid and in the slideshow', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const ph = await p.evaluate(() => S.photos[0]);
  const turned = ((ph.rotation || 0) + 90) % 360;   // one quarter turn from wherever it is now
  await pageApi(p, '/photos/' + ph.id, { method: 'PATCH', body: { rotation: turned } });
  const st = await pageApi(p, '/me/settings');
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, slideshow_effect: 'slide', slideshow_interval: 60 } });
  await p.goto(URL); await p.waitForSelector('.card .rimg');
  // grid: the card has the turned shape and the image fills it
  const g = await p.$eval('.card[data-i="0"]', c => { const b = c.querySelector('.rimg').getBoundingClientRect(), i = c.querySelector('img').getBoundingClientRect(); return [b.width, b.height, i.width, i.height]; });
  assert(Math.abs(g[0] - g[2]) <= 2 && Math.abs(g[1] - g[3]) <= 2, 'image fills the turned card: ' + g);
  eq(g[0] < g[1], ph.width > ph.height, 'card shape turned');
  // slideshow: inner image turned, footprint inside the window
  await click(p, '.card[data-i="0"]'); await p.waitForSelector('#iPlay'); await click(p, '#iPlay');
  await waitFor(p, () => document.querySelector('.ss-img.show img')?.complete && document.querySelector('.ss-img.show img').naturalWidth > 0);
  await sleep(1200);   // let the slide-in animation finish
  const ss = await p.$eval('.ss-img.show img', i => { const b = i.getBoundingClientRect(); return [i.style.rotate, Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; });
  eq(ss[0], turned ? turned + 'deg' : '', 'slideshow image turned');
  eq([ss[1], ss[2], ss[3], ss[4]], [0, 0, 1440, 900], 'turned box covers exactly the window');
  await p.keyboard.press('Escape');
  await pageApi(p, '/photos/' + ph.id, { method: 'PATCH', body: { rotation: ph.rotation || 0 } });
  await pageApi(p, '/me/settings', { method: 'PUT', body: st });
  await p.close();
});

test('regression: browser shortcuts (Ctrl/Cmd) and open dialogs never trigger viewer actions', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const ph = await p.evaluate(() => S.photos[0]);
  await click(p, '.card[data-i="0"]'); await p.waitForSelector('#rotR');
  for (const k of ['f', 'r', 's', 'i']) { await p.keyboard.down('Control'); await p.keyboard.press(k); await p.keyboard.up('Control'); }
  await sleep(500);
  eq((await pageApi(p, '/photos/' + ph.id)).favorite, ph.favorite, 'Ctrl+F did not toggle the favourite');
  eq(await p.evaluate(() => [S.rotPending, SS.on, document.querySelector('#lightbox').classList.contains('noinfo')]), [0, false, false], 'Ctrl+R/S/I ignored');
  // a dialog over the viewer takes the keys
  await p.evaluate(() => passwordModal()); await p.waitForSelector('#pwForm');
  await p.$eval('#pwForm input[name=current]', e => e.blur());
  await p.keyboard.press('r'); await p.keyboard.press('f'); await sleep(300);
  eq(await p.evaluate(() => S.rotPending), 0, 'no rotation behind the dialog');
  eq((await pageApi(p, '/photos/' + ph.id)).favorite, ph.favorite, 'no favourite behind the dialog');
  await p.keyboard.press('Escape');
  assert(!(await visible(p, '#modal')), 'Esc closes the dialog');
  assert(await visible(p, '#lightbox'), 'viewer stays open');
  await p.close();
});

test('regression: saving one photo keeps the unsaved turn of the next one', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const id0 = await p.evaluate(() => S.photos[0].id);
  // slow PATCH responses so the user is already on the next photo when the answer comes
  await p.setRequestInterception(true);
  p.on('request', r => { if (r.method() === 'PATCH') setTimeout(() => r.continue().catch(() => {}), 800); else r.continue().catch(() => {}); });
  await click(p, '.card[data-i="0"]'); await p.waitForSelector('#iForm');
  await p.$eval('#iForm input[name=title]', e => { e.value = 'Saved first'; });
  await p.$eval('#iForm', f => f.requestSubmit());
  await p.keyboard.press('ArrowRight'); await sleep(200);
  await p.keyboard.press('r');
  await sleep(1200);   // the save of photo 0 has come back by now
  eq(await p.evaluate(() => S.rotPending), 90, 'pending turn of the next photo kept');
  eq(await p.$eval('#lbRot', e => e.style.rotate), ((await p.evaluate(() => S.photos[S.idx].rotation)) + 90) + 'deg', 'still shown turned');
  assert((await text(p, '#rotNote')).includes('not saved'), 'note still shown');
  eq((await pageApi(p, '/photos/' + id0)).title, 'Saved first', 'first photo saved');
  await p.setRequestInterception(false);
  await p.close();
});

test('regression: slideshow re-fits a turned photo when the window size changes', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  const ph = await p.evaluate(() => S.photos[0]);
  const st = await pageApi(p, '/me/settings');
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...st, slideshow_effect: 'none', slideshow_interval: 60 } });
  await pageApi(p, '/photos/' + ph.id, { method: 'PATCH', body: { rotation: ((ph.rotation || 0) + 90) % 360 } });
  await p.goto(URL); await p.waitForSelector('.card');
  await click(p, '.card[data-i="0"]'); await p.waitForSelector('#iPlay'); await click(p, '#iPlay');
  await waitFor(p, () => document.querySelector('.ss-img.show img')?.complete);
  await p.setViewport({ width: 1000, height: 700 }); await sleep(400);
  const b = await p.$eval('.ss-img.show img', i => { const r = i.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; });
  eq(b, [0, 0, 1000, 700], 'turned box follows the new window size');
  await p.keyboard.press('Escape');
  await pageApi(p, '/photos/' + ph.id, { method: 'PATCH', body: { rotation: ph.rotation || 0 } });
  await pageApi(p, '/me/settings', { method: 'PUT', body: st });
  await p.close();
});

test('viewer keeps at most 8 preloaded photos while browsing far', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  await click(p, '.card[data-i="0"]');
  const n = await p.evaluate(() => S.photos.length);
  for (let k = 0; k < Math.min(n - 1, 12); k++) { await p.keyboard.press('ArrowRight'); await sleep(60); }
  assert(await p.evaluate(() => preloaded.size) <= 8, 'preload cache bounded');
  await p.close();
});

test('timeline: months by date taken, counts, scrubber jumps', async () => {
  const p = await freshUser('tina');
  await uploadExif(p, [
    { name: 'spring-a', date: '2021:03:10 10:00:00', make: 'Nikon' },
    { name: 'spring-b', date: '2021:03:25 18:30:00', make: 'Canon' },
    { name: 'summer', date: '2019:08:01 12:00:00', make: 'Canon' },
    { name: 'winter', date: '2020:12:24 20:00:00', make: 'Nikon' },
  ]);
  await click(p, '#nav a[data-v="timeline"]');
  await waitFor(p, () => document.querySelectorAll('.tl-month').length === 3 && document.querySelectorAll('#tlScrub a').length === 3);
  eq(await p.$$eval('.tl-month', s => s.map(x => [x.dataset.m, x.querySelectorAll('.card').length])), [['2021-03', 2], ['2020-12', 1], ['2019-08', 1]], 'months, newest first');
  assert((await p.$eval('.tl-month h2', h => h.textContent)).includes('2 photos'), 'month header with count');
  eq(await p.$$eval('#tlScrub b', b => b.map(x => x.textContent)), ['2021', '2020', '2019'], 'years in the scrubber');
  eq(await p.$eval('#sort', e => e.disabled), true, 'sort fixed to date taken');
  // inside a month the order is by date taken
  eq(await p.$$eval('.tl-month[data-m="2021-03"] .card', c => c.map(x => S.photos[+x.dataset.i].original_name)), ['spring-b.jpg', 'spring-a.jpg'], 'order in month');
  // jump to 2019-08 from the scrubber
  await click(p, '#tlScrub a[data-jump="2019-08"]'); await sleep(400);
  const pos = await p.evaluate(() => { const m = document.querySelector('.main'); return [document.querySelector('#m-2019-08').getBoundingClientRect().top, m.scrollTop, m.scrollHeight - m.clientHeight]; });
  assert(pos[0] < 250 || Math.abs(pos[1] - pos[2]) <= 2, 'scrolled to the month (or to the end of a short page): ' + pos);
  assert(await p.$eval('#tlScrub a[data-jump="2019-08"]', a => a.classList.contains('on')), 'month highlighted');
  // the viewer and selection work in the timeline too
  await click(p, '.tl-month[data-m="2020-12"] .card');
  assert(await visible(p, '#lightbox'), 'viewer opens from the timeline');
  await p.keyboard.press('Escape');
  await p.close();
});

test('map: photos with GPS as markers, popup opens the photo, filters apply', async () => {
  const p = await freshUser('mara');
  await uploadExif(p, [
    { name: 'bratislava', date: '2022:05:01 10:00:00', make: 'Nikon', lat: 48.1486, lon: 17.1077 },
    { name: 'kosice', date: '2022:06:01 10:00:00', make: 'Canon', lat: 48.7164, lon: 21.2611 },
    { name: 'rio', date: '2022:07:01 10:00:00', make: 'Canon', lat: -22.9068, lon: -43.1729 },
    { name: 'nowhere', date: '2022:08:01 10:00:00', make: 'Canon' },
  ]);
  const located = (await pageApi(p, '/photos/map')).photos;
  eq(located.map(x => x.original_name), ['rio.jpg', 'kosice.jpg', 'bratislava.jpg'], 'only located photos');
  const rio = located[0];
  assert(Math.abs(rio.lat + 22.9068) < 1e-3 && Math.abs(rio.lon + 43.1729) < 1e-3, 'south/west coordinates');
  await click(p, '#nav a[data-v="map"]');
  await waitFor(p, () => window.L && document.querySelectorAll('.leaflet-marker-icon').length > 0, null, 20000);
  assert((await text(p, '#mapSub')).startsWith('3 photos with a GPS position'), await text(p, '#mapSub'));
  // open a popup and the photo from it
  // zoom in on Rio like a user would, then click its marker
  await p.evaluate(r => S.map.setView([r.lat, r.lon], 15, { animate: false }), rio);
  await waitFor(p, () => document.querySelector('.leaflet-marker-icon[title="rio"]'), null, 10000);
  await click(p, '.leaflet-marker-icon[title="rio"]');
  await waitFor(p, () => document.querySelector('.leaflet-popup .map-pop'), null, 10000);
  assert((await text(p, '.leaflet-popup .map-pop b')) === 'rio', 'popup shows the photo');
  await click(p, '.leaflet-popup [data-open]');
  await waitFor(p, () => !document.querySelector('#lightbox').classList.contains('hidden'));
  eq(await p.evaluate(() => S.photos[S.idx].original_name), 'rio.jpg', 'popup opens that photo');
  await p.keyboard.press('Escape');
  // search narrows the map
  await p.$eval('#search', e => { e.value = 'nikon'; e.dispatchEvent(new Event('input')); });
  await waitFor(p, () => document.querySelector('#mapSub')?.textContent.startsWith('1 photo with'), null, 10000);
  await p.close();
});

test('filters: panel, date range, camera, format, album/tags/location, badge, clear', async () => {
  const p = await freshUser('fred');
  await uploadExif(p, [
    { name: 'n1', date: '2024:01:10 10:00:00', make: 'Nikon', lat: 48.1, lon: 17.1 },
    { name: 'n2', date: '2024:02:10 10:00:00', make: 'Nikon' },
    { name: 'c1', date: '2023:06:10 10:00:00', make: 'Canon' },
  ]);
  await uploadGenerated(p, 1, { prefix: 'plainpng' });
  await p.goto(URL); await p.waitForSelector('.card');
  const total = await p.evaluate(() => S.total);
  eq(total, 4, 'all photos');
  await click(p, '#filterBtn'); await p.waitForSelector('#filters select[name=camera]');
  const cams = await p.$$eval('#filters select[name=camera] option', o => o.map(x => x.textContent));
  assert(cams.includes('Nikon (2)') && cams.includes('Canon (1)') && cams.includes('Unknown (1)'), 'camera choices: ' + cams);
  const setF = async (name, v) => { await p.evaluate((n, v) => { const e = document.querySelector(`#filters [name=${n}]`); if (e.type === 'checkbox') e.checked = v; else e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, name, v); await waitFor(p, () => !S.loading); await sleep(250); };
  const shown = () => p.evaluate(() => S.photos.map(x => x.original_name).sort());
  await setF('camera', 'Nikon');
  eq(await shown(), ['n1.jpg', 'n2.jpg'], 'camera');
  eq(await text(p, '#filterCount'), '1', 'badge');
  await setF('from', '01-02-2024');
  eq(await shown(), ['n2.jpg'], 'camera + from');
  eq(await text(p, '#filterCount'), '2', 'badge 2');
  await setF('from', ''); await setF('camera', '');
  await setF('has_gps', true);
  eq(await shown(), ['n1.jpg'], 'with location');
  await setF('has_gps', false);
  await setF('mime', 'image/png');
  eq(await shown(), ['plainpng-1.png'], 'format');
  await setF('mime', '');
  // not in an album / without tags
  const n1 = (await pageApi(p, '/photos?q=n1')).photos[0].id;
  const alb = (await pageApi(p, '/albums', { body: { name: 'FA' } })).id;
  await pageApi(p, '/photos/album', { body: { ids: [n1], album_id: alb } });
  await pageApi(p, '/photos/' + n1, { method: 'PATCH', body: { tags: ['x'] } });
  await setF('no_album', true);
  eq((await shown()).length, 3, 'not in an album');
  await setF('untagged', true);
  eq((await shown()).length, 3, 'without tags (n1 has a tag and an album)');
  await setF('to', '01-01-2020');
  assert((await text(p, '.empty h3')) === 'Nothing found', 'empty state with filters');
  // filters also apply to the timeline and the export
  await click(p, '#fClear'); await waitFor(p, () => !S.loading); await sleep(250);
  eq(await p.evaluate(() => S.total), 4, 'cleared');
  assert(!(await visible(p, '#filterCount')), 'badge hidden');
  await setF('camera', 'Canon');
  await click(p, '#nav a[data-v="timeline"]'); await waitFor(p, () => document.querySelectorAll('.tl-month').length > 0);
  eq(await p.$$eval('.tl-month', s => s.map(x => x.dataset.m)), ['2023-06'], 'timeline filtered');
  const zip = await p.evaluate(() => fetch('/api/export?' + listParams()).then(r => r.status));
  eq(zip, 200, 'export with filters');
  await p.close();
});

test('filters: dates are entered and shown as dd-mm-yyyy', async () => {
  const p = await freshUser('dora');
  await uploadExif(p, [
    { name: 'd1', date: '2024:02:01 09:00:00', make: 'Nikon' },
    { name: 'd2', date: '2024:02:29 23:30:00', make: 'Nikon' },
    { name: 'd3', date: '2024:03:01 00:10:00', make: 'Nikon' },
  ]);
  await p.goto(URL); await p.waitForSelector('.card');
  await click(p, '#filterBtn'); await p.waitForSelector('#filters input[name=from]');
  eq(await p.$eval('#filters input[name=from]', e => [e.type, e.placeholder]), ['text', 'dd-mm-yyyy'], 'text field with dd-mm-yyyy hint');
  const type = async (name, v) => { await p.$eval(`#filters input[name=${name}]`, (e, v) => { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, v); await waitFor(p, () => !S.loading); await sleep(250); };
  const shown = () => p.evaluate(() => S.photos.map(x => x.original_name).sort());
  // other ways of typing are accepted and shown normalised
  await type('from', '1.2.2024');
  eq(await p.$eval('#filters input[name=from]', e => e.value), '01-02-2024', 'normalised to dd-mm-yyyy');
  eq(await p.evaluate(() => S.f.from), '2024-02-01', 'sent to the server as ISO');
  await type('to', '29-02-2024');
  eq(await shown(), ['d1.jpg', 'd2.jpg'], 'both ends inclusive (29-02 23:30 included, 01-03 excluded)');
  // invalid date: refused, marked, previous filter kept
  await type('to', '31-02-2024');
  assert(await p.$eval('#filters input[name=to]', e => e.classList.contains('invalid')), 'marked invalid');
  assert((await toasts(p)).some(t => t.includes('dd-mm-yyyy')), 'hint shown');
  eq(await p.evaluate(() => S.f.to), '2024-02-29', 'previous value kept');
  eq(await shown(), ['d1.jpg', 'd2.jpg'], 'list unchanged');
  await type('to', '');
  eq(await shown(), ['d1.jpg', 'd2.jpg', 'd3.jpg'], 'empty clears that bound');
  // values survive closing/reopening the panel, in dd-mm-yyyy
  await click(p, '#filterBtn'); await click(p, '#filterBtn'); await p.waitForSelector('#filters input[name=from]');
  eq(await p.$eval('#filters input[name=from]', e => e.value), '01-02-2024', 'shown again as dd-mm-yyyy');
  await p.close();
});

test('map works without internet: built-in country map, markers, notice', async () => {
  const p = await freshUser('olga');
  await uploadExif(p, [
    { name: 'paris', date: '2022:05:01 10:00:00', make: 'Nikon', lat: 48.8566, lon: 2.3522 },
    { name: 'tokyo', date: '2022:06:01 10:00:00', make: 'Nikon', lat: 35.6762, lon: 139.6503 },
  ]);
  // cut the internet: every request that does not go to the app fails
  const app = new globalThis.URL(URL).host, outside = [];
  await p.setRequestInterception(true);
  p.on('request', r => { const h = new globalThis.URL(r.url()).host; if (h && h !== app) { outside.push(h); r.abort().catch(() => {}); } else r.continue().catch(() => {}); });
  await click(p, '#nav a[data-v="map"]');
  await waitFor(p, () => window.L && document.querySelectorAll('.leaflet-marker-icon').length >= 2, null, 20000);
  await waitFor(p, () => document.querySelectorAll('.leaflet-base-pane path').length > 50, null, 20000);   // country shapes drawn
  await waitFor(p, () => !document.querySelector('#mapOffline').classList.contains('hidden'), null, 20000);
  assert((await text(p, '#mapOffline')).includes('Offline'), 'offline notice');
  eq([...new Set(outside)], ['tile.openstreetmap.org'], 'only map tiles are fetched from the internet');
  // the markers still open photos
  await p.evaluate(() => S.map.setView([48.8566, 2.3522], 12, { animate: false }));
  await waitFor(p, () => document.querySelector('.leaflet-marker-icon[title="paris"]'), null, 10000);
  await click(p, '.leaflet-marker-icon[title="paris"]');
  await waitFor(p, () => document.querySelector('.leaflet-popup [data-open]'));
  await click(p, '.leaflet-popup [data-open]');
  await waitFor(p, () => !document.querySelector('#lightbox').classList.contains('hidden'));
  await p.setRequestInterception(false);
  await p.close();
});

test('the whole app runs without internet (all scripts and styles are local)', async () => {
  const p = await newPage();
  const app = new globalThis.URL(URL).host, outside = [], failedLocal = [], errors = [];
  await p.setRequestInterception(true);
  p.on('request', r => { const h = new globalThis.URL(r.url()).host; if (h && h !== app) { outside.push(r.url()); r.abort().catch(() => {}); } else r.continue().catch(() => {}); });
  p.on('requestfailed', r => { if (new globalThis.URL(r.url()).host === app) failedLocal.push(r.url()); });
  p.on('response', r => { if (new globalThis.URL(r.url()).host === app && r.status() >= 500) failedLocal.push(r.status() + ' ' + r.url()); });
  p.on('pageerror', e => errors.push(e.message));
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  for (const v of ['timeline', 'favorites', 'albums', 'settings', 'photos']) { await click(p, `#nav a[data-v="${v}"]`); await sleep(600); }
  await click(p, '#filterBtn'); await sleep(400);
  await p.waitForSelector('.card');
  await click(p, '.card[data-i="0"]'); await sleep(800);
  await click(p, '#iExif'); await sleep(400);
  await click(p, '#iPlay'); await sleep(1200); await p.keyboard.press('Escape');
  await click(p, '#lbClose');
  await click(p, '#uploadBtn'); await sleep(400); await p.keyboard.press('Escape');
  await click(p, '#nav a[data-v="map"]'); await sleep(2500);
  eq(errors, [], 'no script errors');
  eq(failedLocal, [], 'every local request worked');
  assert(outside.every(u => u.startsWith('https://tile.openstreetmap.org/')), 'nothing but map tiles from outside: ' + outside.filter(u => !u.startsWith('https://tile.openstreetmap.org/')).slice(0, 3));
  await p.setRequestInterception(false);
  await p.close();
});

test('regression: a slow photo list never draws over the page the user went to', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await p.waitForSelector('.card');
  await p.setRequestInterception(true);
  p.on('request', r => { if (r.url().includes('/api/photos?')) setTimeout(() => r.continue().catch(() => {}), 1200); else r.continue().catch(() => {}); });
  for (const target of ['albums', 'settings', 'map']) {
    await click(p, '#nav a[data-v="photos"]');          // starts a slow list request
    await sleep(100);
    await click(p, `#nav a[data-v="${target}"]`);        // ... and the user moves on
    await sleep(1800);                                  // the list answer arrives now
    const h1 = await text(p, '#content h1');
    eq(h1, { albums: 'Albums', settings: 'Settings', map: 'Map' }[target], `${target} page stays`);
  }
  await p.setRequestInterception(false);
  await p.close();
});

test('map source in Settings: offline map never contacts the internet, online uses OpenStreetMap', async () => {
  const p = await freshUser('mona');
  await uploadExif(p, [
    { name: 'vienna', date: '2022:05:01 10:00:00', make: 'Nikon', lat: 48.2082, lon: 16.3738 },
    { name: 'oslo', date: '2022:06:01 10:00:00', make: 'Nikon', lat: 59.9139, lon: 10.7522 },
  ]);
  // count (and cut) every request that leaves the app, so the test doesn't depend on the internet
  const app = new globalThis.URL(URL).host, outside = [];
  await p.setRequestInterception(true);
  p.on('request', r => { const h = new globalThis.URL(r.url()).host; if (h && h !== app) { outside.push(h); r.abort().catch(() => {}); } else r.continue().catch(() => {}); });
  // Settings: the new panel, saved on change
  await click(p, '#nav a[data-v="settings"]');
  await p.waitForSelector('#mapForm select[name=map_mode]');
  eq(await p.$eval('#mapForm select[name=map_mode]', e => e.value), 'online', 'online by default');
  await p.select('#mapForm select[name=map_mode]', 'offline');
  await waitFor(p, () => [...document.querySelectorAll('.toast')].some(t => t.textContent === 'Saved'));
  eq((await pageApi(p, '/me/settings')).map_mode, 'offline', 'stored');
  // offline map: built-in shapes, markers, no tiles at all, no "can't load tiles" note
  await click(p, '#nav a[data-v="map"]');
  await waitFor(p, () => window.L && document.querySelectorAll('.leaflet-marker-icon').length >= 2 && document.querySelectorAll('.leaflet-base-pane path').length > 50, null, 20000);
  await sleep(1500);
  eq(await p.$eval('#map', e => e.dataset.mode), 'offline', 'offline mode');
  eq(outside.length, 0, 'no request to the internet: ' + [...new Set(outside)]);
  eq(await p.$$eval('.leaflet-tile', t => t.length), 0, 'no tile images');
  assert(!(await exists(p, '#mapOffline')), 'no fallback note in offline mode');
  assert((await text(p, '.leaflet-control-attribution')).includes('offline map'), 'attribution says offline');
  eq(await p.evaluate(() => S.map.getMaxZoom()), 10, 'zoom limited to what the built-in map can show');
  // markers and the viewer still work
  await p.evaluate(() => S.map.setView([48.2082, 16.3738], 10, { animate: false }));
  await waitFor(p, () => document.querySelector('.leaflet-marker-icon[title="vienna"]'));
  await click(p, '.leaflet-marker-icon[title="vienna"]');
  await waitFor(p, () => document.querySelector('.leaflet-popup [data-open]'));
  await click(p, '.leaflet-popup [data-open]');
  await waitFor(p, () => !document.querySelector('#lightbox').classList.contains('hidden'));
  await p.keyboard.press('Escape');
  // switch back to online in Settings: the map asks OpenStreetMap for tiles again
  await click(p, '#nav a[data-v="settings"]'); await p.waitForSelector('#mapForm');
  await p.select('#mapForm select[name=map_mode]', 'online');
  await waitFor(p, async () => true); await sleep(600);
  eq((await pageApi(p, '/me/settings')).map_mode, 'online', 'stored');
  await click(p, '#nav a[data-v="map"]');
  await waitFor(p, () => document.querySelector('#map')?.dataset.mode === 'online', null, 20000);
  await sleep(1500);
  assert(outside.includes('tile.openstreetmap.org'), 'online mode requests OpenStreetMap tiles');
  eq([...new Set(outside)], ['tile.openstreetmap.org'], 'and nothing else from outside');
  await p.setRequestInterception(false);
  await p.close();
});

test('regression: date taken is the camera time, not shifted by the browser time zone', async () => {
  const p = await freshUser('zara');
  await p.emulateTimezone('Europe/Bratislava');   // UTC+1 in winter, +2 in summer
  await uploadExif(p, [{ name: 'evening', date: '2024:07:15 19:20:00', make: 'Nikon' }]);
  await p.goto(URL); await p.waitForSelector('.card');
  assert((await text(p, '.card .ov small')).includes('19:20'), 'card: ' + (await text(p, '.card .ov small')));
  await click(p, '.card[data-i="0"]'); await p.waitForSelector('.meta');
  const taken = await p.$$eval('.meta dt', dts => dts.find(d => d.textContent === 'Taken').nextElementSibling.textContent);
  assert(taken.includes('Jul 15, 2024') && taken.includes('19:20'), 'viewer: ' + taken);
  await p.close();
});

test('regression: timeline month counts follow the active filter', async () => {
  const p = await freshUser('tara');
  await uploadExif(p, [
    { name: 'a', date: '2021:03:10 10:00:00', make: 'Nikon' },
    { name: 'b', date: '2021:03:11 10:00:00', make: 'Canon' },
    { name: 'c', date: '2021:03:12 10:00:00', make: 'Canon' },
  ]);
  await click(p, '#nav a[data-v="timeline"]');
  await waitFor(p, () => document.querySelector('.tl-month h2 small')?.textContent === '3 photos');
  await click(p, '#filterBtn'); await p.waitForSelector('#filters select[name=camera]');
  await p.select('#filters select[name=camera]', 'Canon');
  await waitFor(p, () => document.querySelectorAll('.tl-month .card').length === 2);
  await waitFor(p, () => document.querySelector('.tl-month h2 small')?.textContent === '2 photos', null, 5000);
  eq(await p.$$eval('.tl-month h2 small', x => x.length), 1, 'one count per header');
  await p.close();
});

test('regression: quick search changes on the map end with the newest result, one map', async () => {
  const p = await freshUser('mila');
  await uploadExif(p, [
    { name: 'graz', date: '2022:05:01 10:00:00', make: 'Nikon', lat: 47.07, lon: 15.44 },
    { name: 'brno', date: '2022:05:02 10:00:00', make: 'Canon', lat: 49.19, lon: 16.61 },
  ]);
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...(await pageApi(p, '/me/settings')), map_mode: 'offline' } });
  await p.evaluate(async () => { S.settings = await api('/me/settings'); });
  await click(p, '#nav a[data-v="map"]');
  await waitFor(p, () => document.querySelectorAll('.leaflet-marker-icon').length >= 2, null, 20000);
  // the first map request (search "nikon") is slow; the user already typed "canon"
  await p.setRequestInterception(true);
  p.on('request', r => { if (r.url().includes('/api/photos/map') && r.url().includes('q=nikon')) setTimeout(() => r.continue().catch(() => {}), 1500); else r.continue().catch(() => {}); });
  await p.$eval('#search', e => { e.value = 'nikon'; e.dispatchEvent(new Event('input')); });
  await sleep(450);
  await p.$eval('#search', e => { e.value = 'canon'; e.dispatchEvent(new Event('input')); });
  await sleep(3000);
  eq(await p.evaluate(() => S.photos.map(x => x.original_name)), ['brno.jpg'], 'newest search wins');
  assert((await text(p, '#mapSub')).startsWith('1 photo with'), await text(p, '#mapSub'));
  eq(await p.$$eval('.leaflet-container', c => c.length), 1, 'exactly one map');
  eq((await toasts(p)).filter(t => /already initialized|error/i.test(t)), [], 'no errors');
  await p.setRequestInterception(false);
  await p.close();
});

test('regression: deleting from the map viewer keeps the map (position, other markers)', async () => {
  const p = await freshUser('dana');
  await uploadExif(p, [
    { name: 'lyon', date: '2022:05:01 10:00:00', make: 'Nikon', lat: 45.76, lon: 4.84 },
    { name: 'turin', date: '2022:05:02 10:00:00', make: 'Nikon', lat: 45.07, lon: 7.69 },
  ]);
  await pageApi(p, '/me/settings', { method: 'PUT', body: { ...(await pageApi(p, '/me/settings')), map_mode: 'offline' } });
  await p.evaluate(async () => { S.settings = await api('/me/settings'); });
  await click(p, '#nav a[data-v="map"]');
  await waitFor(p, () => document.querySelectorAll('.leaflet-marker-icon').length >= 2, null, 20000);
  await p.evaluate(() => { S.map.setView([45.4, 6.2], 8, { animate: false }); window.__map = S.map; });
  await waitFor(p, () => document.querySelector('.leaflet-marker-icon[title="lyon"]'));
  await click(p, '.leaflet-marker-icon[title="lyon"]');
  await waitFor(p, () => document.querySelector('.leaflet-popup [data-open]'));
  await click(p, '.leaflet-popup [data-open]');
  await waitFor(p, () => S.photos[S.idx]?.original_name === 'lyon.jpg');
  await sleep(800);   // the popup's auto-pan animation has finished
  const before = await p.evaluate(() => [S.map.getZoom(), +S.map.getCenter().lat.toFixed(3), +S.map.getCenter().lng.toFixed(3)]);   // after the popup's auto-pan
  await click(p, '#iDel'); await sleep(800);
  eq(await p.evaluate(() => S.map === window.__map), true, 'same map, not rebuilt');
  eq(await p.evaluate(() => [S.map.getZoom(), +S.map.getCenter().lat.toFixed(3), +S.map.getCenter().lng.toFixed(3)]), before, 'position kept');
  eq(await p.evaluate(() => S.photos.map(x => x.original_name)), ['turin.jpg'], 'photo list updated');
  await waitFor(p, () => !document.querySelector('.leaflet-marker-icon[title="lyon"]') && document.querySelector('.leaflet-marker-icon[title="turin"]'));
  // the remaining marker still opens the right photo
  await click(p, '.leaflet-marker-icon[title="turin"]');
  await waitFor(p, () => document.querySelector('.leaflet-popup [data-open]'));
  await click(p, '.leaflet-popup [data-open]');
  await waitFor(p, () => S.photos[S.idx]?.original_name === 'turin.jpg');
  assert((await text(p, '#mapSub')).startsWith('1 photo with'), await text(p, '#mapSub'));
  await p.close();
});

test('regression: an invalid date shows the filter that is really active', async () => {
  const p = await freshUser('ivo');
  await uploadExif(p, [{ name: 'x', date: '2024:02:10 10:00:00', make: 'N' }]);
  await p.goto(URL); await p.waitForSelector('.card');
  await click(p, '#filterBtn'); await p.waitForSelector('#filters input[name=from]');
  const type = async v => { await p.$eval('#filters input[name=from]', (e, v) => { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, v); await sleep(400); };
  await type('01-02-2024');
  await type('45-99-2024');
  eq(await p.$eval('#filters input[name=from]', e => e.value), '01-02-2024', 'the active value is shown again');
  eq(await p.evaluate(() => S.f.from), '2024-02-01', 'filter unchanged');
  await p.close();
});

test('regression: a jump in the timeline stops when the user switches view', async () => {
  const p = await newPage();
  await login(p, 'alice', 'alice123');
  await click(p, '#nav a[data-v="timeline"]'); await p.waitForSelector('.tl-month');
  const pages = [];
  p.on('request', r => { const u = r.url(); if (u.includes('/api/photos?') && /[?&]page=[1-9]/.test(u)) pages.push(u); });
  // pretend there are many more pages and jump to a month that never comes
  await p.evaluate(() => { S.hasMore = true; jumpToMonth('1900-01'); });
  await sleep(150);
  await click(p, '#nav a[data-v="favorites"]');
  const at = pages.length;
  await sleep(1500);
  assert(pages.length - at <= 1, `kept loading after leaving the timeline: ${pages.length - at} more pages`);
  eq(await text(p, '#content h1'), 'Favorites', 'favorites stay');
  await p.close();
});

test('regression: quick settings changes (accent + map) are both kept', async () => {
  const p = await freshUser('sami');
  await click(p, '#nav a[data-v="settings"]'); await p.waitForSelector('#mapForm');
  // slow down saves so they overlap
  await p.setRequestInterception(true);
  p.on('request', r => { if (r.method() === 'PUT') setTimeout(() => r.continue().catch(() => {}), 500); else r.continue().catch(() => {}); });
  await click(p, '#swatches [data-acc="teal"]');
  await p.select('#mapForm select[name=map_mode]', 'offline');
  await p.select('#prefForm select[name=paging]', 'pages');
  await sleep(2500);
  const st = await pageApi(p, '/me/settings');
  eq([st.accent, st.map_mode, st.paging], ['teal', 'offline', 'pages'], 'all three changes stored');
  await p.setRequestInterception(false);
  await p.close();
});

test('statistics page renders for admin', async () => {
  const p = await newPage();
  await login(p, 'admin', 'admin');
  await click(p, '#nav a[data-v="statistics"]');
  await p.waitForSelector('.tiles .tile');
  eq(await text(p, '.head h1'), 'Statistics', 'title');
  assert((await p.$$eval('.tile', t => t.length)) >= 8, 'tiles');
  await p.close();
});

// ======================================================================
(async () => {
  await waitForApp();
  // fixtures: a member account
  const admin = await apiLogin('admin', 'admin');
  const r = await api(admin, '/users', { body: { username: 'alice', password: 'alice123' } });
  if (r.status !== 200 && r.status !== 409) throw new Error('create user: ' + r.status);

  browser = await puppeteer.launch({ args: ['--no-sandbox'] });
  let failed = 0;
  for (const t of tests) {
    const start = Date.now();
    try {
      await t.fn();
      console.log(`  ✓ ${t.name} (${Date.now() - start} ms)`);
    } catch (e) {
      failed++;
      console.log(`  ✗ ${t.name}\n      ${e.message.split('\n')[0]}`);
    }
  }
  await browser.close();
  console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
