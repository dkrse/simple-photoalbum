// Seeds the isolated e2e instance (app-e2e) with demo photos for the README screenshots,
// so private photos of real users never end up in the docs.
// Put the demo images into a directory mounted at /seed/files (see README → Regenerating screenshots).
// Album names and favorites match the astro demo set (M 51, M 42, ...); other images simply stay unsorted.
const fs = require('fs');
const URL = process.env.APP_URL;
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 120; i++) { try { if ((await fetch(URL + 'api/me')).status === 401) break; } catch {} await sleep(500); }
  const login = await fetch(URL + 'api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = async (path, body, method) => (await fetch(URL + 'api' + path, { method: method || (body ? 'POST' : 'GET'), headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  await api('/me/settings', { sort: 'added', page_size: 60, paging: 'infinite', accent: 'green', slideshow_effect: 'fade', slideshow_interval: 5, slideshow_progress: true }, 'PUT');
  await api('/users', { username: 'guest', password: 'guest123' });
  const files = fs.readdirSync('/seed/files').sort();
  for (const f of files) {
    const fd = new FormData();
    fd.append('files', new Blob([fs.readFileSync('/seed/files/' + f)]), f);
    await fetch(URL + 'api/photos', { method: 'POST', headers: { Cookie: cookie }, body: fd });
  }
  const photos = (await api('/photos?page_size=100')).photos;
  const idsOf = keys => photos.filter(p => keys.some(k => p.title.includes(k))).map(p => p.id);
  const g = (await api('/albums', { name: 'Galaxies', description: 'Spiral and irregular galaxies' })).id;
  const n = (await api('/albums', { name: 'Nebulae', description: 'Emission and planetary nebulae' })).id;
  const m = (await api('/albums', { name: 'Moon' })).id;
  await api('/photos/album', { ids: idsOf(['_M_31_', '_M_51_', '_M_33_', '_NGC_253_', '_NGC_5907_', '_NGC_247_', '_IC_1613_']), album_id: g });
  await api('/photos/album', { ids: idsOf(['_NGC_7000_', '_M_42_', '_IC_434_', '_NGC_7293_', '_IC_5146_', '_NGC_1499_', '_M_16_']), album_id: n });
  await api('/photos/album', { ids: idsOf(['Lunar']), album_id: m });
  // a few favorites and tags for a lived-in look
  for (const id of idsOf(['_M_51_', '_M_42_', '_M_45_'])) await api('/photos/' + id, { favorite: true }, 'PATCH');
  for (const id of idsOf(['_M_51_'])) await api('/photos/' + id, { tags: ['galaxy', 'whirlpool', 'seestar'], description: 'Whirlpool Galaxy (M 51) with its companion NGC 5195.' }, 'PATCH');
  console.log('photos', photos.length, 'M51 id', idsOf(['_M_51_'])[0]);
})().catch(e => { console.error(e); process.exit(1); });
