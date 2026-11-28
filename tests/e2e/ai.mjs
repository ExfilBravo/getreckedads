// AI ad hunter: hides ads no filter list knows, leaves real content alone.
// The fixture uses invented class names and a made-up ad host, so the filter
// lists cannot match any of it; only the model can.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const PORT = 8779;
const para = (n) => `<p>${'Paragraph of the real article with ordinary words in it. '.repeat(n)}</p>`;
const PAGE = `<!doctype html><html><head><title>ai</title><style>
  body{font:16px sans-serif;margin:0} .wrap{display:flex;gap:24px;max-width:1200px;margin:0 auto}
  .story{flex:1} .rail{width:320px} .zx-unit{width:300px;height:250px;background:#eee;position:relative}
  .zx-label{font-size:11px;color:#777} .card{border:1px solid #ddd;padding:12px;margin:12px 0}
</style></head><body>
<header style="height:90px;background:#123;color:#fff">Site header <nav><a href="/a">Home</a> <a href="/b">World</a></nav></header>
<div class="wrap">
  <main class="story"><article><h1>Big headline about something</h1>${para(30)}
    <div class="card" id="related"><h3>Related stories</h3><a href="/x">One</a> <a href="/y">Two</a> <a href="/z">Three</a></div>
    ${para(20)}
    <form class="card" id="newsletter"><h3>Get our newsletter</h3><input type="email" placeholder="you@example.com"><button>Sign up</button></form>
    ${para(20)}</article></main>
  <aside class="rail">
    <div class="zx-slot" id="x-one"><div class="zx-label">Sponsored</div>
      <div class="zx-unit"><iframe src="https://cdn.zx-adnet-nonexistent.example/serve?slot=rail1&size=300x250" width="300" height="250" frameborder="0"></iframe></div></div>
    <div class="card" id="about"><h3>About us</h3><p>We are a small newsroom covering the city since 1990.</p></div>
    <div class="zx-slot" id="x-two"><div class="zx-label">Advertisement</div><a href="https://track.zx-adnet-nonexistent.example/click?id=9" style="display:block;width:300px;height:250px;background:#ccd">Buy the amazing gadget today</a></div>
  </aside>
</div></body></html>`;

const srv = await serve(PORT, { '/ai': (req, res) => { res.setHeader('content-type', 'text/html'); res.end(PAGE); } });
const { browser, close, ext } = await start({ port: PORT });
const out = shotDir();
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
try {
  await waitForEngine(ext);
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 1000 });
  await page.goto(`http://grads.test:${PORT}/ai`, { waitUntil: 'load' });
  await sleep(5000);
  const r = await page.evaluate(() => Object.fromEntries(["x-one", "x-two", "related", "newsletter", "about"].map((id) => [id, getComputedStyle(document.getElementById(id)).display])));
  check('AI hid the unknown display ad', r['x-one'] === 'none', JSON.stringify(r));
  check('AI hid the unknown native ad', r['x-two'] === 'none');
  check('AI left real content alone', r.related !== 'none' && r.newsletter !== 'none' && r.about !== 'none');
  const article = await page.evaluate(() => getComputedStyle(document.querySelector('article')).display);
  check('article itself visible', article !== 'none', article);
  await page.screenshot({ path: path.join(out, 'ai.png') });
  const log = await ext({ type: 'log:get' });
  for (const e of log.filter((x) => x.kind === 'ai')) console.log('  log:', e.detail);

  // Teaching: undo the AI here (2 "not an ad" examples), then pick the
  // "About us" box as an ad it missed (1 "ad" example), then save the log.
  const tabs = await ext({ type: 'test:tabs' });
  const tabId = tabs.find((t) => (t.url || '').includes('grads.test')).id;
  await ext({ type: 'ai:undo', tabId, site: 'grads.test' });
  await sleep(800);
  const back = await page.evaluate(() => getComputedStyle(document.getElementById('x-one')).display);
  check('undo shows the AI-hidden boxes again', back !== 'none', back);
  await ext({ type: 'picker:start', tabId });
  await sleep(500);
  const box = await page.evaluate(() => { const r = document.getElementById('about').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.move(box.x, box.y);
  await page.mouse.click(box.x, box.y);
  await sleep(400);
  const vp = page.viewport();
  await page.mouse.click(vp.width - 16 - 14 - 90, vp.height - 16 - 14 - 15);
  await sleep(800);
  const exported = await ext({ type: 'log:export', tabId });
  const fb = exported.aiFeedback || [];
  check('corrections recorded (2 not-ads from undo, 1 ad from picker)', fb.filter((r) => r.label === 0).length >= 2 && fb.filter((r) => r.label === 1).length >= 1, JSON.stringify(fb.map((r) => `${r.label}/${r.source}/${r.f.length}`)));
  check('saved log has entries, settings and engine info', exported.format === 'getreckedads-log-1' && exported.log.length > 0 && exported.settings && exported.engine, `${exported.log.length} entries`);
  const fs = await import('node:fs');
  const file = path.join(out, 'test-log.json');
  fs.writeFileSync(file, JSON.stringify(exported));
  console.log('  saved test log ->', file);
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
