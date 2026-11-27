'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtSize = b => { const u = ['B','KB','MB','GB','TB','PB']; let i = 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return (i ? b.toFixed(i > 2 ? 2 : 1) : b) + ' ' + u[i]; };
// 24-hour clock everywhere, e.g. "Oct 16, 2026, 19:20"
const fmtDate = d => d ? new Date(d).toLocaleString(undefined, {year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}) : '—';
// "date taken" is the camera's wall-clock time from EXIF, stored as if it were UTC: show it unchanged,
// never shifted into the browser's time zone (19:20 on the camera is 19:20 here too)
const fmtTaken = d => d ? new Date(d).toLocaleString(undefined, {year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:'UTC'}) : '—';
const fmtPhotoDate = p => p.taken_at ? fmtTaken(p.taken_at) : fmtDate(p.uploaded_at);

/* ---------- icons (inline SVG, no emoji fonts needed) ---------- */
const ICONS = {
  image:'<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  heart:'<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
  albums:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  stats:'<path d="M3 3v18h18"/><path d="M7 16v-4M12 16V8M17 16v-7"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  lock:'<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  upload:'<path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2"/><path d="M12 12v9M8 16l4-4 4 4"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  map:'<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  folder:'<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
};
const ico = (n, size = 18) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`;

const S = { sel:new Set(), selecting:false, seed:'', settings:{sort:'added',page_size:60,paging:'infinite'}, me:null, view:'photos', album:null, q:'', sort:'', page:0, photos:[], hasMore:false, loading:false, albums:[], idx:-1 };

async function api(path, opt = {}) {
  const isForm = opt.body instanceof FormData;
  const r = await fetch('/api' + path, {
    method: opt.method || (opt.body ? 'POST' : 'GET'),
    headers: opt.body && !isForm ? {'Content-Type':'application/json'} : {},
    body: opt.body && !isForm ? JSON.stringify(opt.body) : opt.body,
  });
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('Please sign in'); }
  const d = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(d?.error || r.statusText);
  return d;
}
function toast(msg, err) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  $('#toasts').append(t); setTimeout(() => t.remove(), 4000);
}
const safe = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

/* ---------- accent colors ---------- */
const ACCENTS = {
  violet:['#7c5cff','#c084fc','Violet'], blue:['#3b82f6','#06b6d4','Blue'], cyan:['#0891b2','#22d3ee','Cyan'],
  teal:['#0d9488','#2dd4bf','Teal'], green:['#16a34a','#84cc16','Green'], amber:['#d97706','#facc15','Amber'],
  orange:['#ea580c','#fb923c','Orange'], rose:['#e11d48','#ec4899','Rose'], red:['#dc2626','#f97316','Red'], slate:['#475569','#94a3b8','Slate'],
};
function applyAccent(name) {
  const a = ACCENTS[name] || ACCENTS.violet, r = document.documentElement.style;
  r.setProperty('--accent', a[0]); r.setProperty('--accent2', a[1]); localStorage.accent = name;
}
applyAccent(localStorage.accent || 'violet');

/* ---------- auth ---------- */
function showLogin() { $('#app').classList.add('hidden'); $('#lightbox').classList.add('hidden'); $('#login').classList.remove('hidden'); }
$('#loginForm').onsubmit = async e => {
  e.preventDefault(); $('#loginErr').textContent = '';
  const f = new FormData(e.target);
  try { await api('/login', {body:{username:f.get('username'), password:f.get('password')}}); S.me = await api('/me'); e.target.reset(); start(); }
  catch (err) { $('#loginErr').textContent = err.message; }
};
$('#logoutBtn').onclick = safe(async () => { await api('/logout', {method:'POST'}); S.me = null; showLogin(); });

async function boot() {
  try { S.me = await api('/me'); start(); } catch { showLogin(); }
}
function start() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#meName').textContent = S.me.username; $('#meRole').textContent = S.me.is_admin ? 'Administrator' : 'Member';
  $('#avatar').textContent = S.me.username[0].toUpperCase();
  S.settings = S.me.settings; applyAccent(S.settings.accent); S.sort = S.settings.sort; $('#sort').value = S.sort;
  go('photos');
}

/* ---------- navigation ---------- */
const NAV = () => [
  ['photos','image','All photos'], ['timeline','clock','Timeline'], ['map','map','Map'], ['favorites','heart','Favorites'], ['albums','albums','Albums'],
  ['sec','Account'], ...(S.me.is_admin ? [['users','users','Users'], ['statistics','stats','Statistics']] : []), ['settings','settings','Settings'],
];
function renderNav() {
  $('#nav').innerHTML = NAV().map(n => n[0] === 'sec' ? `<div class="sec">${n[1]}</div>` :
    `<a data-v="${n[0]}" class="${S.view === n[0] || (n[0]==='albums' && S.view==='album') ? 'active' : ''}">${ico(n[1])}${n[2]}</a>`).join('');
  $('#nav').querySelectorAll('a').forEach(a => a.onclick = () => { $('.sidebar').classList.remove('open'); go(a.dataset.v); });
}
async function refreshStats() {
  try { const s = await api('/stats'); $('#stats').innerHTML = `${s.photos} photos · ${fmtSize(s.bytes)}${S.me.is_admin ? ' · all users' : ''}`; } catch {}
}
const LIST_VIEWS = ['photos', 'favorites', 'album', 'timeline'];
const FILTER_VIEWS = [...LIST_VIEWS, 'map'];
/** reload whatever photo view is on screen (after a search, filter change, upload, delete ...) */
function refreshView() { if (S.view === 'map') safe(renderMap)(); else if (LIST_VIEWS.includes(S.view)) loadPhotos(true); }
function go(view, album) {
  exitSelect();
  loadSeq++; S.loading = false;   // a list request still running for the previous view must not draw over the new one
  if (S.map) { S.map.remove(); S.map = null; }
  S.view = view; S.album = album ?? null; renderNav(); refreshStats();
  $('#sort').disabled = view === 'timeline' || view === 'map';   // timeline is always by date taken
  if (LIST_VIEWS.includes(view)) loadPhotos(true);
  else if (view === 'map') safe(renderMap)();
  else if (view === 'albums') renderAlbums();
  else if (view === 'users') renderUsers();
  else if (view === 'statistics') safe(renderStatistics)();
  else if (view === 'settings') renderSettings();
}

/* ---------- photos ---------- */
let observer;
const paged = () => S.settings.paging === 'pages' && S.view !== 'timeline';
function listParams() {
  const p = new URLSearchParams();
  if (S.q) p.set('q', S.q);
  p.set('sort', S.view === 'timeline' ? 'taken' : S.sort);
  for (const [k, v] of Object.entries(S.f || {})) if (v) p.set(k, v === true ? 'true' : v);
  if (S.sort === 'random') p.set('seed', S.seed);
  if (S.view === 'favorites') p.set('favorite', 'true');
  if (S.view === 'album') p.set('album', S.album.id);
  return p;
}
let loadSeq = 0;   // only the newest request may update the list (searches can finish out of order)
async function loadPhotos(reset, page) {
  const fresh = reset || page !== undefined;
  if (S.loading && !fresh) return;   // infinite scroll: one "load more" at a time
  if (fresh) {
    // a new result set: a selection made in the old one must not linger invisibly (and get deleted/moved)
    if (S.selecting) exitSelect();
    S.page = reset ? 0 : page;
    if (reset && !S.seed) S.seed = Math.random().toString(36).slice(2);
  }
  const my = ++loadSeq;
  S.loading = true;
  try {
    const p = listParams(); p.set('page', S.page);
    p.set('page_size', S.view === 'timeline' ? Math.max(120, S.settings.page_size) : S.settings.page_size);
    const d = await api('/photos?' + p);
    if (my !== loadSeq || !LIST_VIEWS.includes(S.view)) return;   // newer request, or the user went to another view
    if (fresh) S.photos = [];
    S.photos.push(...d.photos); S.hasMore = d.has_more; S.total = d.total; S.pages = d.pages; S.curPage = d.page;
    if (!paged()) S.page++;
    renderPhotos(fresh);
    if (page !== undefined) $('.main').scrollTo({top:0});
  } catch (e) { if (my === loadSeq) toast(e.message, true); }
  finally { if (my === loadSeq) S.loading = false; }
}
function card(p, i) {
  const ratio = p.width && p.height ? `width="${p.width}" height="${p.height}"` : '';
  return `<div class="card" data-i="${i}" style="animation-delay:${(i%20)*20}ms">
    ${cardImg(p, ratio)}
    ${S.me.is_admin && p.owner_id !== S.me.id ? `<span class="owner-chip">@${esc(p.owner)}</span>` : ''}
    <button class="fav ${p.favorite ? 'on' : ''}" data-fav="${i}" title="Favorite">♥</button>
    <div class="ov"><b>${esc(p.title || p.original_name)}</b><small>${fmtPhotoDate(p)}</small></div></div>`;
}
function renderPhotos(reset) {
  const c = $('#content');
  if (reset) {
    let title = 'All photos', sub = S.me.is_admin ? 'Every photo from every user' : 'Your photo library', extra = '';
    if (S.view === 'favorites') { title = 'Favorites'; sub = 'Photos you love'; }
    if (S.view === 'timeline') { title = 'Timeline'; sub = 'By date taken'; }
    if (S.view === 'album') {
      title = esc(S.album.name); sub = esc(S.album.description) || `${S.album.count} photos · by @${esc(S.album.owner)}`;
      extra = `<button class="btn sm" id="editAlbum">Edit</button><button class="btn sm danger" id="delAlbum">Delete album</button>`;
    }
    extra = `<div class="actions"><button class="btn sm ${S.selecting ? 'primary' : ''}" id="selBtn">${S.selecting ? '✕ Unselect' : '☑ Select'}</button><button class="btn sm" id="expBtn" title="Export all photos in this view">⤓ Export ZIP</button>${extra}</div>`;
    if (S.q) sub = `Results for “${esc(S.q)}”`;
    c.innerHTML = `<div class="head"><div><h1>${title}</h1><p class="muted">${sub} · ${S.total} photo${S.total === 1 ? '' : 's'}</p></div>${extra}</div>
      <div class="${S.view === 'timeline' ? 'timeline' : 'grid'} ${S.selecting ? 'selecting' : ''}" id="grid"></div>${S.view === 'timeline' ? '<nav class="tl-scrub" id="tlScrub"></nav>' : ''}
      <div class="pager" id="pager"></div><div class="sentinel" id="sentinel"></div>`;
    S.rendered = 0;
    if (S.view === 'timeline') { S.tl = null; safe(loadScrubber)(); }   // counts of the previous filter must not be shown
    $('#selBtn').onclick = () => S.selecting ? exitSelect() : enterSelect();
    $('#expBtn').onclick = () => exportZip(listParams());
    if (S.view === 'album') {
      $('#editAlbum').onclick = () => albumModal(S.album);
      $('#delAlbum').onclick = safe(async () => {
        if (!confirm('Delete this album? Photos will be kept.')) return;
        await api('/albums/' + S.album.id, {method:'DELETE'}); S.albumsAt = 0; toast('Album deleted'); go('albums');
      });
    }
    $('#grid').onclick = e => {
      const f = e.target.closest('[data-fav]');
      if (f) { e.stopPropagation(); return toggleFav(+f.dataset.fav, f); }
      const cd = e.target.closest('.card'); if (!cd) return;
      if (S.selecting) toggleSel(cd); else openLightbox(+cd.dataset.i);
    };
    observer?.disconnect();
    observer = new IntersectionObserver(es => { if (es[0].isIntersecting && S.hasMore && !paged()) loadPhotos(false); }, {rootMargin:'600px'});
    observer.observe($('#sentinel'));
  }
  const grid = $('#grid');
  if (!S.photos.length) {
    const filtered = S.q || filterCount();
    grid.outerHTML = `<div class="empty" id="grid"><div class="big">${ico('image', 56)}</div><h3>${filtered ? 'Nothing found' : 'No photos yet'}</h3>
      <p>${filtered ? 'Try a different search term or other filters.' : 'Click “Upload” or drop images anywhere to get started.'}</p></div>`;
    return;
  }
  const start = S.rendered || 0;
  if (S.view === 'timeline') appendTimeline(grid, start);
  else grid.insertAdjacentHTML('beforeend', S.photos.slice(start).map((p, k) => card(p, start + k)).join(''));
  S.rendered = S.photos.length;
  renderPager();
}
function renderPager() {
  const el = $('#pager'); if (!el) return;
  if (!paged() || S.pages <= 1) { el.innerHTML = ''; return; }
  const cur = S.curPage, last = S.pages - 1, set = new Set([0, last, cur - 2, cur - 1, cur, cur + 1, cur + 2]);
  let html = `<button class="btn sm" data-pg="${cur - 1}" ${cur === 0 ? 'disabled' : ''}>‹ Prev</button>`, prev = -1;
  for (const i of [...set].filter(i => i >= 0 && i <= last).sort((a, b) => a - b)) {
    if (i - prev > 1) html += '<span class="muted">…</span>';
    html += `<button class="btn sm ${i === cur ? 'cur' : ''}" data-pg="${i}">${i + 1}</button>`; prev = i;
  }
  html += `<button class="btn sm" data-pg="${cur + 1}" ${cur === last ? 'disabled' : ''}>Next ›</button>`;
  el.innerHTML = html;
  el.querySelectorAll('[data-pg]').forEach(b => b.onclick = () => loadPhotos(false, +b.dataset.pg));
}

/* ---------- selection & export ---------- */
function selBtnState() { const b = $('#selBtn'); if (!b) return; b.textContent = S.selecting ? '✕ Unselect' : '☑ Select'; b.classList.toggle('primary', S.selecting); }
function enterSelect() { S.selecting = true; S.sel.clear(); $('#grid')?.classList.add('selecting'); updateSel(); fillSelAlbums(); selBtnState(); }
async function fillSelAlbums() {
  const albums = await ensureAlbums().catch(() => []);
  const label = a => esc(a.name) + (a.owner_id !== S.me.id ? ` (@${esc(a.owner)})` : '');
  $('#selAlbum').innerHTML = `<option value="" disabled selected>Move to album…</option>
    ${albums.map(a => `<option value="${a.id}">${label(a)}</option>`).join('')}
    <option value="0">— Remove from album —</option>`;
}
function exitSelect() {
  S.selecting = false; S.sel.clear(); $('#selbar').classList.add('hidden');
  document.querySelectorAll('.card.sel').forEach(c => c.classList.remove('sel')); $('#grid')?.classList.remove('selecting');
  selBtnState();
}
function toggleSel(cd) {
  const id = S.photos[+cd.dataset.i].id;
  S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); cd.classList.toggle('sel', S.sel.has(id)); updateSel();
}
function updateSel() { $('#selbar').classList.remove('hidden'); $('#selCount').textContent = `${S.sel.size} selected`; }
$('#selCancel').onclick = exitSelect;
$('#selAll').onclick = () => { document.querySelectorAll('.card').forEach(c => { S.sel.add(S.photos[+c.dataset.i].id); c.classList.add('sel'); }); updateSel(); };
$('#selMove').onclick = safe(async () => {
  if (!S.sel.size) return toast('Select some photos first', true);
  const v = $('#selAlbum').value;
  if (v === '') return toast('Choose an album first', true);
  const target = +v, ids = [...S.sel];
  const r = await api('/photos/album', {body:{ids, album_id:target}});
  const name = target ? S.albums.find(a => a.id === target)?.name : null;
  const skipped = ids.length - r.updated;
  toast(target ? `${r.updated} photo${r.updated === 1 ? '' : 's'} moved to “${name}”` : `${r.updated} photo${r.updated === 1 ? '' : 's'} removed from album`);
  if (skipped) toast(`${skipped} skipped: photos can only go into their owner's albums`, true);
  exitSelect();
  loadPhotos(true);   // e.g. moved out of the album being viewed
});
$('#selDelete').onclick = safe(async () => {
  const n = S.sel.size;
  if (!n) return toast('Select some photos first', true);
  if (!confirm(`Delete ${n} selected photo${n === 1 ? '' : 's'} permanently? This cannot be undone.`)) return;
  const r = await api('/photos/delete', {body:{ids:[...S.sel]}});
  toast(`${r.deleted} photo${r.deleted === 1 ? '' : 's'} deleted`);
  if (r.deleted < n) toast(`${n - r.deleted} could not be deleted`, true);
  exitSelect(); loadPhotos(true); refreshStats();
});
$('#selExport').onclick = () => {
  if (!S.sel.size) return toast('Select some photos first', true);
  const p = new URLSearchParams({ids:[...S.sel].join(',')}); exportZip(p);
};
function exportZip(params) {
  if (!S.total && !params.has('ids')) return toast('Nothing to export', true);
  toast('Preparing ZIP… the download will start shortly');
  location.href = '/api/export?' + params;
}
const toggleFav = safe(async (i, btn) => {
  const p = S.photos[i];
  const u = await api('/photos/' + p.id, {method:'PATCH', body:{favorite:!p.favorite}});
  S.photos[i] = u; btn?.classList.toggle('on', u.favorite);
  if (S.idx === i) renderInfo();
});

