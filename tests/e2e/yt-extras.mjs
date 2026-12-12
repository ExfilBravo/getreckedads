// YouTube extras on desktop: the ";" mark shortcut, promo hints from the
// player's own captions (with SponsorBlock off so its data can't hide the
// read), preferred quality, end-screen cards, and hiding Shorts in search.
// Never presses Share; restores settings it changes.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const VID = '-lGj0zkLkz8'; // GMM: sponsor read ~18.5s-128.3s, has English captions
const srv = await serve(8787, {});
const { browser, close, ext } = await start({ port: 8787 });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const setYt = async (patch) => {
  const d = await ext({ type: 'dash:get' });
  Object.assign(d.settings.youtube, patch);
  await ext({ type: 'dash:save', settings: d.settings });
};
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
  await setYt({ sponsorBlock: false, promoHints: true, hideEndCards: true, quality: 'hd720' });
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  await page.goto(`https://www.youtube.com/watch?v=${VID}`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  check('video plays', await startPlaying(page));

  // CC off (as most people have it): the player is asked to load captions out of
  // sight, and CC is put back exactly as it was.
  const ccOn = () => page.evaluate(() => document.querySelector('.ytp-subtitles-button')?.getAttribute('aria-pressed') === 'true');
  if (await ccOn()) { await page.evaluate(() => document.querySelector('.ytp-subtitles-button').click()); await sleep(800); }
  const prefs = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /caption|subtitle/i.test(k)).map((k) => [k, localStorage.getItem(k)])));
  const tt = [];
  page.on('request', (r) => { if (/\/api\/timedtext/.test(r.url())) tt.push(Date.now()); });
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  // Note whether the out-of-sight caption style ever appears (it lasts about a second).
  await page.evaluate(() => { window.__sawQuiet = false; new MutationObserver(() => { if (document.getElementById('gr-yt-quietcc')) window.__sawQuiet = true; }).observe(document.documentElement, { childList: true, subtree: true }); }).catch(() => {});
  const prefsBefore = await prefs();
  check('CC is off after reload', !(await ccOn()));
  await startPlaying(page);
  let hid = false;
  for (let i = 0; i < 50 && !(tt.length && hid); i++) { await sleep(300); hid = await page.evaluate(() => window.__sawQuiet === true); }
  check('captions were loaded quietly with CC off', tt.length > 0 && hid, `requests=${tt.length} hidden=${hid}`);
  let restored = false;
  for (let i = 0; i < 30 && !restored; i++) { await sleep(500); restored = !(await ccOn()) && !(await page.evaluate(() => !!document.getElementById('gr-yt-quietcc'))); }
  check('CC put back off and captions shown normally again', restored);
  check('your caption settings are untouched', JSON.stringify(await prefs()) === JSON.stringify(prefsBefore), JSON.stringify(prefsBefore));

  // In a real browser the player downloads the captions and we read the copy as
  // it passes. Hidden test browsers get empty captions from YouTube (its bot
  // check), so feed a caption file of the same format through the same path.
  const line = (t, text) => ({ tStartMs: t * 1000, dDurationMs: 4000, segs: [{ utf8: text }] });
  const events = [];
  for (let t = 0; t < 30; t += 4) events.push(line(t, `so we wanted to try this blindfolded challenge number ${t}`));
  ['but first, a quick word from', "today's sponsor, Skillshare.", 'Skillshare is an online learning community', 'with thousands of classes. The first 1000 people',
    'to use the link in the description', 'will get a free trial of Premium membership.', 'Go to skillshare.com/mythical to sign up today.', 'Anyway, back to the game.']
    .forEach((text, i) => events.push(line(30 + i * 4, text)));
  for (let t = 62; t < 300; t += 4) events.push(line(t, `okay rhett it's your turn to guess the brand ${t}`));
  check('captions go through the capture path', await ext({ type: 'test:captions', urlMatch: '*://www.youtube.com/watch*', videoId: VID, body: JSON.stringify({ events }) }));
  let promo = 0;
  for (let i = 0; i < 20 && !promo; i++) { await sleep(500); promo = await page.evaluate(() => document.querySelectorAll('.gr-promo-marker').length); }
  check('the promo shows dashed on the progress bar', promo >= 1, `markers=${promo}`);
  const log = await ext({ type: 'log:get' });
  const note = log.filter((e) => e.kind === 'note' && /has a promo at/.test(e.detail || '')).pop();
  check('the log says where and why', !!note, note?.detail || '');
  const m = /at (\d+)s-(\d+)s/.exec(note?.detail || '');
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    check('found the read where it is (30s-62s, the "back to the game" line too)', a === 30 && b === 62, `${a}-${b}`);
    await page.evaluate((t) => { const v = document.querySelector('#movie_player video'); v.currentTime = t; v.play(); }, Math.max(0, a - 1.5));
    let t = 0;
    for (let i = 0; i < 20; i++) { await sleep(400); t = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; }); if (t >= b - 0.5) break; }
    const said = await page.evaluate(() => document.querySelector('#movie_player')?.innerText.match(/Skipped a [^\n]*/)?.[0] || '');
    check('skips it automatically, no question asked', t >= b - 0.5 && /Skipped a sponsor read \(32s\)/.test(said), `t=${t.toFixed(1)} "${said}"`);
    await page.screenshot({ path: path.join(out, 'yt-promo-auto.png') });
    const undone = await page.evaluate(() => { const u = [...document.querySelectorAll('#movie_player button')].find((x) => x.textContent === 'Undo'); u?.click(); return !!u; });
    await sleep(2500);
    const tBack = await page.evaluate(() => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; });
    check('Undo jumps back and leaves it playing', undone && tBack > a - 2 && tBack < b - 2, `t=${tBack.toFixed(1)}`);
    const marker = await page.evaluate(() => document.querySelectorAll('.gr-promo-marker').length);
    check('after Undo it is no longer treated as a promo', marker === 0, `markers=${marker}`);
  }

  // Preferred quality.
  let q = '';
  for (let i = 0; i < 10; i++) { q = await page.evaluate(() => document.querySelector('#movie_player').getPlaybackQuality?.() || ''); if (q === 'hd720') break; await sleep(500); }
  const avail = await page.evaluate(() => document.querySelector('#movie_player').getAvailableQualityLevels?.() || []);
  check('plays at the preferred quality (720p) or the best below it', q === 'hd720' || (!avail.includes('hd720') && !!q), `${q} of ${avail.join(',')}`);
  check('end-screen cards hidden', await page.evaluate(() => (document.getElementById('gr-yt-tidy')?.textContent || '').includes('.ytp-ce-element')));

  // ";" shortcut marks a start (and not while typing in the search box).
  await page.evaluate(() => { document.querySelector('#movie_player video').currentTime = 5; document.activeElement?.blur?.(); });
  await setYt({ sponsorBlock: true });
  await sleep(500);
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await startPlaying(page);
  await page.evaluate(() => { const i = document.querySelector('input#search, input[name="search_query"]'); i?.focus(); });
  await page.keyboard.press(';');
  await sleep(400);
  const typed = await page.evaluate(() => /Start marked/.test(document.querySelector('#movie_player')?.innerText || ''));
  check('“;” is ignored while typing in search', !typed);
  await page.evaluate(() => { document.activeElement?.blur?.(); document.body.focus(); });
  await page.mouse.click(400, 300); // focus the player
  await page.keyboard.press(';');
  await sleep(500);
  const marked = await page.evaluate(() => document.querySelector('#movie_player')?.innerText.match(/Start marked at [0-9:]+/)?.[0] || '');
  check('“;” marks a start on desktop', !!marked, marked);
  await page.evaluate(() => [...document.querySelectorAll('#movie_player button')].find((x) => x.textContent === 'Cancel')?.click());

  // Shorts in search: there first, gone once hidden.
  const shortsVisible = () => page.evaluate(() => [...document.querySelectorAll('a[href^="/shorts/"]')].filter((a) => a.getClientRects().length && a.offsetParent !== null).length);
  await page.goto('https://www.youtube.com/results?search_query=bass+guitar+lesson', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(5000);
  await page.evaluate(() => window.scrollBy(0, 2500));
  await sleep(2000);
  const before = await shortsVisible();
  await setYt({ hideShorts: true });
  await sleep(800);
  const after = await shortsVisible();
  check('Shorts in search are hidden once switched on (live, no reload)', before > 0 && after === 0, `before=${before} after=${after}`);
  await page.screenshot({ path: path.join(out, 'yt-shorts-hidden.png') });
} finally {
  await setYt({ sponsorBlock: true, promoHints: true, hideEndCards: false, hideShorts: false, quality: 'auto' }).catch(() => {});
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
