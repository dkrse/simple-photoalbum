// Regenerates docs/screenshots/*.png from a running instance (see README → Screenshots).
// Expects the admin account to be admin/admin and some photos in the library.
// Optional env: APP_URL (default http://localhost:5104/), APP_USER, APP_PASS, VIEW_PHOTO_ID (photo opened in the viewer).
const puppeteer = require('puppeteer');
const URL = process.env.APP_URL || 'http://localhost:5104/', OUT = '/out/';
const USER = process.env.APP_USER || 'admin', PASS = process.env.APP_PASS || 'admin', VIEW_ID = +(process.env.VIEW_PHOTO_ID || 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const imgs = p => p.waitForFunction(() => [...document.images].filter(i => i.offsetParent).every(i => i.complete), {timeout: 20000}).catch(() => {});
(async () => {
  const b = await puppeteer.launch({args: ['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width: 1440, height: 900});
  await p.goto(URL); await sleep(800);
  await p.screenshot({path: OUT + 'login.png'});
  await p.type('input[name=username]', USER); await p.type('input[name=password]', PASS);
  await p.click('#loginForm button'); await sleep(1500); await imgs(p); await sleep(600);
  await p.screenshot({path: OUT + 'library.png'});

  // search
  await p.type('#search', 'NGC'); await sleep(1200); await imgs(p);
  await p.screenshot({path: OUT + 'search.png'});
  await p.evaluate(() => { const s = document.querySelector('#search'); s.value = ''; s.dispatchEvent(new Event('input')); }); await sleep(1200);

  // viewer
  const idx = Math.max(0, await p.evaluate(id => S.photos.findIndex(x => x.id === id), VIEW_ID));
  await p.click(`.card[data-i="${idx}"]`); await sleep(2000);
  await p.screenshot({path: OUT + 'viewer.png'});
  await p.click('#iExif'); await sleep(800);
  await p.evaluate(() => document.querySelector('#exifBox').scrollIntoView());  await sleep(300);
  await p.screenshot({path: OUT + 'exif.png'});
  // zoom + hidden panel
  await p.click('#lbToggle'); await sleep(400);
  await p.mouse.move(820, 430);
  for (let i = 0; i < 9; i++) { await p.mouse.wheel({deltaY: -100}); await sleep(60); }
  await sleep(800);
  await p.screenshot({path: OUT + 'zoom.png'});
  await p.click('#lbToggle'); await p.keyboard.press('Escape'); await sleep(400);

  // select mode
  await p.click('#selBtn'); await sleep(200);
  for (const i of [0, 2, 3, 5]) await p.click(`.card[data-i="${i}"]`);
  await sleep(300); await p.screenshot({path: OUT + 'select.png'});
  await p.click('#selCancel'); await sleep(200);

  const nav = async v => { await p.click(`#nav a[data-v="${v}"]`); await sleep(1200); await imgs(p); await sleep(400); };
  await nav('albums'); await p.screenshot({path: OUT + 'albums.png'});
  await p.click('#uploadBtn'); await sleep(700); await p.screenshot({path: OUT + 'upload.png'});
  await p.keyboard.press('Escape'); await sleep(300);
  // the page scrolls inside .main, so use a tall window to capture whole pages
  const tall = async (file, h) => { await p.setViewport({width: 1440, height: h}); await sleep(500); await p.screenshot({path: OUT + file}); await p.setViewport({width: 1440, height: 900}); };
  await nav('statistics'); await tall('statistics.png', 1750);
  await nav('users'); await p.screenshot({path: OUT + 'users.png'});
  await nav('settings'); await tall('settings.png', 1020);
  await p.click('#pwBtn'); await sleep(500); await p.screenshot({path: OUT + 'password.png'});
  await p.keyboard.press('Escape');

  // light theme
  await p.evaluate(() => { localStorage.theme = 'light'; }); await p.goto(URL); await sleep(1500); await imgs(p); await sleep(500);
  await p.screenshot({path: OUT + 'light.png'});
  // mobile
  await p.setViewport({width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true});
  await p.evaluate(() => { localStorage.theme = 'dark'; }); await p.goto(URL); await sleep(1500); await imgs(p); await sleep(500);
  await p.screenshot({path: OUT + 'mobile.png'});
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
