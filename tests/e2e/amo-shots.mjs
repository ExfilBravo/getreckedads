// Screenshots for the addons.mozilla.org listing (1280×800). Browses a few
// real news sites with the extension so the numbers are real, then renders the
// built pages over http with a `browser` stand-in that replays that data (the
// same approach as ui.mjs). Output: tests/e2e/out/amo-*.png
import fs from 'node:fs';
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8794;
const SITES = ['https://www.cnn.com/', 'https://www.yahoo.com/', 'https://weather.com/', 'https://www.huffpost.com/', 'https://www.foxnews.com/'];
const out = shotDir();
const DIST = path.resolve('dist-test');
let captured = {};
const mockJs = () => `
const DATA = ${JSON.stringify(captured)};
window.browser = {
  runtime: {
    sendMessage: async (m) => {
      const map = { 'popup:state': DATA.popup, 'dash:get': DATA.dash, 'log:get': DATA.log, 'stats:week': DATA.week, 'sync:make': DATA.xfer, 'yt:local': DATA.local, 'ai:feedbackCount': 3, 'sb:consent': DATA.dash.sbConsent };
      return m.type in map ? map[m.type] : true;
    },
    getURL: (p) => '/ui/' + p,
    connect: () => ({ onMessage: { addListener() {} }, disconnect() {} }),
    openOptionsPage: async () => {},
    getManifest: () => ({ version: DATA.dash.version }),
  },
  permissions: { request: async () => true },
  tabs: { query: async () => [{ id: DATA.tabId, url: 'https://' + DATA.popup.hostname + '/', title: DATA.title, active: true }], create: async () => ({}), reload: async () => {} },
};`;
// A plain frame for the popup shot: the popup at its real size beside a short caption.
const FRAME = (cap, sub) => `<!doctype html><meta charset="utf-8"><body style="margin:0;width:1280px;height:800px;display:flex;align-items:center;justify-content:center;gap:72px;background:linear-gradient(135deg,#1a1a22,#0f0f12);font-family:system-ui,sans-serif;color:#f1f1f4">
<div style="max-width:430px"><div style="font-size:40px;font-weight:800;letter-spacing:-.02em;line-height:1.1">${cap}</div><div style="margin-top:16px;font-size:19px;line-height:1.5;color:#b4b4c0">${sub}</div></div>
<iframe src="/ui/popup.html" style="width:360px;height:700px;border:0;border-radius:14px;box-shadow:0 24px 70px rgba(0,0,0,.6);background:#17171c"></iframe></body>`;

const srv = await serve(PORT, {});
srv.removeAllListeners('request');
srv.on('request', (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname.startsWith('/__control')) { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>control</title>'); }
  if (url.pathname === '/mock.js') { res.setHeader('content-type', 'text/javascript'); res.setHeader('cache-control', 'no-store'); return res.end(mockJs()); }
  if (url.pathname === '/frame') { res.setHeader('content-type', 'text/html'); return res.end(FRAME(url.searchParams.get('c'), url.searchParams.get('s'))); }
  if (url.pathname.startsWith('/ui/')) {
    const f = path.join(DIST, url.pathname.slice(4));
    if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    const ext = path.extname(f);
    res.setHeader('content-type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }[ext] || 'application/octet-stream');
    let body = fs.readFileSync(f);
    if (ext === '.html') body = body.toString().replace('<script src=', '<script src="/mock.js"></script><script src=');
    return res.end(body);
  }
  res.statusCode = 404;
  res.end();
});

const { browser, close, ext } = await start({ port: PORT });
try {
  await waitForEngine(ext);
  const site = await browser.newPage();
  for (const u of SITES) {
    await site.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await sleep(6000);
    await site.evaluate(() => window.scrollBy(0, 3000)).catch(() => {});
    await sleep(2000);
  }
  // The popup shows the last site.
  const tabs = await ext({ type: 'test:tabs' });
  const tab = tabs.find((t) => /^https/.test(t.url || '') && t.active) || tabs.find((t) => /^https/.test(t.url || ''));
  await ext({ type: 'yt:mark', videoId: 'dQw4w9WgXcQ', start: 30, end: 61, category: 'selfpromo' });
  captured = {
    tabId: tab.id, title: tab.title,
    popup: await ext({ type: 'test:popupFor', tabId: tab.id }),
    dash: await ext({ type: 'dash:get' }),
    log: await ext({ type: 'log:get' }),
    week: await ext({ type: 'stats:week' }),
    xfer: await ext({ type: 'sync:make' }),
    local: await ext({ type: 'yt:local' }),
  };
  console.log('captured', captured.popup.hostname, 'blocked here', captured.popup.blocked, 'total', captured.dash.stats.blocked);

  const p = await browser.newPage();
  await p.setViewport({ width: 1280, height: 800 });
  const shot = async (url, name, before) => {
    await p.goto("about:blank"); // a fresh load each time, so the replayed data is re-read
    await p.goto(`http://127.0.0.1:${PORT}${url}`, { waitUntil: 'load' });
    await sleep(800);
    if (before) { await p.evaluate(before); await sleep(500); }
    await p.screenshot({ path: path.join(out, `amo-${name}.png`) });
    console.log('shot', name);
  };
  await shot(`/frame?c=${encodeURIComponent('Ads and trackers, wrecked')}&s=${encodeURIComponent('See what got blocked on every site. One click switches a site off or fixes a broken page, and “Hide an element” removes anything else.')}`, '1-popup');
  await shot('/ui/dashboard.html#overview', '2-overview');
  await shot('/ui/dashboard.html#features', '3-youtube', () => { document.querySelector('.content')?.scrollTo?.(0, 0); const h = [...document.querySelectorAll('h2')].find((x) => x.textContent === 'YouTube'); h?.scrollIntoView({ block: 'start' }); });
  captured.dash.sbConsent = false;
  await shot('/ui/dashboard.html#welcome', '4-welcome');
  captured.dash.sbConsent = true;
  await shot('/ui/dashboard.html#about', '5-devices', () => document.getElementById('xferMake')?.click());
  await shot('/ui/dashboard.html#log', '6-log');
} finally {
  await close();
  srv.close();
}
