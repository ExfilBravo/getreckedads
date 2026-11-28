// Smoke test: network blocking, element hiding, CSP-proof early scriptlets,
// procedural filters and link cleaning on a local fixture page.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8770;
const PAGE = `<!doctype html><html><head><title>fixture</title>
<script src="https://www.google-analytics.com/analytics.js"></script>
<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>
</head><body>
<h1>Fixture</h1>
<ins class="adsbygoogle" id="ad1" data-ad-client="ca-pub-1" style="display:block;width:300px;height:250px;background:red">AD</ins>
<div class="inplayer-ad" id="ad2" style="height:60px;background:red">DOM-BASED</div>
<div id="div-gpt-ad-123" style="height:90px;background:red">BANNER</div>
<div class="content">real content</div>
<a id="lnk" href="https://example.com/?utm_source=x&id=7&fbclid=abc">link</a>
<script src="/inline-check.js"></script>
</body></html>`;

const html = (csp) => (req, res) => {
  // Strict CSP that still allows the two ad hosts, so the stand-in redirect
  // (to a moz-extension: URL) is what CSP has to judge.
  if (csp) res.setHeader('content-security-policy', "script-src 'self' https://www.google-analytics.com https://pagead2.googlesyndication.com");
  res.setHeader('content-type', 'text/html');
  res.end(PAGE);
};
const srv = await serve(PORT, {
  '/plain': html(false),
  '/csp': html(true),
  '/inline-check.js': (req, res) => { res.setHeader('content-type', 'text/javascript'); res.end('window.__seen = window.grAdsTest;'); },
});
const { browser, close, ext } = await start({ port: PORT });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
try {
  console.log(`engine ready after ${await waitForEngine(ext)} ms`);
  const d = await ext({ type: 'dash:get' });
  d.settings.myFilters = [
    'grads.test##+js(set-constant, grAdsTest, 42)',
    'grads.test##a#lnk:has-text(link):style(outline: 3px solid rgb(0, 255, 0) !important)',
  ].join('\n');
  await ext({ type: 'dash:save', settings: d.settings });
  await sleep(300);
  const page = await browser.newPage();
  for (const u of [`http://grads.test:${PORT}/plain`, `http://grads.test:${PORT}/csp`]) {
    await page.goto(u, { waitUntil: 'load' });
    await sleep(1200);
    const r = await page.evaluate(() => ({
      ad1: getComputedStyle(document.getElementById('ad1')).display,
      banner: getComputedStyle(document.getElementById('div-gpt-ad-123')).display,
      dom: getComputedStyle(document.getElementById('ad2')).display,
      content: getComputedStyle(document.querySelector('.content')).display,
      early: window.__seen,
      now: window.grAdsTest,
      outline: getComputedStyle(document.getElementById('lnk')).outlineColor,
    }));
    const tag = u.endsWith('csp') ? '[strict CSP]' : '[no CSP]';
    check(`${tag} ad elements hidden (base, specific, DOM-based)`, r.ad1 === 'none' && r.banner === 'none' && r.dom === 'none', JSON.stringify([r.ad1, r.banner, r.dom]));
    check(`${tag} real content visible`, r.content !== 'none');
    check(`${tag} scriptlet ran before page scripts`, r.early === 42, `seen=${r.early} now=${r.now}`);
    check(`${tag} procedural :has-text/:style filter`, r.outline === 'rgb(0, 255, 0)', r.outline);
  }
  // Script stand-ins must load even under a strict CSP (they are extension
  // files, not data: URLs): uBO's analytics stub defines window.ga.
  const stub = await page.evaluate(() => typeof window.ga);
  check('[strict CSP] script stand-in loaded', stub === 'function', stub);
  await page.screenshot({ path: path.join(out, 'fixture.png') });

  const tabs = await ext({ type: 'test:tabs' });
  const t = tabs.find((x) => (x.url || '').includes('grads.test'));
  const st = await ext({ type: 'test:popupFor', tabId: t.id });
  check('popup counts blocked requests', st.blocked >= 2, JSON.stringify({ blocked: st.blocked, top: st.topHosts }));

  // Link cleaning happens on mousedown, before the browser follows the link.
  const href = await page.evaluate(() => {
    const a = document.getElementById('lnk');
    a.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return a.href;
  });
  check('link cleaned on mousedown', href === 'https://example.com/?id=7', href);

  const log = await ext({ type: 'log:get' });
  console.log('  tab under test', t.id);
  for (const e of log.slice(-8)) console.log('  log', e.tabId, e.kind, e.type || '', (e.url || '').slice(0, 70), '|', e.filter || '', '|', e.list || '', '|', e.detail || '');
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