/* ---------- lightbox ---------- */
// files are served unchanged (fast, cached); a saved rotation is applied by the browser with CSS
const thumbUrl = p => `/api/photos/${p.id}/thumb`;
const fileUrl = p => `/api/photos/${p.id}/file`;
const quarter = r => ((r % 180) + 180) % 180 === 90;
function cardImg(p, ratio) {
  const img = `<img loading="lazy" decoding="async" src="${thumbUrl(p)}" alt="${esc(p.title)}"`;
  if (!p.rotation || !p.width || !p.height) return `${img} ${ratio}>`;
  // box with the turned shape; the stored thumbnail is turned inside it
  const w = quarter(p.rotation) ? (p.height / p.width * 100).toFixed(3) + '%' : '100%';
  return `<div class="rimg" style="aspect-ratio:${p.width}/${p.height}">${img} style="width:${w};height:auto;rotate:${p.rotation}deg"></div>`;
}
const preloaded = new Map();   // keeps the neighbours' full images warm for instant arrow navigation
function preload(p) {
  if (!p || preloaded.has(p.id)) return;
  const im = new Image(); im.decoding = 'async'; im.src = fileUrl(p);
  remember(p.id, im);
}
function remember(id, im) {   // small LRU of decoded neighbours
  preloaded.delete(id); preloaded.set(id, im);
  while (preloaded.size > 8) preloaded.delete(preloaded.keys().next().value);
}
function openLightbox(i) {
  S.idx = i; $('#lightbox').classList.remove('hidden'); resetZoom();
  S.rotPending = 0;   // an unsaved rotation of the previous photo is dropped
  const p = S.photos[i], img = $('#lbImg');
  $('#lbRot').classList.remove('spin');   // no turning animation while browsing
  fitLightbox();   // final size right away: the thumbnail placeholder and the full photo use the same box
  const cached = preloaded.get(p.id);
  if (cached?.complete && cached.naturalWidth) img.src = cached.src;   // already loaded: show it directly
  else {
    img.src = thumbUrl(p);
    const full = new Image(); full.decoding = 'async';
    full.onload = () => { if (S.photos[S.idx]?.id === p.id) img.src = full.src; };
    full.src = fileUrl(p);
    remember(p.id, full);
  }
  preload(S.photos[i + 1]); preload(S.photos[i - 1]);
  renderInfo();
  if (i >= S.photos.length - 3 && S.hasMore) loadPhotos(false);
}
/* size + rotation of the viewer image. The saved rotation and an unsaved preview are both applied with
   CSS, so browsing never waits for the server. The box is sized up front (no jump from thumbnail to photo). */
