// Proves the Developer Edition setup on its own: no signature override and no
// WebDriver install — the policy must install the unsigned extension and the
// autoconfig must let it run. Throwaway profile, hidden window.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BIN = 'C:/Program Files/Firefox Developer Edition/firefox.exe';
const PAGE = `<!doctype html><title>d</title><script src="https://www.google-analytics.com/analytics.js"></script>
<div class="inplayer-ad" id="a">AD</div><div id="div-gpt-ad-1">AD</div><p id="c">content</p>`;
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(PAGE); }).listen(8778);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'grads-dev-'));
const browser = await puppeteer.launch({
  browser: 'firefox', executablePath: BIN, headless: true, userDataDir: profile,
  extraPrefsFirefox: { 'network.dns.localDomains': 'grads.test' },
});
let ok = false;
try {
  let r;
  for (let i = 0; i < 12; i++) {
    await new Promise((res) => setTimeout(res, 2500));
    const p = await browser.newPage();
    await p.goto('http://grads.test:8778/', { waitUntil: 'load' });
    await new Promise((res) => setTimeout(res, 1200));
    r = await p.evaluate(() => ({
      ad: getComputedStyle(document.getElementById('a')).display,
      gpt: getComputedStyle(document.getElementById('div-gpt-ad-1')).display,
      content: getComputedStyle(document.getElementById('c')).display,
      gaLoaded: performance.getEntriesByType('resource').some((e) => e.name.includes('google-analytics.com') && e.transferSize > 0),
    }));
    await p.close();
    ok = r.ad === 'none' && r.gpt === 'none' && r.content !== 'none' && !r.gaLoaded;
    if (ok) break;
  }
  console.log(ok ? 'PASS' : 'FAIL', 'Developer Edition auto-installed GetWreckedAds and it blocks/hides', JSON.stringify(r));
} finally {
  await browser.close().catch(() => {});
  srv.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
