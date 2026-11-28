// Screenshots of the real popup / dashboard / blocked page. WebDriver BiDi
// cannot attach to moz-extension: pages, so: browse a real site with the
// extension, capture the live data it reports, then serve the built pages
// over http with a `browser` stand-in that replays that data.
import fs from 'node:fs';
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8771;
const dark = process.argv.includes('--dark');
const siteUrl = process.argv.find((a) => a.startsWith('http')) || 'https://www.cnn.com/';
const out = shotDir();
const DIST = path.resolve('dist-test');

let captured = {};
const mockJs = () => `
const DATA = ${JSON.stringify(captured)};
window.browser = {
  runtime: {
    sendMessage: async (m) => {
      if (m.type === 'popup:state') return DATA.popup;
      if (m.type === 'dash:get') return DATA.dash;
      if (m.type === 'log:get') return DATA.log;
      if (m.type === 'stats:week') return DATA.week;
      if (m.type === 'sync:make') return DATA.xfer;
      if (m.type === 'sync:pending') return DATA.preview;
      if (m.type === 'yt:local') return {};
      if (m.type === 'ai:feedbackCount') return 0;
      return true;
    },
    getURL: (p) => '/ui/' + p,
    connect: () => ({ onMessage: { addListener() {} }, disconnect() {} }),
    openOptionsPage: async () => {},
    getManifest: () => ({ version: DATA.dash.version }),
  },
  tabs: {
    query: async () => [{ id: DATA.tabId, url: DATA.popup.hostname ? 'https://' + DATA.popup.hostname + '/' : '', title: DATA.title, active: true }],
    create: async () => ({}), reload: async () => {},
  },
};`;

const srv = await serve(PORT, {});
// Static UI routes: /ui/<file> from dist-test, with the mock injected into HTML.
srv.removeAllListeners('request');
srv.on('request', (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname.startsWith('/__control')) { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>control</title>'); }
  if (url.pathname === '/mock.js') { res.setHeader('content-type', 'text/javascript'); return res.end(mockJs()); }
  if (url.pathname.startsWith('/ui/')) {
    const f = path.join(DIST, url.pathname.slice(4));
    if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    const ext = path.extname(f);
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
    res.setHeader('content-type', type);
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
  await site.goto(siteUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(7000);
  const tabs = await ext({ type: 'test:tabs' });
  const tab = tabs.find((t) => (t.url || '').startsWith(siteUrl.slice(0, 18)));
  captured = {
    tabId: tab.id,
    title: tab.title,
    popup: await ext({ type: 'test:popupFor', tabId: tab.id }),
    dash: await ext({ type: 'dash:get' }),
    log: await ext({ type: 'log:get' }),
    week: await ext({ type: 'stats:week' }),
    xfer: await ext({ type: 'sync:make' }),
  };
  // An import preview: the code was made before this device turned two things on.
  {
    const d = await ext({ type: 'dash:get' });
    d.settings.youtube.hideShorts = true;
    d.settings.sites['example.com'] = { mode: 'off' };
    await ext({ type: 'dash:save', settings: d.settings });
    const other = await ext({ type: 'dash:get' });
    other.settings.youtube.hideShorts = false;
    other.settings.myFilters = 'example.org##.promo\n';
    await ext({ type: 'dash:save', settings: other.settings });
    const made = await ext({ type: 'sync:make' });
    other.settings.youtube.hideShorts = true;
    other.settings.myFilters = '';
    await ext({ type: 'dash:save', settings: other.settings });
    await ext({ type: 'sync:paste', code: made.code });
    captured.preview = await ext({ type: 'sync:pending' });
    await ext({ type: 'sync:cancel' });
  }
  fs.writeFileSync(path.join(out, 'captured.json'), JSON.stringify(captured, null, 1).slice(0, 2_000_000));
  console.log('captured', captured.popup.hostname, 'blocked', captured.popup.blocked, 'log', captured.log.length);

  const p = await browser.newPage();
  if (dark) await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]).catch(() => {});
  const shoot = async (url, name, w, h) => {
    await p.setViewport({ width: w, height: h });
    await p.goto(`http://127.0.0.1:${PORT}/ui/${url}`, { waitUntil: 'load' });
    await sleep(700);
    await p.screenshot({ path: path.join(out, `${name}${dark ? '-dark' : ''}.png`) });
    console.log('shot', name);
  };
  await shoot('popup.html', 'popup', 350, 600);
  for (const t of ['overview', 'lists', 'features', 'log']) await shoot(`dashboard.html#${t}`, `dash-${t}`, 1280, 900);
  await shoot('dashboard.html#features', 'dash-mobile', 390, 844);
  await shoot('dashboard.html#about', 'dash-about', 1280, 900);
  await p.evaluate(() => document.getElementById('xferMake')?.click());
  await sleep(500);
  await p.screenshot({ path: path.join(out, `dash-about-qr${dark ? '-dark' : ''}.png`) });
  console.log('shot dash-about-qr', await p.evaluate(() => !!document.querySelector('#xferQr svg')));
  await shoot('dashboard.html#import', 'dash-import', 1280, 900);
  await shoot('dashboard.html#overview', 'dash-overview-mobile', 390, 844);
  await shoot(`blocked.html#${encodeURIComponent(JSON.stringify({ url: 'https://malware.example/download.exe', filter: '||malware.example^$document', list: 'uBlock filters – Badware risks' }))}`, 'blocked', 1000, 640);
} finally {
  await close();
  srv.close();
}