function fitLightbox() {
  const p = S.photos[S.idx], img = $('#lbImg'), rot = $('#lbRot');
  if (!p) return;
  const total = (p.rotation || 0) + (S.rotPending || 0);
  rot.style.rotate = total + 'deg';
  const note = $('#rotNote');
  if (note) note.textContent = S.rotPending % 360 ? `Rotated ${((S.rotPending % 360) + 360) % 360}° · not saved yet` : '';
  // stored image size (as the browser shows it) = displayed size turned back by the saved rotation;
  // for photos without stored dimensions use the loaded image itself
  let nw, nh;
  if (p.width && p.height) [nw, nh] = quarter(p.rotation || 0) ? [p.height, p.width] : [p.width, p.height];
  else if (img.naturalWidth && img.src.includes('/file')) [nw, nh] = [img.naturalWidth, img.naturalHeight];
  else { img.style.width = img.style.height = ''; img.style.maxWidth = img.style.maxHeight = ''; return; }
  const [fw, fh] = quarter(total) ? [nh, nw] : [nw, nh];   // footprint on screen
  const st = $('.lb-stage').getBoundingClientRect();
  const k = Math.min(st.width * 0.92 / fw, st.height * 0.92 / fh, 1);
  img.style.maxWidth = img.style.maxHeight = 'none';
  img.style.width = Math.round(nw * k) + 'px';
  img.style.height = Math.round(nh * k) + 'px';
}
function rotatePreview(delta) {
  if (!S.photos[S.idx]) return;
  resetZoom();
  const rot = $('#lbRot');
  rot.classList.add('spin'); clearTimeout(rot._t); rot._t = setTimeout(() => rot.classList.remove('spin'), 350);
  S.rotPending = (S.rotPending || 0) + delta;
  fitLightbox();
}
window.addEventListener('resize', () => {
  if (!$('#lightbox').classList.contains('hidden')) fitLightbox();
  if (SS.on) ssLayers().forEach(l => { const p = S.photos.find(x => x.id === +l.dataset.pid); if (p) ssPlace(l.firstElementChild, p); });   // fullscreen / window size changed
});
$('#lbImg').addEventListener('load', () => { const p = S.photos[S.idx]; if (p && !(p.width && p.height)) fitLightbox(); });

