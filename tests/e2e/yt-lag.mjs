// YouTube play/pause responsiveness: click the player's play button 20 times
// and time (a) until the video fires play/pause and (b) until the next frame
// is painted. Run per configuration: none | ours | ubo.
//   node tests/e2e/yt-lag.mjs ours
import path from 'node:path';
import { launch } from './firefox.mjs';

const which = process.argv[2] || 'ours';
const exts = which === 'ours' ? [path.resolve(process.env.EXT_DIR || 'dist')] : which === 'ubo' ? [path.resolve('.build/ubo/unpacked')] : [];
const ff = await launch({ extensions: exts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await sleep(which === 'ubo' ? 10000 : 3000);
  const page = await ff.browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  await page.goto('https://www.youtube.com/watch?v=-lGj0zkLkz8', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  for (let i = 0; i < 30; i++) {
    const ok = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1 && !document.querySelector('.ad-showing'); }).catch(() => false);
    if (ok) break;
    await sleep(1000);
  }
  await sleep(3000);
  const res = await page.evaluate(async () => {
    const v = document.querySelector('#movie_player video');
    const btn = document.querySelector('.ytp-play-button');
    const out = [];
    for (let i = 0; i < 20; i++) {
      const wantPause = !v.paused;
      const t0 = performance.now();
      const evt = new Promise((r) => v.addEventListener(wantPause ? 'pause' : 'playing', () => r(performance.now() - t0), { once: true }));
      btn.click();
      const tEvent = await Promise.race([evt, new Promise((r) => setTimeout(() => r(-1), 3000))]);
      const tPaint = await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t0))));
      out.push({ tEvent, tPaint });
      await new Promise((r) => setTimeout(r, 700));
    }
    return out;
  });
  const ev = res.map((r) => r.tEvent).filter((x) => x >= 0).sort((a, b) => a - b);
  const pt = res.map((r) => r.tPaint).sort((a, b) => a - b);
  const med = (a) => a[Math.floor(a.length / 2)];
  console.log(`${which.padEnd(5)} toggle->video event: median ${med(ev).toFixed(0)} ms, worst ${ev[ev.length - 1].toFixed(0)} ms | toggle->painted: median ${med(pt).toFixed(0)} ms, worst ${pt[pt.length - 1].toFixed(0)} ms | timeouts ${res.filter((r) => r.tEvent < 0).length}`);
} finally {
  await ff.close();
}
