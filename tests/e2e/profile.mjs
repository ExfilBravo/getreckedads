// CPU cost of an ad blocker, measured with Firefox's built-in profiler.
// Runs the same browsing session (load, scroll, YouTube playback) with one
// configuration, then attributes every profiler sample whose stack contains
// extension code to that extension, per file and function.
//   node tests/e2e/profile.mjs ours|ubo|none [label]
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './firefox.mjs';
import { shotDir } from './harness.mjs';

const which = process.argv[2] || 'ours';
const label = process.argv[3] || which;
const OURS_ID = 'getrreckedads@effectiverange';
const UBO_ID = 'uBlock0@raymondhill.net';
const UUIDS = { [OURS_ID]: '6d5a1c1e-2f40-4b6c-9a51-6e2b9b0c7a11', [UBO_ID]: '0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d' };
const out = shotDir();
const profPath = path.join(out, `profile-${label}.json`);
fs.rmSync(profPath, { force: true });

const SITES = (process.env.SITES || [
  'https://www.youtube.com/',
  'https://www.youtube.com/watch?v=-lGj0zkLkz8',
  'https://www.reddit.com/r/popular/',
  'https://www.cnn.com/',
  'https://www.theverge.com/',
  'https://weather.com/',
  'https://www.dailymail.co.uk/home/index.html',
  'https://www.foxnews.com/',
].join(',')).split(',');

const exts = which === 'ours' ? [path.resolve(process.env.EXT_DIR || 'dist')] : which === 'ubo' ? [path.resolve('.build/ubo/unpacked')] : [];
const ff = await launch({
  extensions: exts,
  prefs: { 'extensions.webextensions.uuids': JSON.stringify(UUIDS) },
  env: {
    MOZ_PROFILER_STARTUP: '1',
    MOZ_PROFILER_STARTUP_INTERVAL: '1',
    MOZ_PROFILER_STARTUP_ENTRIES: String(32 * 1024 * 1024),
    MOZ_PROFILER_STARTUP_FEATURES: 'js,cpu',
    MOZ_PROFILER_STARTUP_FILTERS: 'GeckoMain,DOM Worker',
    MOZ_PROFILER_SHUTDOWN: profPath,
  },
});
const timings = {};
try {
  await new Promise((r) => setTimeout(r, which === 'ubo' ? 12000 : 4000));
  const page = await ff.browser.newPage();
  for (const url of SITES) {
    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(() => {});
    const loadWall = Date.now() - t0;
    if (url.includes('/watch')) {
      await page.evaluate(() => { const v = document.querySelector('video'); if (v) { v.muted = true; v.play().catch(() => {}); } }).catch(() => {});
      await new Promise((r) => setTimeout(r, 15000));
    } else {
      await new Promise((r) => setTimeout(r, 2500));
      for (let i = 0; i < 8; i++) { await page.evaluate(() => window.scrollBy(0, 700)).catch(() => {}); await new Promise((r) => setTimeout(r, 600)); }
      await new Promise((r) => setTimeout(r, 1500));
    }
    timings[url] = await page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0];
      return n ? { dcl: Math.round(n.domContentLoadedEventEnd - n.startTime), load: Math.round(n.loadEventEnd - n.startTime) } : null;
    }).catch(() => null);
    if (timings[url]) timings[url].wall = loadWall;
  }
} finally {
  await gracefulQuit(ff);
}
fs.rmSync(ff.profile, { recursive: true, force: true });
if (!fs.existsSync(profPath)) { console.error('no profile written'); process.exit(1); }

// Puppeteer force-kills Firefox right after asking it to quit, which cuts the
// profile off mid-write. Instead: drop puppeteer's session, open our own
// WebDriver BiDi session, ask Firefox to quit, and wait for it to exit.
async function gracefulQuit(f) {
  const proc = f.browser.process();
  const endpoint = f.browser.wsEndpoint().replace(/\/session.*$/, '/session');
  await f.browser.disconnect().catch(() => {});
  const exited = new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once('exit', r); });
  try {
    const ws = new WebSocket(endpoint);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const send = (id, method, params) => new Promise((res) => {
      ws.addEventListener('message', function on(ev) { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener('message', on); res(m); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send(1, 'session.new', { capabilities: {} });
    send(2, 'browser.close', {});
  } catch (e) { console.error('graceful quit failed', e.message); }
  const ok = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 240000))]);
  if (!ok) { console.error('Firefox did not exit; killing'); proc.kill(); }
}

// ---------------------------------------------------------------------------
const prof = JSON.parse(fs.readFileSync(profPath, 'utf8'));
const byExt = {};
const add = (ext, key, ms) => {
  byExt[ext] ??= { total: 0, fn: {}, file: {} };
  byExt[ext].total += ms;
  byExt[ext].fn[key] = (byExt[ext].fn[key] || 0) + ms;
  const file = key.split(' @ ')[1] || '?';
  byExt[ext].file[file] = (byExt[ext].file[file] || 0) + ms;
};
const uuidToName = Object.fromEntries(Object.entries(UUIDS).map(([id, u]) => [u, id === OURS_ID ? 'GetWreckedAds' : 'uBlock Origin']));
function visit(p) {
  for (const t of p.threads || []) {
    const s = t.samples; const st = t.stackTable; const ft = t.frameTable; const strs = t.stringTable;
    if (!s || !st || !ft) continue;
    const iStack = s.schema.stack, iTime = s.schema.time;
    const iPrefix = st.schema.prefix, iFrame = st.schema.frame, iLoc = ft.schema.location;
    const data = s.data;
    for (let k = 0; k < data.length; k++) {
      const row = data[k];
      let si = row[iStack];
      if (si === null || si === undefined) continue;
      const next = data[k + 1];
      const ms = next ? Math.min(Math.max(next[iTime] - row[iTime], 0), 10) : 1;
      let found = null;
      for (let guard = 0; si !== null && si !== undefined && guard < 500; guard++) {
        const loc = strs[ft.data[st.data[si][iFrame]][iLoc]] || '';
        const m = loc.match(/^(.*?)\s*\(moz-extension:\/\/([0-9a-f-]+)\/([^:)]+)/);
        if (m) { found = { fn: m[1] || '(anonymous)', uuid: m[2], file: m[3] }; break; }
        si = st.data[si][iPrefix];
      }
      if (found) add(uuidToName[found.uuid] || found.uuid, `${found.fn} @ ${found.file}`, ms);
    }
  }
  for (const c of p.processes || []) visit(c);
}
visit(prof);
const summary = { label, which, timings, ext: {} };
for (const [name, v] of Object.entries(byExt)) {
  summary.ext[name] = {
    totalMs: Math.round(v.total),
    files: Object.fromEntries(Object.entries(v.file).sort((a, b) => b[1] - a[1]).map(([k, x]) => [k, Math.round(x)])),
    top: Object.entries(v.fn).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, x]) => [k, Math.round(x)]),
  };
}
fs.writeFileSync(path.join(out, `profile-${label}.summary.json`), JSON.stringify(summary, null, 1));
fs.rmSync(profPath, { force: true });
console.log(JSON.stringify(summary, null, 1));