/* zoom (mouse wheel) & pan (drag) */
const Z = { s:1, x:0, y:0, drag:null };
function applyZoom() {
  const img = $('#lbImg');
  // zoom lives on its own layer above the rotation, so it works the same for turned photos
  $('#lbZoom').style.transform = Z.s === 1 && !Z.x && !Z.y ? '' : `translate(${Z.x}px, ${Z.y}px) scale(${Z.s})`;
  img.classList.toggle('zoomed', Z.s > 1);
  let ind = $('#zoomInd');
  if (!ind) { ind = document.createElement('div'); ind.id = 'zoomInd'; ind.className = 'zoom-ind'; $('.lb-stage').append(ind); }
  ind.textContent = Math.round(Z.s * 100) + '%'; ind.classList.toggle('hidden', Z.s === 1);
}
function resetZoom() { Z.s = 1; Z.x = 0; Z.y = 0; applyZoom(); }
function clampPan() {
  // keep the zoomed layer covering the stage (no empty side bigger than the photo's own margin)
  const st = $('#lbZoom'), w = st.offsetWidth, h = st.offsetHeight;
  Z.x = Math.min(0, Math.max(w - w * Z.s, Z.x));
  Z.y = Math.min(0, Math.max(h - h * Z.s, Z.y));
}
$('.lb-stage').addEventListener('wheel', e => {
  e.preventDefault();
  const r = $('.lb-stage').getBoundingClientRect();   // the zoom layer is the stage, in screen coordinates
  const ns = Math.min(10, Math.max(1, Z.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  if (ns === 1) return resetZoom();
  // zoom towards the cursor: keep the point under the mouse fixed
  const px = (e.clientX - r.left - Z.x) / Z.s, py = (e.clientY - r.top - Z.y) / Z.s;   // point in layer coordinates
  Z.x += px * (Z.s - ns); Z.y += py * (Z.s - ns); Z.s = ns;
  clampPan(); applyZoom();
}, {passive:false});
$('#lbImg').addEventListener('mousedown', e => {
  if (e.button !== 0 || Z.s <= 1) return;
  e.preventDefault(); Z.drag = {mx:e.clientX, my:e.clientY, x:Z.x, y:Z.y}; $('#lbImg').classList.add('dragging');
});
window.addEventListener('mousemove', e => {
  if (!Z.drag) return;
  Z.x = Z.drag.x + e.clientX - Z.drag.mx; Z.y = Z.drag.y + e.clientY - Z.drag.my; clampPan(); applyZoom();
});
window.addEventListener('mouseup', () => { if (Z.drag) { Z.drag = null; $('#lbImg').classList.remove('dragging'); } });
$('#lbImg').addEventListener('dblclick', resetZoom);
$('#lbImg').addEventListener('click', e => e.stopPropagation());

function closeLightbox() { $('#lightbox').classList.add('hidden'); S.idx = -1; }
function step(d) { const n = S.idx + d; if (n >= 0 && n < S.photos.length) openLightbox(n); }
function toggleInfo(force) {
  const hide = force ?? !$('#lightbox').classList.contains('noinfo');
  $('#lightbox').classList.toggle('noinfo', hide); localStorage.lbHideInfo = hide ? '1' : '';
  $('#lbToggle').textContent = hide ? '◧' : '◨';
}
$('#lbToggle').onclick = e => { e.stopPropagation(); toggleInfo(); };
toggleInfo(!!localStorage.lbHideInfo);
$('#lbPrev').onclick = () => step(-1); $('#lbNext').onclick = () => step(1); $('#lbClose').onclick = closeLightbox;
$('.lb-stage').onclick = e => { if (e.target.classList.contains('lb-stage') || e.target.id === 'lbRot' || e.target.id === 'lbZoom') closeLightbox(); };

async function ensureAlbums() { S.albums = await api('/albums'); S.albumsAt = Date.now(); return S.albums; }
/** albums for the viewer: cached for a minute instead of one request per photo */
async function cachedAlbums() {
  if (S.albums && Date.now() - (S.albumsAt || 0) < 60000) return S.albums;
  // share one request between quick successive calls (fast arrow-key navigation)
  S.albumsP ??= ensureAlbums().finally(() => { S.albumsP = null; });
  return S.albumsP;
}

async function renderInfo() {
  const p = S.photos[S.idx]; if (!p) return;
  const albums = (await cachedAlbums().catch(() => [])).filter(a => a.owner_id === p.owner_id);
  if (S.photos[S.idx] !== p) return;   // the user moved on while albums were loading
  const camera = [p.camera_make, p.camera_model].filter(Boolean).join(' ');
  $('#lbInfo').innerHTML = `
    <div class="actions" style="justify-content:space-between">
      <div class="actions"><button class="btn sm ${p.favorite ? 'primary' : ''}" id="iFav">♥ ${p.favorite ? 'Favorited' : 'Favorite'}</button>
      <button class="btn sm primary" id="iPlay">▶ Slideshow</button></div>
      <span class="muted">${S.idx + 1} / ${S.photos.length}${S.hasMore ? '+' : ''}</span></div>
    <h2>${esc(p.title || p.original_name)}</h2>
    ${p.tags.length ? `<div class="tags">${p.tags.map(t => `<span class="tag" data-tag="${esc(t)}">#${esc(t)}</span>`).join('')}</div>` : ''}
    <dl class="meta">
      <dt>Taken</dt><dd>${fmtTaken(p.taken_at)}</dd>
      <dt>Uploaded</dt><dd>${fmtDate(p.uploaded_at)}</dd>
      <dt>Camera</dt><dd>${esc(camera) || '—'}</dd>
      <dt>Dimensions</dt><dd>${p.width ?? '?'} × ${p.height ?? '?'}<span class="rotctl"><button type="button" class="mini" id="rotL" title="Rotate left (Shift+R) – saved with Save changes">↺</button><button type="button" class="mini" id="rotR" title="Rotate right (R) – saved with Save changes">↻</button></span><span class="rot-pending" id="rotNote"></span></dd>
      <dt>Size</dt><dd>${fmtSize(p.size_bytes)} · ${esc(p.mime)}</dd>
      <dt>File</dt><dd>${esc(p.original_name)}</dd>
      <dt>Owner</dt><dd>@${esc(p.owner)}</dd>
      <dt>SHA-256</dt><dd class="muted" style="font-size:11px">${p.sha256}</dd>
    </dl>
    <form id="iForm" style="display:grid;gap:12px">
      <label>Title<input name="title" value="${esc(p.title)}"></label>
      <label>Description<textarea name="description" rows="3">${esc(p.description)}</textarea></label>
      <label>Tags (comma separated)<input name="tags" value="${esc(p.tags.join(', '))}"></label>
      <label>Album<select name="album_id"><option value="0">— None —</option>
        ${albums.map(a => `<option value="${a.id}" ${a.id === p.album_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <button class="btn primary">Save changes</button>
    </form>
    <div class="actions">
      <a class="btn sm" href="/api/photos/${p.id}/file?download=1" download>⤓ Download</a>
      <button class="btn sm" id="iExif">ⓘ Show EXIF</button>
      <button class="btn sm danger" id="iDel">Delete</button>
    </div>
    <div id="exifBox"></div>`;
  $('#iPlay').onclick = () => startSlideshow(S.idx);
  $('#iExif').onclick = safe(async () => {
    const box = $('#exifBox');
    if (box.innerHTML) { box.innerHTML = ''; $('#iExif').textContent = 'ⓘ Show EXIF'; return; }
    const ex = await api(`/photos/${p.id}/exif`), keys = Object.keys(ex).sort();
    box.innerHTML = keys.length ? `<dl class="exif">${keys.map(k => `<dt>${esc(k)}</dt><dd>${esc(ex[k])}</dd>`).join('')}</dl>`
      : '<p class="muted">No EXIF data in this photo.</p>';
    $('#iExif').textContent = 'ⓘ Hide EXIF';
  });
  const at = () => S.photos.indexOf(p) >= 0 ? S.photos.indexOf(p) : S.photos.findIndex(x => x.id === p.id);
  $('#iFav').onclick = () => { const i = at(); if (i >= 0) toggleFav(i, $(`[data-fav="${i}"]`)); };
  $('#rotL').onclick = () => rotatePreview(-90);
  $('#rotR').onclick = () => rotatePreview(90);
  fitLightbox();   // keep the note when the panel is re-rendered
  $('#lbInfo').querySelectorAll('[data-tag]').forEach(t => t.onclick = () => { closeLightbox(); $('#search').value = t.dataset.tag; doSearch(); });
  $('#iForm').onsubmit = safe(async e => {
    e.preventDefault(); const f = new FormData(e.target);
    const body = {
      title:f.get('title'), description:f.get('description'),
      tags:f.get('tags').split(',').map(s => s.trim()).filter(Boolean), album_id:+f.get('album_id')};
    if (S.rotPending % 360) body.rotation = (((p.rotation + S.rotPending) % 360) + 360) % 360;
    const u = await api('/photos/' + p.id, {method:'PATCH', body});
    const i = at(); if (i >= 0) S.photos[i] = u;
    if (u.rotation !== p.rotation) {
      // saved: the preview becomes the stored rotation (same angle, so nothing moves) and the grid card follows
      // -90° preview and 270° saved look the same: switch without animating (no 360° spin).
      // Only for the photo still on screen: the user may already be turning the next one.
      if (i === S.idx) { S.rotPending = 0; const rot = $('#lbRot'); clearTimeout(rot._t); rot.classList.remove('spin'); fitLightbox(); }
      const cd = $(`.card[data-i="${i}"]`);
      const old = cd?.querySelector(':scope > .rimg, :scope > img');
      if (old) old.outerHTML = cardImg(u, u.width && u.height ? `width="${u.width}" height="${u.height}"` : '');
    }
    toast('Saved'); if (i === S.idx) renderInfo();
    const el = $(`.card[data-i="${i}"] .ov b`); if (el) el.textContent = u.title || u.original_name;
  });
  $('#iDel').onclick = safe(async () => {
    if (!confirm('Delete this photo permanently?')) return;
    await api('/photos/' + p.id, {method:'DELETE'});
    toast('Photo deleted'); closeLightbox(); S.facetsAt = 0;
    if (S.view === 'map' && S.map) mapRemove(p.id); else refreshView();   // the map keeps its position
    refreshStats();
  });
}

/* ---------- albums ---------- */
async function renderAlbums() {
  const albums = await ensureAlbums();
  $('#content').innerHTML = `<div class="head"><div><h1>Albums</h1><p class="muted">${albums.length} albums</p></div>
    <button class="btn primary" id="newAlbum">＋ New album</button></div>
    ${albums.length ? `<div class="albums">${albums.map((a, i) => `<div class="album" data-i="${i}">
      <div class="cover">${a.cover ? `<img loading="lazy" src="/api/photos/${a.cover}/thumb" ${a.cover_rotation ? `class="${quarter(a.cover_rotation) ? 'q' : ''}" style="rotate:${a.cover_rotation}deg"` : ''}>` : '▦'}</div>
      <b>${esc(a.name)}</b><small class="muted">${a.count} photos</small>${a.count ? ` <a class="btn sm" href="/api/export?album=${a.id}" data-exp title="Export album as ZIP" style="margin-top:6px">⤓ ZIP</a>` : ''}<small class="muted">${S.me.is_admin && a.owner_id !== S.me.id ? ' · @' + esc(a.owner) : ''}</small></div>`).join('')}</div>`
      : `<div class="empty"><div class="big">${ico('folder', 56)}</div><h3>No albums yet</h3><p>Create an album to organize your photos.</p></div>`}`;
  $('#newAlbum').onclick = () => albumModal();
  document.querySelectorAll('.album').forEach(el => el.onclick = e => { if (!e.target.closest('[data-exp]')) go('album', albums[+el.dataset.i]); });
}
function albumModal(a) {
  openModal(`<h2>${a ? 'Edit album' : 'New album'}</h2>
    <form id="aForm" style="display:grid;gap:12px">
      <label>Name<input name="name" required value="${esc(a?.name)}"></label>
      <label>Description<textarea name="description" rows="3">${esc(a?.description)}</textarea></label>
      <div class="actions" style="justify-content:flex-end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>
    </form>`);
  $('#aForm').onsubmit = safe(async e => {
    e.preventDefault(); const f = new FormData(e.target);
    const body = {name:f.get('name'), description:f.get('description')};
    S.albumsAt = 0;
    if (a) { await api('/albums/' + a.id, {method:'PATCH', body}); Object.assign(a, body); closeModal(); go('album', a); }
    else { await api('/albums', {body}); closeModal(); go('albums'); }
  });
}

/* ---------- users (admin) ---------- */
async function renderUsers() {
  const users = await api('/users');
  $('#content').innerHTML = `<div class="head"><div><h1>Users</h1><p class="muted">Manage who can access the album</p></div></div>
    <div class="panel full"><h3>Add user</h3>
      <form id="uForm" class="form-row">
        <label>Username<input name="username" required></label>
        <label>Password<input name="password" type="password" required minlength="4"></label>
        <label class="check"><input type="checkbox" name="is_admin"> Admin</label>
        <button class="btn primary">Create</button>
      </form></div>
    <div class="panel full"><table><thead><tr><th>User</th><th>Role</th><th>Photos</th><th>Storage</th><th>Created</th><th></th></tr></thead><tbody>
      ${users.map(u => `<tr><td><b>${esc(u.username)}</b></td><td>${u.is_admin ? '<span class="badge">Admin</span>' : 'Member'}</td>
        <td>${u.photos}</td><td>${fmtSize(u.bytes)}</td><td class="muted">${new Date(u.created_at).toLocaleDateString()}</td>
        <td><div class="actions" style="justify-content:flex-end"><button class="btn sm" data-pw="${u.id}">Reset password</button>
        ${u.id !== S.me.id ? `<button class="btn sm danger" data-del="${u.id}" data-name="${esc(u.username)}">Delete</button>` : ''}</div></td></tr>`).join('')}
    </tbody></table></div>`;
  $('#uForm').onsubmit = safe(async e => {
    e.preventDefault(); const f = new FormData(e.target);
    await api('/users', {body:{username:f.get('username'), password:f.get('password'), is_admin:f.get('is_admin') === 'on'}});
    toast('User created'); renderUsers();
  });
  document.querySelectorAll('[data-pw]').forEach(b => b.onclick = safe(async () => {
    const pw = prompt('New password (min. 4 characters):'); if (!pw) return;
    await api(`/users/${b.dataset.pw}/password`, {body:{new:pw}}); toast('Password changed');
  }));
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = safe(async () => {
    if (!confirm(`Delete user "${b.dataset.name}" and ALL their photos?`)) return;
    await api('/users/' + b.dataset.del, {method:'DELETE'}); toast('User deleted'); renderUsers(); refreshStats();
  }));
}

/* ---------- settings ---------- */
const SORT_LABELS = {added:'Newest added', oldest:'Oldest added', taken:'Date taken (newest)', taken_asc:'Date taken (oldest)', name:'Title', size:'Largest first', random:'Random'};
function renderSettings() {
  const st = S.settings;
  $('#content').innerHTML = `<div class="head"><div><h1>Settings</h1><p class="muted">Signed in as @${esc(S.me.username)}</p></div></div>
    <div class="panel full"><h3>Library preferences</h3>
      <form id="prefForm" class="prefs" onsubmit="return false">
        <label>Default sort order<select name="sort">${Object.entries(SORT_LABELS).map(([k, v]) => `<option value="${k}" ${k === st.sort ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Photos per page<input name="page_size" type="number" min="1" max="500" value="${st.page_size}"></label>
        <label>Paging<select name="paging">
          <option value="infinite" ${st.paging === 'infinite' ? 'selected' : ''}>Infinite scroll</option>
          <option value="pages" ${st.paging === 'pages' ? 'selected' : ''}>Numbered pages</option></select></label>
      </form>
      <p class="muted hint">Changes are saved automatically.</p></div>
    <div class="panel full"><h3>Slideshow</h3>
      <form id="slideForm" class="prefs" onsubmit="return false">
        <label>Animation<select name="slideshow_effect">${Object.entries(EFFECT_LABELS).map(([k, v]) =>
          `<option value="${k}" ${k === st.slideshow_effect ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Seconds per photo<input name="slideshow_interval" type="number" min="1" max="120" value="${st.slideshow_interval}"></label>
        <label class="check"><input type="checkbox" name="slideshow_progress" ${st.slideshow_progress ? 'checked' : ''}> Show progress bar (time to the next photo)</label>
      </form>
      <p class="muted hint">Start a slideshow from the photo viewer with <b>▶ Slideshow</b> or the <kbd>S</kbd> key.</p></div>
    <div class="panel full"><h3>Map</h3>
      <form id="mapForm" class="prefs" onsubmit="return false">
        <label>Map source<select name="map_mode">
          <option value="online" ${st.map_mode !== 'offline' ? 'selected' : ''}>Online – OpenStreetMap (detailed, needs internet)</option>
          <option value="offline" ${st.map_mode === 'offline' ? 'selected' : ''}>Offline – built-in map (country borders, no internet)</option>
        </select></label>
      </form>
      <p class="muted hint">Offline, the map never contacts the internet. Online, it falls back to the built-in map when the tiles can't be loaded.</p></div>
    <div class="panel full"><h3>Security</h3><button class="btn" id="pwBtn">${ico('lock', 16)} Change password</button></div>
    <div class="panel full"><h3>Appearance</h3>
      <label style="margin-bottom:10px">Accent color</label>
      <div class="swatches" id="swatches">${Object.entries(ACCENTS).map(([k, [c1, c2, n]]) =>
        `<button class="swatch ${k === st.accent ? 'on' : ''}" data-acc="${k}" title="${n}" style="--c1:${c1};--c2:${c2}"></button>`).join('')}</div>
      <div style="margin-top:18px"><button class="btn" id="themeBtn2">Toggle light / dark</button></div></div>`;
  $('#themeBtn2').onclick = toggleTheme;
  $('#swatches').querySelectorAll('[data-acc]').forEach(b => b.onclick = () => {
    applyAccent(b.dataset.acc);
    $('#swatches .on')?.classList.remove('on'); b.classList.add('on');
    saveSettings({accent: b.dataset.acc}).then(() => toast(`Accent color: ${ACCENTS[b.dataset.acc][2]}`)).catch(err => {
      toast(err.message, true);   // put back what the server has
      applyAccent(S.settings.accent);
      $('#swatches .on')?.classList.remove('on'); $(`#swatches [data-acc="${S.settings.accent}"]`)?.classList.add('on');
    });
  });
  $('#pwBtn').onclick = passwordModal;
  // auto-save on every change (number fields: on blur / Enter)
  const forms = [$('#prefForm'), $('#slideForm'), $('#mapForm')];
  const revert = () => forms.forEach(f => [...f.elements].forEach(el => { if (!el.name) return; if (el.type === 'checkbox') el.checked = S.settings[el.name]; else el.value = S.settings[el.name]; }));
  const save = async e => {
    const v = Object.fromEntries(forms.flatMap(f => [...new FormData(f)]));
    v.slideshow_progress = $('#slideForm').slideshow_progress.checked;   // unchecked boxes are missing from FormData
    const size = +v.page_size, secs = +v.slideshow_interval;
    if (!Number.isInteger(size) || size < 1 || size > 500) { revert(); return toast('Photos per page must be between 1 and 500', true); }
    if (!Number.isInteger(secs) || secs < 1 || secs > 120) { revert(); return toast('Seconds per photo must be between 1 and 120', true); }
    try {
      await saveSettings({...v, page_size:size, slideshow_interval:secs});
      if (e.target.name === 'sort') { S.sort = S.settings.sort; $('#sort').value = S.sort; }
      toast('Saved');
    } catch (err) { toast(err.message, true); revert(); }
  };
  forms.forEach(f => {
    f.onchange = save;
    f.querySelectorAll('input[type=number]').forEach(i => i.onkeydown = e => { if (e.key === 'Enter') e.target.blur(); });
  });
}
/** settings are saved one after another; each save starts from the result of the previous one,
    so two quick changes (e.g. accent + map) can never overwrite each other */
let settingsQ = Promise.resolve();
function saveSettings(patch) {
  const run = () => api('/me/settings', {method:'PUT', body:{...S.settings, ...patch}}).then(r => (S.settings = r));
  const p = settingsQ.then(run, run);
  settingsQ = p.catch(() => {});
  return p;
}
function passwordModal() {
  openModal(`<h2>Change password</h2>
    <form id="pwForm" style="display:grid;gap:12px">
      <label>Current password<input name="current" type="password" required autocomplete="current-password" autofocus></label>
      <label>New password<input name="new" type="password" required minlength="4" autocomplete="new-password"></label>
      <label>Confirm new password<input name="confirm" type="password" required autocomplete="new-password"></label>
      <p class="error" id="pwErr"></p>
      <div class="actions" style="justify-content:flex-end"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Update password</button></div>
    </form>`);
  $('#pwForm').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try {
      if (f.get('new') !== f.get('confirm')) throw new Error('Passwords do not match');
      await api('/me/password', {body:{current:f.get('current'), new:f.get('new')}});
      closeModal(); toast('Password updated');
    } catch (err) { $('#pwErr').textContent = err.message; }
  };
}

/* ---------- timeline ---------- */
const monthKey = p => new Date(p.taken_at || p.uploaded_at).toISOString().slice(0, 7);   // UTC, like the server
const monthName = m => new Date(m + '-01T00:00:00Z').toLocaleDateString(undefined, {month:'long', year:'numeric', timeZone:'UTC'});
function appendTimeline(grid, start) {
  for (let i = start; i < S.photos.length; i++) {
    const p = S.photos[i], m = monthKey(p);
    let sec = grid.querySelector(`.tl-month[data-m="${m}"] .grid`);
    if (!sec) {
      const n = S.tl?.find(x => x.month === m)?.photos;
      grid.insertAdjacentHTML('beforeend', `<section class="tl-month" data-m="${m}" id="m-${m}"><h2>${monthName(m)}${n ? `<small>${n} photo${n === 1 ? '' : 's'}</small>` : ''}</h2><div class="grid"></div></section>`);
      sec = grid.lastElementChild.querySelector('.grid');
    }
    sec.insertAdjacentHTML('beforeend', card(p, i));
  }
  markScrub();
}
let tlSeq = 0;
async function loadScrubber() {
  const my = ++tlSeq;
  const tl = await api('/photos/timeline?' + listParams());
  if (my !== tlSeq || S.view !== 'timeline') return;   // a newer search/filter is already loading
  S.tl = tl;
  const el = $('#tlScrub'); if (!el) return;
  let year = '', html = '';
  for (const r of tl) {
    const y = r.month.slice(0, 4);
    if (y !== year) { html += `<b>${y}</b>`; year = y; }
    html += `<a data-jump="${r.month}" title="${monthName(r.month)} · ${r.photos} photos">${new Date(r.month + '-01T00:00:00Z').toLocaleDateString(undefined, {month:'short', timeZone:'UTC'})}</a>`;
  }
  el.innerHTML = html;
  el.querySelectorAll('[data-jump]').forEach(a => a.onclick = () => safe(jumpToMonth)(a.dataset.jump));
  // month headers rendered before the counts arrived get the (current) counts now
  document.querySelectorAll('.tl-month').forEach(sec => {
    const n = tl.find(x => x.month === sec.dataset.m)?.photos;
    sec.querySelector('h2 small')?.remove();
    if (n) sec.querySelector('h2').insertAdjacentHTML('beforeend', `<small>${n} photo${n === 1 ? '' : 's'}</small>`);
  });
  markScrub();
}
/** jump: load further pages until the month is on the page, then scroll to it */
async function jumpToMonth(m) {
  // stops as soon as the user changes view, search or filters (checked after every page below)
  for (let guard = 0; !document.getElementById('m-' + m) && S.hasMore && guard < 200 && S.view === 'timeline'; guard++) {
    if (S.loading) { await new Promise(r => setTimeout(r, 50)); continue; }
    const before = loadSeq;
    await loadPhotos(false);
    if (S.view !== 'timeline' || loadSeq !== before + 1) return;   // someone else reloaded meanwhile
  }
  if (S.view !== 'timeline') return;
  document.getElementById('m-' + m)?.scrollIntoView({block:'start'});
  markScrub(m);
}
function markScrub(force) {
  const el = $('#tlScrub'); if (!el) return;
  let cur = force;
  if (!cur) {
    const secs = document.querySelectorAll('.tl-month'), m = $('.main');
    for (const sec of secs) { if (sec.getBoundingClientRect().top <= 160) cur = sec.dataset.m; else break; }
    // scrolled to the very end: the last month is the current one, even if it can't reach the top
    if (m.scrollTop >= m.scrollHeight - m.clientHeight - 2 && !S.hasMore && secs.length) cur = secs[secs.length - 1].dataset.m;
    cur ??= secs[0]?.dataset.m;
  }
  el.querySelectorAll('a').forEach(a => a.classList.toggle('on', a.dataset.jump === cur));
}
let scrubRaf = 0;
$('.main').addEventListener('scroll', () => { if (S.view === 'timeline' && !scrubRaf) scrubRaf = requestAnimationFrame(() => { scrubRaf = 0; markScrub(); }); });

/* ---------- map ---------- */
let leafletP;
function loadLeaflet() {   // loaded only when the map is opened (self-hosted, no CDN)
  return leafletP ??= new Promise((ok, fail) => {
    for (const css of ['leaflet.css', 'MarkerCluster.css', 'MarkerCluster.Default.css']) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/vendor/leaflet/' + css; document.head.append(l);
    }
    const add = (src, next) => { const sc = document.createElement('script'); sc.src = src; sc.onload = next; sc.onerror = () => { leafletP = null; fail(new Error('Map library could not be loaded')); }; document.head.append(sc); };
    add('/vendor/leaflet/leaflet.js', () => add('/vendor/leaflet/leaflet.markercluster.js', () => add('/vendor/world/topojson-client.min.js', ok)));
  });
}
let worldP;
/** offline base map: country shapes bundled with the app (Natural Earth 1:50m), drawn under the tiles */
function loadWorld() {
  return worldP ??= fetch('/vendor/world/countries-50m.json').then(r => r.json())
    .then(t => unwrapDateline(topojson.feature(t, t.objects.countries))).catch(e => { worldP = null; throw e; });
}
/** shapes crossing the 180° meridian (Russia, Fiji ...) would be drawn as lines across the whole world:
    make each ring's longitudes continuous instead */
