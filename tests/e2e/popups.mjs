// Pop-up and redirect blocking (what stops eztvx.to-style "click anywhere,
// get an ad" scripts). Local pages on fake domains; adcash.com is pointed at the
// test server so EasyList's real `||adcash.com^$popup` rule is the one used.
//  1. a page that opens an ad tab on your first click: the tab is closed
//  2. a page that opens itself in a new tab and sends this one to an ad: stopped
//  3. a link to the same kind of address that YOU click still opens
//  4. still works with the site in Relaxed mode; does nothing with it switched off
//  5. a site moving between its own pages is left alone
import { start, serve, waitForEngine, sleep } from './harness.mjs';

const PORT = 8796;
const H = (body) => (req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><html><head><title>t</title></head><body style="font:16px sans-serif">${body}</body></html>`); };
const AD = `http://adcash.com:${PORT}/go?zone=1`;
const AD2 = `http://myadcash.com:${PORT}/go?zone=2`;
const MINE = `http://popup-only.grads.test:${PORT}/landing`;
const srv = await serve(PORT, {
  '/popunder': H(`<input id="q" placeholder="Search" style="width:400px;height:40px"><script>
    let fired = false; document.addEventListener('click', () => { if (fired) return; fired = true; window.open(${JSON.stringify(AD)}); }, true);</script>`),
  '/tabunder': H(`<input id="q" placeholder="Search" style="width:400px;height:40px"><script>
    document.addEventListener('click', () => { window.open(location.href); location.href = ${JSON.stringify(AD2)}; }, { once: true, capture: true });</script>`),
  '/mylink': H(`<a id="l" href="${MINE}" target="_blank" style="display:block;width:300px;height:40px;background:#cdf">My link</a>
    <button id="b" style="width:300px;height:40px">Script pop-up</button><script>document.getElementById('b').onclick = () => window.open(${JSON.stringify(MINE)});</script>`),
  '/hop': H(`<input id="q" style="width:400px;height:40px"><script>document.addEventListener('click', () => { location.href = '/landing'; }, { once: true });</script>`),
  '/go': H('ad landing page'),
  '/landing': H('landing'),
});
const { browser, close, ext } = await start({
  port: PORT,
  prefs: { 'network.dns.localDomains': 'grads.test,www.grads.test,site.grads.test,other.grads.test,popup-only.grads.test,adcash.com,myadcash.com', 'dom.disable_open_during_load': true },
});
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const tabsNow = async () => (await ext({ type: 'test:tabs' })).map((t) => t.url);
const clickAt = async (page, sel) => {
  const r = await page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, sel);
  await page.mouse.click(r[0], r[1]);
};
const setMode = (mode) => ext({ type: 'site:set', site: 'grads.test', mode });
try {
  await waitForEngine(ext);
  check('EasyList pop-up rule loaded', (await ext({ type: 'test:popupMatch', url: AD, opener: `http://site.grads.test:${PORT}/popunder` })) === '||adcash.com^$subdocument');
  const d = await ext({ type: 'dash:get' });
  d.settings.myFilters = '||popup-only.grads.test^$popup\n';
  await ext({ type: 'dash:save', settings: d.settings });
  await sleep(300);
  let page = await browser.newPage();

  // 1. Pop-under on first click.
  await page.goto(`http://site.grads.test:${PORT}/popunder`, { waitUntil: 'load' });
  await clickAt(page, '#q');
  await sleep(2500);
  let tabs = await tabsNow();
  check('ad tab opened by the page is closed', !tabs.some((u) => u.includes('adcash.com')), JSON.stringify(tabs));
  check('you are still on the page', page.url().endsWith('/popunder'), page.url());
  let log = await ext({ type: 'log:get' });
  check('the log says so', log.some((e) => e.kind === 'popup' && /closed a pop-up ad to adcash\.com/.test(e.detail || '')));

  // 2. Tab-under: the site re-opens itself and sends this tab to an ad.
  await page.goto(`http://site.grads.test:${PORT}/tabunder`, { waitUntil: 'load' });
  await clickAt(page, '#q');
  await sleep(2500);
  check('this tab is NOT sent to the ad', page.url().endsWith('/tabunder'), page.url());
  tabs = await tabsNow();
  check('no ad page anywhere', !tabs.some((u) => u.includes('myadcash.com')), JSON.stringify(tabs));
  log = await ext({ type: 'log:get' });
  check('the log names the stopped redirect', log.some((e) => e.kind === 'popup' && /stopped site\.grads\.test from sending the page to an ad at myadcash\.com/.test(e.detail || '')));

  // 3. Your own link click vs a script pop-up to the same address.
  page = await browser.newPage(); // the tab-under left two copies of the page; carry on in a fresh tab
  await page.goto(`http://site.grads.test:${PORT}/mylink`, { waitUntil: 'load' });
  await clickAt(page, '#b');
  await sleep(2000);
  check('a script pop-up to a pop-up-listed address is closed', !(await tabsNow()).some((u) => u.includes('popup-only')));
  await page.bringToFront();
  await clickAt(page, '#l');
  await sleep(2000);
  tabs = await tabsNow();
  check('the same address opens fine when YOU click a link to it', tabs.some((u) => u.includes('popup-only.grads.test')), JSON.stringify(tabs));
  for (const t of (await ext({ type: 'test:tabs' })).filter((x) => x.url.includes('popup-only'))) await ext({ type: 'test:close', tabId: t.id });

  // 4. Relaxed keeps pop-up blocking; Off lets it through.
  await page.bringToFront();
  await setMode('relaxed');
  await page.goto(`http://site.grads.test:${PORT}/popunder`, { waitUntil: 'load' });
  await clickAt(page, '#q');
  await sleep(2500);
  check('Relaxed mode still closes ad pop-ups', !(await tabsNow()).some((u) => u.includes('adcash.com')));
  // Off: the pop-up blocker stays out of it (MINE is only listed as a pop-up, so nothing else blocks it).
  await setMode('off');
  await page.bringToFront();
  await page.goto(`http://site.grads.test:${PORT}/mylink`, { waitUntil: 'load' });
  await clickAt(page, '#b');
  await sleep(2500);
  const offTabs = await tabsNow();
  check('switched off: the site behaves as it would without us', offTabs.some((u) => u.includes('popup-only.grads.test')), JSON.stringify(offTabs));
  await setMode('on');
  for (const t of (await ext({ type: 'test:tabs' })).filter((x) => /adcash|popup-only/.test(x.url))) await ext({ type: 'test:close', tabId: t.id });

  // 5. A site's own navigation.
  await page.bringToFront();
  await page.goto(`http://site.grads.test:${PORT}/hop`, { waitUntil: 'load' });
  await clickAt(page, '#q');
  await sleep(1500);
  check('a site moving to its own page is left alone', page.url().endsWith('/landing'), page.url());
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
