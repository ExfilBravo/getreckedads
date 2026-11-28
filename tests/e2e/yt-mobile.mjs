// YouTube on a phone (m.youtube.com with Firefox for Android's user agent, in
// a phone-sized hidden window): the ✂ button sits in the player's top-right
// controls, the category picker opens above YouTube's touch layer with big
// targets, a marked part is stored and skipped, community segments skip, and
// markers land on the mobile progress bar. Cleans up its own mark; never
// presses Share.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const UA = 'Mozilla/5.0 (Android 16; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0';
const VID = '-lGj0zkLkz8'; // community sponsor segment ~18.5s-128.3s
const srv = await serve(8786, {});
const { browser, close, ext } = await start({ port: 8786, prefs: { 'general.useragent.override': UA } });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const vid = (fn, arg) => (p) => p.evaluate(fn, arg);
try {
  await waitForEngine(ext);
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 860, hasTouch: true, isMobile: true });
  const tt = [];
  page.on('request', (r) => { if (/\/api\/timedtext/.test(r.url())) tt.push(Date.now()); });
  await page.goto(`https://m.youtube.com/watch?v=${VID}`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  let playing = false;
  for (let i = 0; i < 30 && !playing; i++) {
    playing = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1 && !document.querySelector('.ad-showing'); }).catch(() => false);
    if (!playing) {
      // Phone YouTube stalls at 0:00 until a real tap; give it one every few seconds.
      if (i % 4 === 2) await page.mouse.click(206, 110);
      await sleep(1000);
    }
  }
  check('mobile video plays', playing, JSON.stringify(await page.evaluate(() => { const v = document.querySelector('video'); return { t: v && v.currentTime, paused: v && v.paused, ad: !!document.querySelector('.ad-showing') }; })));
  check('this is the phone layout', await page.evaluate(() => document.querySelector('#movie_player').classList.contains('ytp-mweb-player')));

  // Captions get read on the phone too (loaded out of sight if CC is off), and
  // CC ends up the way it started.
  const ccState = () => page.evaluate(() => { try { return !!document.querySelector('#movie_player').getOption('captions', 'track')?.languageCode; } catch { return false; } });
  const ccAtStart = await ccState();
  let ttSeen = 0;
  for (let i = 0; i < 40 && !ttSeen; i++) { await sleep(300); ttSeen = tt.length; }
  let settled = false;
  for (let i = 0; i < 40 && !settled; i++) { await sleep(500); settled = !(await page.evaluate(() => !!document.getElementById('gr-yt-quietcc'))) && (await ccState()) === ccAtStart; }
  check('captions are fetched for promo spotting, CC left as it was', ttSeen > 0 && settled, `requests=${ttSeen} ccAtStart=${ccAtStart}`);

  // Show YouTube's controls (a tap on the video), then look for ✂.
  let hasBtn = false;
  for (let i = 0; i < 10 && !hasBtn; i++) {
    await page.mouse.click(206, 110);
    await sleep(500);
    hasBtn = await page.evaluate(() => !!document.querySelector('#player-control-overlay .player-controls-top-right .gr-mark-btn'));
  }
  check('✂ is in the top-right player controls', hasBtn);
  const size = await page.evaluate(() => { const r = document.querySelector('.gr-mark-btn').getBoundingClientRect(); return [r.width, r.height]; });
  check('✂ is a finger-sized target (≥44px)', size[0] >= 44 && size[1] >= 44, JSON.stringify(size));
  await page.screenshot({ path: path.join(out, 'yt-mobile-controls.png') });

  // Mark 3s-9s: tap ✂ at 3s, again at 9s.
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.currentTime = 3; v.pause(); document.querySelector('.gr-mark-btn').click(); });
  await sleep(500);
  const t1 = await page.evaluate(() => document.querySelector('#player-container-id')?.innerText.match(/Start marked at [0-9:]+/)?.[0] || '');
  check('first tap marks the start', t1.includes('Start marked at 0:03'), t1);
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.currentTime = 9; document.querySelector('.gr-mark-btn').click(); });
  await sleep(500);
  const pick = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Self-promotion');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { h: r.height, onTop: top === b || b.contains(top) };
  });
  check('picker is a bottom sheet with big, uncovered buttons', !!pick && pick.h >= 40 && pick.onTop, JSON.stringify(pick));
  await page.screenshot({ path: path.join(out, 'yt-mobile-picker.png') });
  // A real tap on it (not a script click), to prove taps reach it.
  const box = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Self-promotion'); const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  await page.mouse.click(box[0], box[1]);
  await sleep(1200);
  const local = await ext({ type: 'yt:local' });
  const mine = (local[VID] || []).find((s) => Math.abs(s.start - 3) < 1 && Math.abs(s.end - 9) < 1);
  check('marked part stored', !!mine && mine.category === 'selfpromo', JSON.stringify(local[VID]));
  await page.screenshot({ path: path.join(out, 'yt-mobile-saved.png') });

  // Community segment skips on the phone layout too.
  await page.evaluate(() => { const v = document.querySelector('#movie_player video'); v.currentTime = 17; v.play(); });
  let t = 0;
  for (let i = 0; i < 16; i++) { await sleep(500); t = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; }); if (t > 120) break; }
  check('sponsor read skipped on the phone layout', t > 120, `t=${t.toFixed(1)}`);
  await page.mouse.click(206, 110);
  await sleep(600);
  const markers = await page.evaluate(() => document.querySelectorAll('yt-progress-bar .gr-sb-marker').length);
  check('markers on the mobile progress bar', markers >= 1, `markers=${markers}`);

  if (mine) await ext({ type: 'yt:unmark', videoId: VID, uuid: mine.uuid });

  // With CC switched off on the phone: captions are loaded out of sight, then CC goes back off.
  await page.evaluate(() => { const p = document.querySelector('#movie_player'); try { p.setOption('captions', 'track', {}); p.unloadModule('captions'); } catch { /* ignore */ } });
  await sleep(800);
  tt.length = 0;
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  // Note whether the out-of-sight caption style ever appears (it lasts about a second).
  await page.evaluate(() => { window.__sawQuiet = false; new MutationObserver(() => { if (document.getElementById('gr-yt-quietcc')) window.__sawQuiet = true; }).observe(document.documentElement, { childList: true, subtree: true }); }).catch(() => {});
  for (let i = 0; i < 30; i++) {
    const ok = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1; }).catch(() => false);
    if (ok) break;
    if (i % 4 === 2) await page.mouse.click(206, 110);
    await sleep(1000);
  }
  const offAtStart = !(await ccState());
  let hid = false;
  for (let i = 0; i < 50 && !(tt.length && hid); i++) { await sleep(300); hid = await page.evaluate(() => window.__sawQuiet === true); }
  let backOff = false;
  for (let i = 0; i < 30 && !backOff; i++) { await sleep(500); backOff = !(await ccState()) && !(await page.evaluate(() => !!document.getElementById('gr-yt-quietcc'))); }
  // (The loader only runs when CC is off, so hidden=true also proves CC started off.)
  check('phone, CC off: captions loaded out of sight, CC back off after', tt.length > 0 && hid && backOff, `offAtStart=${offAtStart} requests=${tt.length} hidden=${hid} backOff=${backOff}`);
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