function unwrapDateline(fc) {
  const ring = r => { for (let i = 1; i < r.length; i++) { const d = r[i][0] - r[i - 1][0]; if (d > 180) r[i][0] -= 360; else if (d < -180) r[i][0] += 360; } };
  for (const f of fc.features) {
    const g = f.geometry; if (!g) continue;
    if (g.type === 'Polygon') g.coordinates.forEach(ring);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(poly => poly.forEach(ring));
  }
  return fc;
}
let mapSeq = 0;
async function renderMap() {
  const my = ++mapSeq;
  if (S.map) { S.map.remove(); S.map = null; }   // never two maps on one container
  const c = $('#content');
  c.innerHTML = `<div class="head"><div><h1>Map</h1><p class="muted" id="mapSub">Photos with a GPS position</p></div></div><div class="map" id="map"></div>`;
  const p = listParams(); p.delete('sort');
  const [d] = await Promise.all([api('/photos/map?' + p), loadLeaflet()]);
  const world = await loadWorld().catch(() => null);
  if (my !== mapSeq || S.view !== 'map') return;   // a newer search/filter or another view won
  S.photos = d.photos; S.total = d.photos.length; S.hasMore = false; S.idx = -1;
  $('#mapSub').textContent = `${d.photos.length} photo${d.photos.length === 1 ? '' : 's'} with a GPS position${d.truncated ? ' (newest shown)' : ''}${S.q || filterCount() ? ' · filtered' : ''}`;
  if (!d.photos.length) {
    $('#map').outerHTML = `<div class="empty"><div class="big">${ico('map', 56)}</div><h3>No photos with a location</h3><p>Photos appear here when their EXIF contains GPS coordinates.</p></div>`;
    return;
  }
  if (S.map) S.map.remove();
  const map = S.map = L.map('map', {worldCopyJump: true});
  // 1) bundled country shapes: always there, also without internet
  map.createPane('base').style.zIndex = 150;   // below the tiles (200)
  if (world) L.geoJSON(world, {pane: 'base', interactive: false,
    style: {color: '#8a8f99', weight: 0.7, fillColor: '#f2efe9', fillOpacity: 1}}).addTo(map);
  // 2) detailed OpenStreetMap tiles on top, only in the "online" map mode (Settings → Map)
  const offline = S.settings.map_mode === 'offline';
  $('#map').dataset.mode = offline ? 'offline' : 'online';
  if (offline) {
    map.setMaxZoom(10);   // the built-in shapes are 1:50m; deeper zoom shows nothing new
    map.attributionControl.addAttribution('Borders: Natural Earth · offline map');
  } else {
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '&copy; OpenStreetMap contributors · borders: Natural Earth'});
    let failed = 0, loaded = 0;
    const note = () => { const n = $('#mapOffline'); if (n) n.classList.toggle('hidden', !(failed && !loaded)); };
    tiles.on('tileerror', () => { failed++; note(); }).on('tileload', () => { loaded++; note(); }).addTo(map);
    $('#map').insertAdjacentHTML('afterend', `<p class="muted map-note hidden" id="mapOffline">Offline: map tiles can't be loaded, showing the built-in simplified map (country borders). You can switch to the offline map in Settings → Map.</p>`);
  }
  const cluster = L.markerClusterGroup({maxClusterRadius: 50, spiderfyOnMaxZoom: true, showCoverageOnHover: false});
  d.photos.forEach((ph, i) => {
    const m = L.marker([ph.lat, ph.lon], {title: ph.title || ph.original_name});
    m.photoId = ph.id;
    m.bindPopup(() => `<div class="map-pop"><img src="${thumbUrl(ph)}" data-open="${ph.id}" alt="" ${ph.rotation ? `style="rotate:${ph.rotation}deg"` : ''}>
      <b>${esc(ph.title || ph.original_name)}</b><small>${fmtPhotoDate(ph)}</small>
      <button class="btn sm" data-open="${ph.id}">Open</button></div>`);
    cluster.addLayer(m);
  });
  map.addLayer(cluster);
  map.fitBounds(cluster.getBounds(), {maxZoom: 13, padding: [40, 40]});
  // Leaflet stops click propagation inside popups, so wire the buttons when a popup opens
  // popups refer to photo ids (indexes change when a photo is deleted)
  map.on('popupopen', e => e.popup.getElement().querySelectorAll('[data-open]').forEach(b => b.onclick = () => {
    const i = S.photos.findIndex(x => x.id === +b.dataset.open); if (i >= 0) openLightbox(i);
  }));
  S.mapCluster = cluster;
}

