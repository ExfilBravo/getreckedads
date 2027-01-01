// "Mark it yourself": use the ✂ player button to mark part of a video, reload, and
// check playback jumps over it. The part is near the start on purpose: YouTube stalls
// a hidden, signed-out Firefox that jumps far ahead, with or without an ad blocker.
// Never presses "Share" (that would publish to SponsorBlock's real database).
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const VID = process.env.VID || '6Uu07QJDq0I';
const A = Number(process.env.FROM || 10), B = Number(process.env.TO || 20);
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const srv = await serve(8783, {});
const { browser, close, ext } = await start({ port: 8783 });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const startPlaying = async (page) => {
  for (let i = 0; i < 30; i++) {
    const ok = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1 && !document.querySelector('.ad-showing'); }).catch(() => false);
    if (ok) return true;
    await sleep(1000);
  }
  return false;
};
try {
  await waitForEngine(ext);
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  await page.goto(`https://www.youtube.com/watch?v=${VID}`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  check('video plays', await startPlaying(page));
  await sleep(1500);
  const hasBtn = await page.evaluate(() => !!document.querySelector('#movie_player .ytp-right-controls .gr-mark-btn'));
  check('✂ button is in the player controls', hasBtn);

  await page.evaluate((a) => { const v = document.querySelector('#movie_player video'); v.currentTime = a; document.querySelector('.gr-mark-btn').click(); }, A);
  await sleep(600);
  const firstToast = await page.evaluate(() => document.querySelector('#movie_player')?.innerText.match(/Start marked at [0-9:]+/)?.[0] || '');
  check('first press marks the start', firstToast.includes(`Start marked at ${mmss(A)}`), firstToast);
  await page.evaluate((b) => { const v = document.querySelector('#movie_player video'); v.currentTime = b; document.querySelector('.gr-mark-btn').click(); }, B);
  await sleep(600);
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.pause(); });
  await page.mouse.move(683, 500);
  await page.screenshot({ path: path.join(out, 'sb-mark-picker.png') });
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('#movie_player button')].find((x) => x.textContent === 'Self-promotion');
    if (!b) return false;
    b.click();
    return true;
  });
  check('category picker offers Self-promotion', clicked);
  await sleep(1200);
  const saved = await page.evaluate(() => document.querySelector('#movie_player')?.innerText.match(/Saved: [^\n]*/)?.[0] || '');
  check('saved toast', saved.includes(`Saved: Self-promotion ${mmss(A)}`) && saved.includes(mmss(B)), saved);
  await page.screenshot({ path: path.join(out, 'sb-mark-saved.png') });
  const local = await ext({ type: 'yt:local' });
  check('stored locally', (local[VID] || []).some((s) => s.category === 'selfpromo' && Math.abs(s.start - A) < 1 && Math.abs(s.end - B) < 1 && !s.shared), JSON.stringify(local[VID]));

  // Same page, no reload: rewind before the part and play through it (the
  // case the user hit: marked it, played it again, it wasn't skipped).
  await page.evaluate((a) => { const v = document.querySelector('#movie_player video'); v.currentTime = a - 2; v.play(); }, A);
  for (let i = 0; i < 20; i++) {
    const tt = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; });
    if (tt > A + 1) break;
    await sleep(500);
  }
  await sleep(1500);
  const tSame = await page.evaluate(() => document.querySelector('#movie_player video').currentTime);
  check(`same page, rewound: skips ${A}s -> ${B}s`, tSame >= B - 0.5, `t=${tSame.toFixed(1)}`);
  // And again (a second rewind must skip too).
  await page.evaluate((a) => { const v = document.querySelector('#movie_player video'); v.currentTime = a - 2; v.play(); }, A);
  for (let i = 0; i < 20; i++) {
    const tt = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; });
    if (tt > A + 1) break;
    await sleep(500);
  }
  await sleep(1500);
  const tAgain = await page.evaluate(() => document.querySelector('#movie_player video').currentTime);
  check('second rewind skips again', tAgain >= B - 0.5, `t=${tAgain.toFixed(1)}`);

  // Fresh load: it must now skip by itself.
  await page.goto(`https://www.youtube.com/watch?v=${VID}`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await startPlaying(page);
  await sleep(2000);
  await page.evaluate((a) => { const v = document.querySelector('#movie_player video'); v.currentTime = a - 2; v.play(); }, A);
  // Give the seek time to buffer, then let it play through the start point.
  for (let i = 0; i < 20; i++) {
    const tt = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; });
    if (tt > A + 1) break;
    await sleep(500);
  }
  await sleep(1500);
  const t = await page.evaluate(() => document.querySelector('#movie_player video').currentTime);
  check(`after reload it skips ${A}s -> ${B}s`, t >= B - 0.5, `t=${t.toFixed(1)}`);
  const markers = await page.evaluate(() => document.querySelectorAll('.gr-sb-marker').length);
  check('your part shows on the progress bar', markers >= 1, `markers=${markers}`);
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
