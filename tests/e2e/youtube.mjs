// YouTube: page loads and plays, ad payloads get pruned, no ad shows, and
// SponsorBlock skips a known sponsor read (GMM -lGj0zkLkz8: 18.5s-128.3s).
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8774;
const VIDEOS = (process.env.VIDEOS || '-lGj0zkLkz8,221AHxzcXCs,hpAPHvCWmks').split(',');
const srv = await serve(PORT, {});
const { browser, close, ext } = await start({ port: PORT });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
try {
  await waitForEngine(ext);
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  for (const id of VIDEOS) {
    await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    // Wait for the player and make sure it is playing (muted, for autoplay rules).
    let state;
    for (let i = 0; i < 30; i++) {
      state = await page.evaluate(() => {
        const v = document.querySelector('#movie_player video');
        if (!v) return null;
        v.muted = true;
        if (v.paused) v.play().catch(() => {});
        return { t: v.currentTime, dur: v.duration, paused: v.paused, ad: !!document.querySelector('.html5-video-player.ad-showing') };
      }).catch(() => null);
      if (state && state.t > 1) break;
      await sleep(1000);
    }
    check(`${id} plays`, !!state && state.t > 1 && !state.ad, JSON.stringify(state));
    let sawAd = false;
    for (let i = 0; i < 8; i++) {
      if (await page.evaluate(() => !!document.querySelector('.html5-video-player.ad-showing')).catch(() => false)) sawAd = true;
      await sleep(500);
    }
    check(`${id} no ad shown`, !sawAd);
    if (id === '-lGj0zkLkz8') {
      const markers = await page.evaluate(() => document.querySelectorAll('.gr-sb-marker').length);
      check('SponsorBlock markers on the progress bar', markers > 0, `markers=${markers}`);
      await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.currentTime = 17; v.play(); });
      await sleep(4500);
      const t = await page.evaluate(() => document.querySelector('#movie_player video').currentTime);
      check('SponsorBlock skipped the 18.5-128.3 s sponsor read', t > 128, `t=${t.toFixed(1)}`);
      await page.screenshot({ path: path.join(out, 'youtube.png') });
    }
  }
  const tabs = await ext({ type: 'test:tabs' });
  const tab = tabs.find((t) => (t.url || '').includes('youtube.com'));
  const st = await ext({ type: 'test:popupFor', tabId: tab.id });
  console.log('popup state', JSON.stringify({ blocked: st.blocked, ytPruned: st.ytPruned, sponsor: st.sponsor }));
  const log = await ext({ type: 'log:get' });
  const kinds = log.reduce((m, e) => (m[e.kind] = (m[e.kind] || 0) + 1, m), {});
  console.log('log kinds', JSON.stringify(kinds));
  for (const e of log.filter((e) => e.kind === 'ytprune' || e.kind === 'sponsor' || (e.kind === 'note' && /page fixes/.test(e.detail || ''))).slice(-10)) console.log('  ', e.kind, e.detail);
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