/** remove one photo from the map without rebuilding it (zoom and position stay) */
function mapRemove(id) {
  const i = S.photos.findIndex(x => x.id === id);
  if (i >= 0) { S.photos.splice(i, 1); S.total = S.photos.length; }
  S.mapCluster?.eachLayer(l => { if (l.photoId === id) S.mapCluster.removeLayer(l); });
  S.map?.closePopup();
  const sub = $('#mapSub'); if (sub) sub.textContent = sub.textContent.replace(/^\d+ photos?/, n => `${S.photos.length} photo${S.photos.length === 1 ? '' : 's'}`);
}

/* ---------- advanced filters ---------- */
S.f = {};
const filterCount = () => Object.values(S.f).filter(Boolean).length;
/** "2024-02-01" -> "01-02-2024" (display) */
const toDmy = iso => iso ? iso.split('-').reverse().join('-') : '';
/** "01-02-2024", "1.2.2024", "1/2/2024", "01022024" -> "2024-02-01"; '' -> ''; invalid -> null */
function fromDmy(v) {
  v = (v || '').trim();
  if (!v) return '';
  let m = v.match(/^(\d{1,2})[-./ ](\d{1,2})[-./ ](\d{4})$/) || v.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (!m) return null;
  const [d, mo, y] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || y < 1800) return null;   // e.g. 31-02
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function updateFilterBadge() {
  const n = filterCount(), b = $('#filterCount');
  b.textContent = n; b.classList.toggle('hidden', !n); $('#filterBtn').classList.toggle('on', n > 0);
}
async function renderFilters() {
  const el = $('#filters');
  const fc = S.facets && Date.now() - S.facetsAt < 60000 ? S.facets : (S.facets = await api('/photos/facets'), S.facetsAt = Date.now(), S.facets);
  const f = S.f, sel = (v, cur) => v === cur ? 'selected' : '';
  el.innerHTML = `
    <label>From<input type="text" name="from" inputmode="numeric" placeholder="dd-mm-yyyy" maxlength="10" value="${toDmy(f.from)}"></label>
    <label>To<input type="text" name="to" inputmode="numeric" placeholder="dd-mm-yyyy" maxlength="10" value="${toDmy(f.to)}"></label>
    <label>Camera<select name="camera"><option value="">Any camera</option>${fc.cameras.map(c => `<option value="${esc(c.name)}" ${sel(c.name, f.camera)}>${esc(c.name)} (${c.photos})</option>`).join('')}</select></label>
    <label>Format<select name="mime"><option value="">Any format</option>${fc.formats.map(m => `<option value="${esc(m.mime)}" ${sel(m.mime, f.mime)}>${esc(m.mime.replace('image/', '').toUpperCase())} (${m.photos})</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" name="no_album" ${f.no_album ? 'checked' : ''}> Not in an album</label>
    <label class="check"><input type="checkbox" name="untagged" ${f.untagged ? 'checked' : ''}> Without tags</label>
    <label class="check"><input type="checkbox" name="has_gps" ${f.has_gps ? 'checked' : ''}> With location</label>
    <button class="btn sm" id="fClear" ${filterCount() ? '' : 'disabled'}>Clear filters</button>`;
  el.onchange = e => {
    const t = e.target; if (!t.name) return;
    if (t.name === 'from' || t.name === 'to') {
      const iso = fromDmy(t.value);
      t.classList.toggle('invalid', iso === null);
      if (iso === null) {
        // keep what is really filtering visible: the previous (still active) value comes back
        t.value = toDmy(S.f[t.name]);
        setTimeout(() => t.classList.remove('invalid'), 2500);
        return toast('Enter the date as dd-mm-yyyy, e.g. 24-12-2025', true);
      }
      t.value = toDmy(iso);   // normalised, e.g. "1.2.2024" -> "01-02-2024"
      S.f[t.name] = iso;
    } else S.f[t.name] = t.type === 'checkbox' ? t.checked : t.value;
    afterFilterChange();
  };
  el.querySelectorAll('input[name=from], input[name=to]').forEach(i => i.onkeydown = e => { if (e.key === 'Enter') i.blur(); });
  $('#fClear').onclick = () => { S.f = {}; renderFilters(); afterFilterChange(); };
}
function afterFilterChange() {
  updateFilterBadge();
  $('#fClear') && ($('#fClear').disabled = !filterCount());
  if (FILTER_VIEWS.includes(S.view)) refreshView(); else go('photos');
}
$('#filterBtn').onclick = safe(async () => {
  const el = $('#filters'), open = el.classList.contains('hidden');
  if (open) await renderFilters();
  el.classList.toggle('hidden', !open);
});

/* ---------- slideshow ---------- */
const EFFECT_LABELS = {fade:'Fade', slide:'Slide', zoom:'Zoom', kenburns:'Ken Burns (slow pan & zoom)', none:'None (cut)'};
const SS = { on:false, idx:0, paused:false, elapsed:0, last:0, raf:0, cur:0, hideT:0, busy:false };
const ssLayers = () => [$('#ssA'), $('#ssB')];
const ssUrl = p => fileUrl(p);
/** the saved rotation is applied to the inner image, so it never mixes with the slide/zoom animations */
function ssPlace(im, p) {
  const r = p.rotation || 0, W = innerWidth, H = innerHeight;
  im.style.rotate = r ? r + 'deg' : '';
  if (quarter(r)) Object.assign(im.style, { width: H + 'px', height: W + 'px', left: (W - H) / 2 + 'px', top: (H - W) / 2 + 'px' });
  else Object.assign(im.style, { width: '', height: '', left: '', top: '' });
}
function startSlideshow(from) {
  if (!S.photos.length) return;
  const st = S.settings;
  SS.on = true; SS.paused = false; SS.idx = Math.max(0, from); SS.elapsed = 0; SS.cur = 0;
  const el = $('#slideshow');
  el.className = 'slideshow fx-' + (st.slideshow_effect || 'fade') + (st.slideshow_progress === false ? ' noprogress' : '');
  el.style.setProperty('--dur', (st.slideshow_interval + 1.5) + 's');
  ssLayers().forEach(l => { l.className = 'ss-img'; delete l.dataset.has; l.firstElementChild.removeAttribute('src'); });
  $('#ssPlay').textContent = '❚❚';
  document.documentElement.requestFullscreen?.().catch(() => {});
  ssShow(SS.idx, 1);
  ssWake();
  SS.last = performance.now(); cancelAnimationFrame(SS.raf); SS.raf = requestAnimationFrame(ssTick);
}
function stopSlideshow() {
  if (!SS.on) return;
  SS.on = false; cancelAnimationFrame(SS.raf); clearTimeout(SS.hideT);
  $('#slideshow').classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (!$('#lightbox').classList.contains('hidden')) openLightbox(SS.idx);   // viewer continues at the last slide
}
function togglePause() {
  SS.paused = !SS.paused;
  $('#ssPlay').textContent = SS.paused ? '▶' : '❚❚';
  $('#slideshow').classList.toggle('paused', SS.paused);
  ssWake();
}
function ssTick(now) {
  if (!SS.on) return;
  if (!SS.paused && !SS.busy) SS.elapsed += now - SS.last;
  SS.last = now;
  const total = S.settings.slideshow_interval * 1000;
  $('#ssProg').style.width = Math.min(100, SS.elapsed / total * 100) + '%';
  if (SS.elapsed >= total) ssGo(1);
  SS.raf = requestAnimationFrame(ssTick);
}
async function ssGo(dir) {
  if (SS.busy) return;
  let n = SS.idx + dir;
  if (n >= S.photos.length && S.hasMore && S.settings.paging !== 'pages') { SS.busy = true; await loadPhotos(false); SS.busy = false; }
  n = (n + S.photos.length) % S.photos.length;   // loop around
  SS.elapsed = 0;
  ssShow(n, dir);
}
async function ssShow(i, dir) {
  const p = S.photos[i]; if (!p) return;
  SS.idx = i; SS.busy = true;
  const [inc, out] = SS.cur ? ssLayers() : ssLayers().reverse();
  const img = new Image(); img.src = ssUrl(p);
  try { await img.decode(); } catch {}
  if (!SS.on) { SS.busy = false; return; }
  $('#slideshow').classList.toggle('back', dir < 0);
  inc.style.setProperty('--kx', (Math.random() * 6 - 3).toFixed(1) + '%');
  inc.style.setProperty('--ky', (Math.random() * 6 - 3).toFixed(1) + '%');
  inc.className = 'ss-img enter'; ssPlace(inc.firstElementChild, p); inc.firstElementChild.src = img.src; inc.dataset.has = '1'; inc.dataset.pid = p.id;
  void inc.offsetWidth;                              // restart the CSS transition
  inc.className = 'ss-img show';
  if (out.dataset.has) out.className = 'ss-img leave';
  SS.cur = 1 - SS.cur;
  $('#ssTitle').textContent = p.title || p.original_name;
  const offset = paged() ? (S.curPage || 0) * S.settings.page_size : 0;
  $('#ssInfo').textContent = `${offset + i + 1} / ${S.total ?? S.photos.length}`;
  SS.busy = false;
  const next = S.photos[(i + 1) % S.photos.length];   // preload the next photo
  if (next) new Image().src = ssUrl(next);
}
function ssWake() {   // show controls, hide them again after a few idle seconds
  const el = $('#slideshow');
  el.classList.remove('idle'); clearTimeout(SS.hideT);
  SS.hideT = setTimeout(() => { if (!SS.paused) el.classList.add('idle'); }, 2500);
}
$('#slideshow').addEventListener('mousemove', ssWake);
$('#ssPlay').onclick = togglePause;
$('#ssNext').onclick = () => ssGo(1);
$('#ssPrev').onclick = () => ssGo(-1);
$('#ssExit').onclick = stopSlideshow;
$('.ss-stage').onclick = togglePause;
$('#lbPlay').onclick = e => { e.stopPropagation(); startSlideshow(S.idx); };
// leaving browser fullscreen (Esc is taken by the browser there) also ends the slideshow
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && SS.on) stopSlideshow(); });

/* ---------- statistics (admin) ---------- */
function bars(rows, label, value, fmt = v => v) {
  const max = Math.max(1, ...rows.map(value));
  return rows.length ? `<div class="bars">${rows.map(r => `<div class="barrow"><span title="${esc(label(r))}">${esc(label(r))}</span>
    <div class="track"><i style="width:${value(r) / max * 100}%"></i></div><b>${fmt(value(r))}</b></div>`).join('')}</div>` : '<p class="muted">No data yet.</p>';
}
async function renderStatistics() {
  if (!S.me.is_admin) return go('photos');
  const d = await api('/admin/stats'), t = d.totals, pct = n => t.photos ? Math.round(n / t.photos * 100) + '%' : '—';
  const tile = (k, v, sub = '') => `<div class="tile"><small>${k}</small><b>${v}</b>${sub ? `<span class="muted">${sub}</span>` : ''}</div>`;
  const disk = d.disk ? `<div class="panel wide"><h3>Disk (${esc(d.disk.path)})</h3>
      <div class="track big"><i style="width:${(1 - d.disk.free / d.disk.total) * 100}%"></i></div>
      <p class="muted">${fmtSize(d.disk.total - d.disk.free)} used of ${fmtSize(d.disk.total)} · ${fmtSize(d.disk.free)} free · photos use ${fmtSize(t.bytes)}</p></div>` : '';
  $('#content').innerHTML = `<div class="head"><div><h1>Statistics</h1><p class="muted">Library overview · visible to administrators only</p></div></div>
    <div class="tiles">
      ${tile('Photos', t.photos.toLocaleString())}${tile('Storage', fmtSize(t.bytes), 'avg ' + fmtSize(t.avg_bytes))}
      ${tile('Users', t.users)}${tile('Albums', t.albums)}
      ${tile('Favorites', t.favorites, pct(t.favorites))}${tile('With EXIF', t.with_exif, pct(t.with_exif))}
      ${tile('With GPS', t.with_gps, pct(t.with_gps))}${tile('Tagged', t.tagged, pct(t.tagged))}
    </div>
    <div class="stat-grid">
      ${disk}
      <div class="panel wide"><h3>Uploads — last 12 months</h3>
        <div class="cols">${d.monthly.map(m => `<div class="col" title="${m.month}: ${m.photos} photos, ${fmtSize(m.bytes)}">
          <i style="height:${m.photos / Math.max(1, ...d.monthly.map(x => x.photos)) * 100}%"></i><b>${m.photos || ''}</b><small>${m.month.slice(2)}</small></div>`).join('')}</div></div>
      <div class="panel wide"><h3>Users</h3><table><thead><tr><th>User</th><th>Photos</th><th>Storage</th><th>Albums</th><th>Last upload</th></tr></thead><tbody>
        ${d.per_user.map(u => `<tr><td><b>${esc(u.username)}</b> ${u.is_admin ? '<span class="badge">Admin</span>' : ''}</td><td>${u.photos}</td>
          <td>${fmtSize(u.bytes)}</td><td>${u.albums}</td><td class="muted">${u.last_upload ? fmtDate(u.last_upload) : '—'}</td></tr>`).join('')}</tbody></table></div>
      <div class="panel"><h3>Cameras</h3>${bars(d.cameras, r => r.name, r => r.photos)}</div>
      <div class="panel"><h3>Formats</h3>${bars(d.formats, r => r.mime.replace('image/', '').toUpperCase(), r => r.photos)}</div>
      <div class="panel"><h3>Photos by year taken</h3>${bars(d.years, r => r.year ?? 'Unknown', r => r.photos)}</div>
      <div class="panel"><h3>Top tags</h3>${bars(d.tags, r => '#' + r.tag, r => r.photos)}</div>
      <div class="panel wide"><h3>Largest photos</h3>${bars(d.largest, r => `${r.title} · @${r.owner}`, r => r.bytes, fmtSize)}</div>
    </div>`;
}

/* ---------- upload ---------- */
function openModal(html) { $('#modalCard').innerHTML = html; $('#modal').classList.remove('hidden');
  $('#modalCard').querySelectorAll('[data-close]').forEach(b => b.onclick = closeModal); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').onclick = e => { if (e.target.id === 'modal' && !S.uploading) closeModal(); };

async function uploadModal(initial) {
  const albums = (await ensureAlbums()).filter(a => a.owner_id === S.me.id);
  const def = S.view === 'album' && S.album.owner_id === S.me.id ? S.album.id : 0;
  openModal(`<h2>Upload photos</h2>
    <div class="drop" id="drop"><div class="big">${ico('upload', 44)}</div><b>Drop images here</b><p class="muted">or click to browse · JPG, HEIC, PNG, WEBP, GIF, TIFF, BMP</p>
      <input type="file" id="fileIn" multiple accept="image/*,.heic,.heif" hidden></div>
    <div class="upring hidden" id="upring">
      <svg viewBox="0 0 120 120" width="170" height="170">
        <defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent2)"/></linearGradient></defs>
        <circle cx="60" cy="60" r="52" class="track-c"/>
        <circle cx="60" cy="60" r="52" class="prog-c" id="ringProg" stroke="url(#rg)"/>
      </svg>
      <div class="ring-txt"><b id="ringPct">0%</b><small id="ringCount"></small></div>
      <p class="muted" id="ringBytes"></p>
    </div>
    <label>Add to album<select id="upAlbum"><option value="0">— None —</option>
      ${albums.map(a => `<option value="${a.id}" ${a.id === def ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <div class="actions" style="justify-content:flex-end" id="upActions"><button class="btn" data-close>Close</button></div>`);
  const drop = $('#drop'), inp = $('#fileIn');
  drop.onclick = () => inp.click();
  inp.onchange = () => uploadFiles([...inp.files]);
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); };
  // changing the album during an upload moves everything uploaded so far, the rest goes there directly
  $('#upAlbum').onchange = () => { if (S.uploading) syncAlbum(); };
  if (initial?.length) uploadFiles(initial);
}
const RING = 2 * Math.PI * 52;
function setRing(frac, done, total, bytes, totalBytes) {
  const pct = Math.min(100, Math.floor(frac * 100));
  $('#ringProg').style.strokeDashoffset = RING * (1 - Math.min(1, frac));
  $('#ringPct').textContent = pct + '%';
  $('#ringCount').textContent = `${done} / ${total} photos`;
  $('#ringBytes').textContent = `${fmtSize(bytes)} of ${fmtSize(totalBytes)}`;
}
function uploadOne(file, album, onProgress) {
  return new Promise(res => {
    const fd = new FormData(); fd.append('album_id', album); fd.append('files', file);
    const x = new XMLHttpRequest(); x.open('POST', '/api/photos');
    x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => { let d; try { d = JSON.parse(x.responseText); } catch { d = {error:x.statusText}; } res({ok:x.status < 300, d}); };
    x.onerror = () => res({ok:false, d:{error:'Network error'}});
    x.send(fd);
  });
}
/** uploaded photo id -> album it was stored in; moves all of them to the album selected now */
const UP = { placed: new Map() };
async function syncAlbum() {
  const target = +$('#upAlbum').value;
  const ids = [...UP.placed].filter(([, a]) => a !== target).map(([id]) => id);
  if (!ids.length) return;
  await api('/photos/album', {body:{ids, album_id:target}});
  ids.forEach(id => UP.placed.set(id, target));
}
async function uploadFiles(files) {
  files = files.filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|gif|webp|tiff?|bmp|hei[cf])$/i.test(f.name));
  if (!files.length || S.uploading) return;
  S.uploading = true; UP.placed.clear();
  $('#drop').classList.add('hidden'); $('#upring').classList.remove('hidden'); $('#upActions').classList.add('hidden');
  const totalBytes = files.reduce((n, f) => n + f.size, 0) || 1;
  let doneBytes = 0, ok = 0, dup = 0, bad = 0; const problems = [];
  setRing(0, 0, files.length, 0, totalBytes);
  for (const [i, f] of files.entries()) {
    const album = +$('#upAlbum').value;
    const {ok:k, d} = await uploadOne(f, album, frac => setRing((doneBytes + f.size * frac) / totalBytes, i, files.length, doneBytes + f.size * frac, totalBytes));
    doneBytes += f.size;
    if (k && d.uploaded.length) { ok++; UP.placed.set(d.uploaded[0], album); }
    else if (k && d.duplicates.length) { dup++; problems.push(`${f.name}: duplicate` + (d.duplicates[0].owner ? ` (@${d.duplicates[0].owner})` : '')); }
    else { bad++; problems.push(`${f.name}: ${d.error || d.errors?.[0]?.error || 'error'}`); }
    setRing(doneBytes / totalBytes, i + 1, files.length, doneBytes, totalBytes);
  }
  try { await syncAlbum(); } catch (e) { toast(e.message, true); }   // album may have changed at the very end
  await new Promise(r => setTimeout(r, 400));                         // let the ring reach 100 %
  S.uploading = false;
  closeModal();
  toast(`${ok} uploaded${dup ? `, ${dup} duplicates skipped` : ''}${bad ? `, ${bad} failed` : ''}`, bad > 0);
  problems.slice(0, 5).forEach(m => toast(m, true));
  if (problems.length > 5) toast(`…and ${problems.length - 5} more`, true);
  if (ok) { S.facetsAt = 0; if (FILTER_VIEWS.includes(S.view)) refreshView(); else if (S.view === 'albums') renderAlbums(); }
  refreshStats();
}
$('#uploadBtn').onclick = () => uploadModal();
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  if (S.me && $('#modal').classList.contains('hidden') && e.dataTransfer.files.length) uploadModal([...e.dataTransfer.files]);
});

