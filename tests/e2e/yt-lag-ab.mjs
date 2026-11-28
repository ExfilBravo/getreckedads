// Which feature causes the YouTube play/pause lag? Turns one feature off
// (via the test bridge) and measures toggle latency.
//   node tests/e2e/yt-lag-ab.mjs <none|cosmetic|scriptlets|prune|ytskip|promo|all>
import { start, serve, waitForEngine, sleep } from './harness.mjs';

const off = process.argv[2] || 'none';
const PORT = 8790 + Math.floor(Math.random() * 50);
const srv = await serve(PORT, {});
const { browser, close, ext } = await start({ port: PORT });
try {
  await waitForEngine(ext);
  const d = await ext({ type: 'dash:get' });
  const s = d.settings;
  if (off === 'cosmetic' || off === 'all') s.cosmetic = false;
  if (off === 'scriptlets' || off === 'all') s.scriptlets = false;
  if (off === 'prune' || off === 'all') s.youtube.prune = false;
  if (off === 'ytskip' || off === 'all') { s.youtube.autoSkip = false; s.youtube.sponsorBlock = false; }
  if (off === 'promo' || off === 'all') s.youtube.promoHints = false;
  if (process.env.SKIP) s.scriptletSkip = process.env.SKIP.split(',');
  await ext({ type: 'dash:save', settings: s });
  await sleep(500);
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  await page.goto('https://www.youtube.com/watch?v=-lGj0zkLkz8', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  for (let i = 0; i < 30; i++) {
    const ok = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1; }).catch(() => false);
    if (ok) break;
    await sleep(1000);
  }
  await sleep(3000);
  const info = await page.evaluate(() => ({ sheets: document.styleSheets.length }));
  const res = await page.evaluate(async () => {
    const v = document.querySelector('#movie_player video');
    const btn = document.querySelector('.ytp-play-button');
    const out = [];
    for (let i = 0; i < 16; i++) {
      const wantPause = !v.paused;
      const t0 = performance.now();
      const evt = new Promise((r) => v.addEventListener(wantPause ? 'pause' : 'playing', () => r(performance.now() - t0), { once: true }));
      btn.click();
      const tEvent = await Promise.race([evt, new Promise((r) => setTimeout(() => r(-1), 3000))]);
      const tPaint = await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t0))));
      out.push({ tEvent, tPaint, pause: wantPause });
      await new Promise((r) => setTimeout(r, 700));
    }
    return out;
  });
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const pauses = res.filter((r) => r.pause && r.tEvent >= 0).map((r) => r.tEvent);
  const plays = res.filter((r) => !r.pause && r.tEvent >= 0).map((r) => r.tEvent);
  const paints = res.map((r) => r.tPaint);
  console.log(`off=${(process.env.SKIP || off).slice(0, 40).padEnd(40)} pause median ${med(pauses)?.toFixed(0)} ms | play median ${med(plays)?.toFixed(0)} ms | paint median ${med(paints).toFixed(0)} worst ${Math.max(...paints).toFixed(0)} ms | timeouts ${res.filter((r) => r.tEvent < 0).length} | page stylesheets ${info.sheets}`);
} finally {
  await close();
  srv.close();
}
