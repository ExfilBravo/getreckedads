// yt-lag under Firefox's profiler: which extension code runs during the
// play/pause toggles. Attributes samples to moz-extension frames.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './firefox.mjs';
import { shotDir } from './harness.mjs';

const OURS = 'getrreckedads@effectiverange';
const UUID = '6d5a1c1e-2f40-4b6c-9a51-6e2b9b0c7a11';
const out = shotDir();
const prof = path.join(out, 'ytlag-profile.json');
fs.rmSync(prof, { force: true });
const ff = await launch({
  extensions: [path.resolve(process.env.EXT_DIR || 'dist')],
  prefs: { 'extensions.webextensions.uuids': JSON.stringify({ [OURS]: UUID }) },
  env: {
    MOZ_PROFILER_STARTUP: '1', MOZ_PROFILER_STARTUP_INTERVAL: '1', MOZ_PROFILER_STARTUP_ENTRIES: String(32 * 1024 * 1024),
    MOZ_PROFILER_STARTUP_FEATURES: 'js,cpu', MOZ_PROFILER_STARTUP_FILTERS: 'GeckoMain,DOM Worker', MOZ_PROFILER_SHUTDOWN: prof,
  },
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let t0, t1;
try {
  await sleep(3000);
  const page = await ff.browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  await page.goto('https://www.youtube.com/watch?v=-lGj0zkLkz8', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  for (let i = 0; i < 30; i++) {
    const ok = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1; }).catch(() => false);
    if (ok) break;
    await sleep(1000);
  }
  await sleep(3000);
  t0 = Date.now();
  await page.evaluate(async () => {
    const btn = document.querySelector('.ytp-play-button');
    for (let i = 0; i < 20; i++) { btn.click(); await new Promise((r) => setTimeout(r, 700)); }
  });
  t1 = Date.now();
} finally {
  const proc = ff.browser.process();
  const endpoint = ff.browser.wsEndpoint().replace(/\/session.*$/, '/session');
  await ff.browser.disconnect().catch(() => {});
  const exited = new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once('exit', r); });
  try {
    const ws = new WebSocket(endpoint);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const send = (id, method, params) => new Promise((res) => { ws.addEventListener('message', function on(ev) { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener('message', on); res(m); } }); ws.send(JSON.stringify({ id, method, params })); });
    await send(1, 'session.new', { capabilities: {} });
    send(2, 'browser.close', {});
  } catch { /* ignore */ }
  await Promise.race([exited, sleep(240000)]);
  fs.rmSync(ff.profile, { recursive: true, force: true });
}
const p = JSON.parse(fs.readFileSync(prof, 'utf8'));
const startTime = p.meta.startTime;
const byFn = {};
let total = 0;
function visit(pp) {
  for (const t of pp.threads || []) {
    const s = t.samples, st = t.stackTable, ft = t.frameTable, strs = t.stringTable;
    if (!s || !st || !ft) continue;
    const iS = s.schema.stack, iT = s.schema.time, iP = st.schema.prefix, iF = st.schema.frame, iL = ft.schema.location;
    const procStart = pp.meta?.startTime ?? startTime;
    for (let k = 0; k < s.data.length; k++) {
      const row = s.data[k];
      const when = procStart + row[iT];
      if (when < t0 || when > t1) continue; // only the toggle window
      let si = row[iS];
      const next = s.data[k + 1];
      const ms = next ? Math.min(Math.max(next[iT] - row[iT], 0), 10) : 1;
      let hit = null;
      for (let g = 0; si != null && g < 500; g++) {
        const loc = strs[ft.data[st.data[si][iF]][iL]] || '';
        const m = loc.match(/^(.*?)\s*\(moz-extension:\/\/([0-9a-f-]+)\/([^:)]+)/);
        if (m) { hit = `${m[1] || '(anon)'} @ ${m[3]}`; break; }
        si = st.data[si][iP];
      }
      if (hit) { byFn[hit] = (byFn[hit] || 0) + ms; total += ms; }
    }
  }
  for (const c of pp.processes || []) visit(c);
}
visit(p);
fs.rmSync(prof, { force: true });
console.log(`extension CPU during the ${((t1 - t0) / 1000).toFixed(1)} s toggle window: ${Math.round(total)} ms`);
for (const [k, v] of Object.entries(byFn).sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(String(Math.round(v)).padStart(7), k);