/* ---------- search, theme, keys ---------- */
let st;
function doSearch() { S.q = $('#search').value.trim(); if (!FILTER_VIEWS.includes(S.view)) go('photos'); else refreshView(); }
$('#search').oninput = () => { clearTimeout(st); st = setTimeout(doSearch, 300); };
if (matchMedia('(max-width:900px)').matches) $('#search').placeholder = 'Search…';
$('#sort').onchange = e => { S.sort = e.target.value; if (LIST_VIEWS.includes(S.view)) loadPhotos(true); };
function toggleTheme() { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.theme = t; }
$('#themeBtn').onclick = toggleTheme;
$('#menuBtn').onclick = () => $('.sidebar').classList.toggle('open');
if (localStorage.theme) document.documentElement.dataset.theme = localStorage.theme;
document.addEventListener('keydown', e => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
  // Ctrl/Cmd/Alt combos belong to the browser (Ctrl+F find, Ctrl+R reload, Ctrl+S ...), never to the app
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // while a dialog is open, keys act on the dialog only (not on the photo behind it)
  if (!$('#modal').classList.contains('hidden')) { if (e.key === 'Escape' && !S.uploading) closeModal(); return; }
  if (SS.on) {
    if (e.key === 'Escape') stopSlideshow();
    else if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePause(); }
    else if (e.key === 'ArrowRight') ssGo(1);
    else if (e.key === 'ArrowLeft') ssGo(-1);
    return;
  }
  if (!$('#lightbox').classList.contains('hidden')) {
    if (e.key === 's' && !typing) return startSlideshow(S.idx);
    if (e.key === 'Escape') { if (typing) document.activeElement.blur(); else closeLightbox(); }
    if (typing) return;
    if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1);
    if (e.key === 'i') toggleInfo();
    if (e.key === 'r') rotatePreview(90);
    if (e.key === 'R') rotatePreview(-90);
    if (e.key === 'f') toggleFav(S.idx, $(`[data-fav="${S.idx}"]`));
  } else if (e.key === 'Escape' && !S.uploading) closeModal();
  else if (e.key === '/' && !typing) { e.preventDefault(); $('#search').focus(); }
});

boot();
