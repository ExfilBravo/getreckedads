// The element picker on a phone: a coarse (finger) pointer and a phone-sized
// window. Tap to pick, an on-screen Cancel, a bottom sheet with finger-sized
// buttons, "Pick something else", and saving with a tap.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8789;
const page404 = (body) => (req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>t</title></head><body style="margin:0;font:16px sans-serif">${body}</body></html>`); };
const srv = await serve(PORT, {
  '/phone': page404(`<h1 style="padding:12px">News</h1><div id="wrong" style="height:90px;margin:12px;background:#9cf">Real story teaser</div>
    <div class="sponsor-strip" id="pick-me" style="height:90px;margin:12px;background:orange">SPONSORED: buy stuff</div>
    <p style="padding:12px">${'Article text. '.repeat(80)}</p>`),
});
const { browser, close, ext } = await start({
  port: PORT,
  prefs: { 'ui.primaryPointerCapabilities': 1, 'ui.allPointerCapabilities': 1, 'general.useragent.override': 'Mozilla/5.0 (Android 16; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0' },
});
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const ui = (page, fn, arg) => page.evaluate((src, a) => {
  const host = [...document.documentElement.children].find((e) => e.shadowRoot && e.shadowRoot.querySelector('.panel'));
  return new Function('sr', 'a', src)(host?.shadowRoot, a);
}, fn, arg);
const centerOf = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel);
const button = (page, a) => ui(page, `const b = [...sr.querySelectorAll('button[data-a="${a}"]')].find((x) => x.offsetParent !== null); if (!b) return null; const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.height];`);
try {
  await waitForEngine(ext);
  // The AI ad hunter would take the fake ad away first; this is about picking it by hand.
  const before = await ext({ type: 'dash:get' });
  before.settings.ai.enabled = false;
  await ext({ type: 'dash:save', settings: before.settings });
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 860 });
  await page.goto(`http://grads.test:${PORT}/phone`, { waitUntil: 'load' });
  check('page sees a finger pointer', await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
  const [tab] = (await ext({ type: 'test:tabs' })).filter((t) => t.url.includes('/phone'));
  await ext({ type: 'picker:start', tabId: tab.id });
  await sleep(500);
  const hint = await ui(page, "const h = sr.querySelector('.hint'); return h && !h.hidden ? h.textContent : '';");
  check('says “Tap” and offers an on-screen Cancel', /Tap the thing/.test(hint) && /Cancel/.test(hint), hint);

  // Tap the wrong box first, then "Pick something else", then the right one.
  let [x, y] = await centerOf(page, '#wrong');
  await page.touchscreen.tap(x, y);
  await sleep(400);
  const sheet = await ui(page, "const p = sr.querySelector('.panel'); const r = p.getBoundingClientRect(); return { show: p.classList.contains('show'), left: r.left, width: r.width, bottom: innerHeight - r.bottom };");
  check('a bottom sheet the full width of the screen', sheet.show && sheet.left === 0 && sheet.width >= 410 && Math.abs(sheet.bottom) < 1, JSON.stringify(sheet));
  const sizes = await ui(page, "return [...sr.querySelectorAll('.panel button')].map((b) => Math.round(b.getBoundingClientRect().height));");
  check('every button is finger-sized (≥44px)', sizes.length >= 6 && sizes.every((h) => h >= 44), JSON.stringify(sizes));
  await page.screenshot({ path: path.join(out, 'picker-touch.png') });
  const again = await button(page, 'again');
  await page.touchscreen.tap(again[0], again[1]);
  await sleep(300);
  check('“Pick something else” brings the wrong box back', await page.evaluate(() => getComputedStyle(document.getElementById('wrong')).display !== 'none'));
  [x, y] = await centerOf(page, '#pick-me');
  await page.touchscreen.tap(x, y);
  await sleep(400);
  const save = await button(page, 'save');
  await page.touchscreen.tap(save[0], save[1]);
  await sleep(800);
  const d = await ext({ type: 'dash:get' });
  const shown = await page.evaluate(() => [getComputedStyle(document.getElementById('pick-me')).display, getComputedStyle(document.getElementById('wrong')).display]);
  check('tap-saved rule hides the sponsored strip only', /grads\.test##.*(pick-me|sponsor-strip)/.test(d.settings.myFilters) && shown[0] === 'none' && shown[1] !== 'none', JSON.stringify({ f: d.settings.myFilters.trim(), shown }));
  d.settings.myFilters = '';
  await ext({ type: 'dash:save', settings: d.settings });
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
