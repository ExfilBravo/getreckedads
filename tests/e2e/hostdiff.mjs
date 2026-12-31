// Which third-party hosts load under uBO vs GetWreckedAds on one site.
import path from 'node:path';
import { start, serve, waitForEngine, sleep } from './harness.mjs';
import { launch } from './firefox.mjs';

const url = process.argv[2] || 'https://www.cnn.com/';
const MODE = process.argv[3] || 'hosts';
const UBO = path.resolve('.build/ubo/unpacked');
async function hosts(page) {
  await page.goto(url, { waitUntil: 'load', timeout: 35000 }).catch(() => {});
  await sleep(7000);
  return page.evaluate((process_mode) => {
    const host = location.hostname.split('.').slice(-2).join('.');
    const m = {};
    for (const r of performance.getEntriesByType('resource')) {
      try { const u = new URL(r.name); const k = process_mode === 'urls' ? u.origin + u.pathname : u.hostname; if (process_mode === 'urls' ? (r.transferSize || r.decodedBodySize) : !u.hostname.endsWith(host)) m[k] = (m[k] || 0) + (r.transferSize || r.decodedBodySize || 0); } catch {}
    }
    return m;
  }, MODE);
}
const u = await launch({ extensions: [UBO] }); await sleep(12000);
const hu = await hosts(await u.browser.newPage()); await u.close();
const srv = await serve(8773, {}); const o = await start({ port: 8773 }); await waitForEngine(o.ext);
const ho = await hosts(await o.browser.newPage());
const log = await o.ext({ type: 'log:get' });
await o.close(); srv.close();
const all = new Set([...Object.keys(hu), ...Object.keys(ho)]);
for (const h of [...all].sort()) {
  const a = h in hu ? `${Math.round(hu[h] / 1024)}KB` : '-';
  const b = h in ho ? `${Math.round(ho[h] / 1024)}KB` : '-';
  if ((h in hu) !== (h in ho) || Math.abs((hu[h] || 0) - (ho[h] || 0)) > 50000) console.log(h.slice(0, 110).padEnd(45), 'ubo', a.padStart(7), ' ours', b.padStart(7));
}
console.log('our log kinds:', JSON.stringify(log.reduce((m, e) => (m[e.kind] = (m[e.kind] || 0) + 1, m), {})));
