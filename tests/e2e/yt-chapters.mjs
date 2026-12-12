// Promo parts found through a video's chapters (read from its description):
// a chapter named "Giveaway" is skipped with no captions at all, and a promo
// found in the captions takes the exact edges of the chapter it fills.
// Video: Scott's Bass Lessons 6Uu07QJDq0I (chapters 2:28 Giveaway, 14:01 Full Stack Bassist).
// SponsorBlock is off so its data can't hide anything. Restores settings it changes.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const VID = process.env.VID || '6Uu07QJDq0I';
const srv = await serve(8788, {});
const { browser, close, ext } = await start({ port: 8788 });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const setYt = async (patch) => {
  const d = await ext({ type: 'dash:get' });
  const before = { ...d.settings.youtube };
  Object.assign(d.settings.youtube, patch);
  await ext({ type: 'dash:save', settings: d.settings });
  return before;
};
const video = (page, fn, arg) => page.evaluate(fn, arg).catch(() => null);
const notes = async (re) => (await ext({ type: 'log:get' })).filter((e) => e.kind === 'note' && re.test(e.detail || '')).map((e) => e.detail);
let saved = null;
try {
  await waitForEngine(ext);
  saved = await setYt({ sponsorBlock: false, promoHints: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  await page.goto(`https://www.youtube.com/watch?v=${VID}`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  let playing = false;
  for (let i = 0; i < 30 && !playing; i++) {
    playing = !!(await video(page, () => { const v = document.querySelector('#movie_player video'); if (!v) return false; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.currentTime > 1 && !document.querySelector('.ad-showing'); }));
    if (!playing) await sleep(1000);
  }
  check('video plays', playing);

  // 1. Chapters alone: "Giveaway" (2:28-3:02) is a promo part.
  let found = [];
  for (let i = 0; i < 20 && !found.length; i++) { await sleep(500); found = await notes(new RegExp(`${VID} has a promo at 148s-182s`)); }
  check('the "Giveaway" chapter is found from the description', found.length > 0, found[0] || '');
  const markers = await video(page, () => document.querySelectorAll('.gr-promo-marker').length);
  check('it shows dashed on the progress bar', markers >= 1, `markers=${markers}`);

  // 2. A plug found in the captions fills the "Full Stack Bassist" chapter (14:01-14:24):
  // it takes the chapter's edges. Hidden test browsers get empty captions from
  // YouTube, so a made-up plug of the same shape goes through the capture path.
  const line = (s, text) => ({ tStartMs: Math.round(s * 1000), dDurationMs: 4000, segs: [{ utf8: text }] });
  const events = [];
  for (let s = 0; s < 840; s += 4) events.push(line(s, `so which bass player would you put on there ${s}`));
  ['hey, let me tell you about something. our flagship program', 'called Groove Builder is on sale right now. it is 50% off.',
    'it is the best sale we do all year. if you are interested', 'check it out. it is at groovebuilder.com.']
    .forEach((text, i) => events.push(line(845 + i * 4, text)));
  for (let s = 864; s < 1590; s += 4) events.push(line(s, `what school or online educator is overrated ${s}`));
  check('captions go through the capture path', await ext({ type: 'test:captions', urlMatch: '*://www.youtube.com/watch*', videoId: VID, body: JSON.stringify({ events }) }));
  found = [];
  for (let i = 0; i < 20 && !found.length; i++) { await sleep(500); found = await notes(/has a promo at .*841s-864s/); }
  check('the plug takes the chapter\'s exact edges (841s-864s)', found.length > 0, found[0] || (await notes(new RegExp(VID))).pop() || '');
  check('and still has the giveaway', /148s-182s/.test(found[0] || ''));

  // 3. The skip itself, near the start (hidden test browsers can't seek far into a
  // video): a description whose "Giveaway" chapter runs 0:05-0:19.
  check('a description goes through the same path', await ext({ type: 'test:info', urlMatch: '*://www.youtube.com/watch*', videoId: VID, description: '0:00 Intro\n0:05 Giveaway\n0:19 The rest of it', length: 1591 }));
  await sleep(1000);
  await video(page, () => { const v = document.querySelector('#movie_player video'); v.currentTime = 2; v.play(); });
  let t = 0;
  for (let i = 0; i < 40; i++) { await sleep(400); t = await video(page, () => { const v = document.querySelector('#movie_player video'); if (v.paused) v.play(); return v.currentTime; }); if (t >= 18.5) break; }
  const said = await video(page, () => document.querySelector('#movie_player')?.innerText.match(/Skipped a [^\n]*/)?.[0] || '');
  check('skips the chapter automatically', t >= 18.5 && t < 26 && /Skipped a self-promo \(14s\)/.test(said || ''), `t=${t?.toFixed(1)} "${said}"`);
  await page.screenshot({ path: path.join(out, 'yt-chapter-skip.png') });
} finally {
  if (saved) await setYt(saved).catch(() => {});
  await close();
  srv.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}
