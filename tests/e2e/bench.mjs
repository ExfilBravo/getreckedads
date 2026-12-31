// Side-by-side: no blocker vs uBlock Origin vs GetWreckedAds on real sites.
// Same hidden Firefox build, fresh throwaway profile per configuration.
import path from 'node:path';
import fs from 'node:fs';
import { start, serve, waitForEngine, sleep, shotDir } from './harness.mjs';
import { launch } from './firefox.mjs';

const SITES = (process.env.SITES || 'https://www.cnn.com/,https://www.forbes.com/,https://weather.com/,https://www.dailymail.co.uk/home/index.html,https://www.foxnews.com/,https://www.accuweather.com/,https://www.theverge.com/,https://www.speedtest.net/').split(',');
const UBO = path.resolve('.build/ubo/unpacked');
const out = shotDir();

async function measure(page, url) {
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load', timeout: 35000 }).catch(() => {});
  await sleep(6000);
  const m = await page.evaluate(() => {
    const host = location.hostname.split('.').slice(-2).join('.');
    const res = performance.getEntriesByType('resource');
    const nav = performance.getEntriesByType('navigation')[0];
    const hosts = new Set();
    let bytes = nav ? nav.transferSize : 0;
    let third = 0;
    for (const r of res) {
      bytes += r.transferSize || 0;
      try { const h = new URL(r.name).hostname; if (!h.endsWith(host)) { hosts.add(h); third++; } } catch {}
    }
    const frames = [...document.querySelectorAll('iframe')].filter((f) => {
      const r = f.getBoundingClientRect(); const cs = getComputedStyle(f);
      return r.width >= 120 && r.height >= 60 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    }).length;
    return { requests: res.length, thirdParty: third, hosts: hosts.size, kb: Math.round(bytes / 1024), load: nav ? Math.round(nav.loadEventEnd - nav.startTime) : -1, frames };
  }).catch((e) => ({ error: String(e).slice(0, 80) }));
  return { ...m, wall: Date.now() - t0 };
}

async function runConfig(name) {
  let ff;
  if (name === 'ours') {
    const srv = await serve(8772, {});
    ff = await start({ port: 8772 });
    await waitForEngine(ff.ext);
    ff.srv = srv;
  } else {
    ff = await launch({ extensions: name === 'ubo' ? [UBO] : [] });
    if (name === 'ubo') await sleep(12000); // let uBO load its bundled lists
  }
  const page = await ff.browser.newPage();
  const results = {};
  for (const url of SITES) {
    results[url] = await measure(page, url);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(out, `bench-${name}-${new URL(url).hostname}.png`) }).catch(() => {});
    console.log(name.padEnd(5), new URL(url).hostname.padEnd(24), JSON.stringify(results[url]));
  }
  await ff.close();
  ff.srv?.close();
  return results;
}

const configs = (process.env.CONFIGS || 'none,ubo,ours').split(',');
const all = {};
for (const c of configs) all[c] = await runConfig(c);
fs.writeFileSync(path.join(out, 'bench.json'), JSON.stringify(all, null, 1));

const sum = (c, k) => SITES.reduce((a, s) => a + (all[c]?.[s]?.[k] > 0 ? all[c][s][k] : 0), 0);
console.log('\nTOTALS across', SITES.length, 'sites');
console.log('config  requests  3rd-party  3p-hosts   KB   visible-iframes  load-ms(sum)');
for (const c of configs) console.log(c.padEnd(7), String(sum(c, 'requests')).padStart(8), String(sum(c, 'thirdParty')).padStart(10), String(sum(c, 'hosts')).padStart(9), String(sum(c, 'kb')).padStart(6), String(sum(c, 'frames')).padStart(12), String(sum(c, 'load')).padStart(14));
