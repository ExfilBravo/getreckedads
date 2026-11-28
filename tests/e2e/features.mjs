// The "better than uBO" extras: anti-adblock wall breaker, floating video
// closer, redirect unwrapping, CNAME uncloaking, Relaxed/Off site modes,
// the element picker, and a full list rebuild in the worker.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8776;
const H = (body, extra = '') => (req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><html><head><title>t</title>${extra}</head><body>${body}</body></html>`); };
const filler = '<p>' + 'Real article text. '.repeat(400) + '</p>';
const srv = await serve(PORT, {
  '/wall': H(`${filler}<div id="wall" style="position:fixed;inset:0;background:rgba(0,0,0,.85);color:#fff;z-index:9999;display:grid;place-items:center"><div><h2>Ad blocker detected</h2><p>Please disable your ad blocker to continue reading.</p></div></div>
    <script>setTimeout(()=>{document.body.style.overflow='hidden'},10)</script>`),
  '/sticky': H(`${filler}<div id="floater" style="position:fixed;right:16px;bottom:16px;width:400px;height:225px;background:#000;z-index:999"><video id="v" muted autoplay loop style="width:100%;height:100%"></video></div>`),
  '/ads': H(`<div class="inplayer-ad" id="ad2" style="height:60px;background:red">AD</div><div class="promo-box" id="pick-me" style="height:80px;background:orange">PICK ME</div><p class="content">content</p>
    <script src="https://www.google-analytics.com/analytics.js"></script>`),
});
const { browser, close, ext } = await start({ port: PORT });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const base = `http://grads.test:${PORT}`;
try {
  await waitForEngine(ext);
  const page = await browser.newPage();

  // Anti-adblock wall
  await page.goto(`${base}/wall`, { waitUntil: 'load' });
  await sleep(2500);
  const wall = await page.evaluate(() => ({ wall: !!document.getElementById('wall'), overflow: getComputedStyle(document.body).overflow }));
  check('anti-adblock wall removed and scrolling unlocked', !wall.wall && wall.overflow !== 'hidden', JSON.stringify(wall));

  // Floating video
  await page.goto(`${base}/sticky`, { waitUntil: 'load' });
  await page.evaluate(() => window.scrollTo(0, 800));
  await sleep(4000);
  const fl = await page.evaluate(() => getComputedStyle(document.getElementById('floater')).display);
  check('floating video player closed', fl === 'none', fl);

  // Redirect unwrapping (Google's /url wrapper) and tracking params
  await page.goto('https://www.google.com/url?q=https://example.com/?utm_medium=email%26keep=1&sa=D', { waitUntil: 'load', timeout: 30000 }).catch(() => {});
  check('Google redirect unwrapped + utm stripped', page.url() === 'https://example.com/?keep=1', page.url());

  // CNAME uncloaking on real sites: request a first-party-looking subdomain.
  for (const [site, cloaked] of [['https://www.cnn.com/robots.txt', 'https://smetrics.cnn.com/b/ss/test/1/JS-2.0/s1'], ['https://www.liberation.fr/robots.txt', 'https://f7ds.liberation.fr/col2/test'], ['https://www.verizon.com/robots.txt', 'https://smetrics.verizon.com/favicon.ico']]) {
    await page.goto(site, { waitUntil: 'load', timeout: 30000 }).catch(() => {});
    const r = await page.evaluate((u) => fetch(u, { mode: 'no-cors' }).then(() => 'loaded', () => 'failed'), cloaked);
    const log = await ext({ type: 'log:get' });
    const e = log.reverse().find((x) => (x.url || '').startsWith(cloaked.slice(0, 30)));
    check(`disguised tracker ${new URL(cloaked).hostname} stopped${cloaked.includes('verizon') ? ' (only findable by CNAME lookup)' : ''}`, r === 'failed' && !!e && (!cloaked.includes('verizon') || e.kind === 'uncloak'), `${r} via ${e?.kind} ${e?.detail || ''} ${e?.filter || ''}`);
  }

  // Site modes: relaxed keeps network blocking but drops hiding; off drops all.
  const tabId = async () => (await ext({ type: 'test:tabs' })).find((t) => (t.url || '').includes('grads.test')).id;
  const probe = () => page.evaluate(() => ({ hidden: getComputedStyle(document.getElementById('ad2')).display === 'none', ga: typeof window.ga }));
  await page.goto(`${base}/ads`, { waitUntil: 'load' });
  await sleep(800);
  let p = await probe();
  let st = await ext({ type: 'test:popupFor', tabId: await tabId() });
  check('mode on: hidden + blocked', p.hidden && st.blocked >= 1, JSON.stringify({ ...p, blocked: st.blocked }));
  await ext({ type: 'site:set', site: 'grads.test', mode: 'relaxed' });
  await page.goto(`${base}/ads`, { waitUntil: 'load' });
  await sleep(800);
  p = await probe();
  st = await ext({ type: 'test:popupFor', tabId: await tabId() });
  check('mode relaxed: not hidden, still blocked', !p.hidden && st.blocked >= 1 && st.mode === 'relaxed', JSON.stringify({ ...p, blocked: st.blocked, mode: st.mode }));
  await ext({ type: 'site:set', site: 'grads.test', mode: 'off' });
  await page.goto(`${base}/ads`, { waitUntil: 'load' });
  await sleep(800);
  p = await probe();
  st = await ext({ type: 'test:popupFor', tabId: await tabId() });
  check('mode off: nothing blocked', !p.hidden && st.blocked === 0, JSON.stringify({ ...p, blocked: st.blocked }));
  await ext({ type: 'site:set', site: 'grads.test', mode: 'on' });

  // Element picker: open it, click the element, save.
  await page.goto(`${base}/ads`, { waitUntil: 'load' });
  await sleep(500);
  await ext({ type: 'picker:start', tabId: await tabId() });
  await sleep(500);
  const box = await page.evaluate(() => { const r = document.getElementById('pick-me').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.move(box.x, box.y);
  await page.mouse.click(box.x, box.y);
  await sleep(500);
  await page.screenshot({ path: path.join(out, 'picker.png') });
  // "Hide it for good" is the bottom-right button of the panel (16px inset).
  const vp = page.viewport() || { width: 1280, height: 900 };
  await page.mouse.click(vp.width - 16 - 14 - 90, vp.height - 16 - 14 - 15);
  await sleep(800);
  const d = await ext({ type: 'dash:get' });
  const picked = await page.evaluate(() => getComputedStyle(document.getElementById('pick-me')).display);
  check('picker saved a rule and hid the element', /grads\.test##(#pick-me|.*promo-box)/.test(d.settings.myFilters) && picked === 'none', JSON.stringify({ filters: d.settings.myFilters.trim(), picked }));

  // Full list download + rebuild in the worker.
  const t0 = Date.now();
  const r = await ext({ type: 'lists:update', refetch: true });
  const rules = r.lists.reduce((a, l) => a + (l.network || 0) + (l.cosmetic || 0), 0);
  check('lists downloaded and rebuilt in the worker', r.engine.source === 'rebuilt' && !r.engine.lastError && rules > 150000, `${rules} rules in ${Date.now() - t0} ms, errors: ${r.lists.filter((l) => l.error).map((l) => `${l.id}: ${l.error}`).join('; ') || 'none'}`);
  await page.goto(`${base}/ads`, { waitUntil: 'load' });
  await sleep(800);
  p = await probe();
  check('still blocking after rebuild', p.hidden, JSON.stringify(p));
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
