// Sanity check of the RELEASE build (dist/, no test bridge): load it and make
// sure blocking, hiding and early scriptlets work from the page's point of view.
import http from 'node:http';
import path from 'node:path';
import { launch } from './firefox.mjs';

const PAGE = `<!doctype html><title>r</title><script src="https://www.google-analytics.com/analytics.js"></script>
<div class="inplayer-ad" id="a">AD</div><div id="div-gpt-ad-1">AD</div><p id="c">content</p>`;
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(PAGE); }).listen(8777);
const ff = await launch({ extensions: [path.resolve('dist')], prefs: { 'network.dns.localDomains': 'grads.test' } });
let ok = true;
try {
  await new Promise((r) => setTimeout(r, 1500));
  const p = await ff.browser.newPage();
  await p.goto('http://grads.test:8777/', { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 1500));
  const r = await p.evaluate(() => ({
    a: getComputedStyle(document.getElementById('a')).display,
    b: getComputedStyle(document.getElementById('div-gpt-ad-1')).display,
    c: getComputedStyle(document.getElementById('c')).display,
    gaStub: typeof window.ga,
    gaLoaded: performance.getEntriesByType('resource').some((e) => e.name.includes('google-analytics.com') && e.transferSize > 0),
  }));
  ok = r.a === 'none' && r.b === 'none' && r.c !== 'none' && !r.gaLoaded;
  console.log(ok ? 'PASS' : 'FAIL', 'release build blocks and hides', JSON.stringify(r));
} finally {
  await ff.close();
  srv.close();
}
process.exit(ok ? 0 : 1);
