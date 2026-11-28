// Cookie banners: does autoconsent find and reject them, and is the banner gone?
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const SITES = (process.env.SITES || 'https://stackoverflow.com/questions,https://www.ikea.com/us/en/,https://www.theguardian.com/us,https://www.lego.com/en-us,https://www.bbc.com/,https://www.reddit.com/').split(',');
const srv = await serve(8775, {});
const { browser, close, ext } = await start({ port: 8775 });
const out = shotDir();
try {
  await waitForEngine(ext);
  const page = await browser.newPage();
  for (const url of SITES) {
    await page.goto(url, { waitUntil: 'load', timeout: 40000 }).catch(() => {});
    await sleep(8000);
    const tabs = await ext({ type: 'test:tabs' });
    const tab = tabs.find((t) => t.active && /^https/.test(t.url || '')) || tabs.find((t) => (t.url || '').startsWith(url.slice(0, 20)));
    const st = tab ? await ext({ type: 'test:popupFor', tabId: tab.id }) : {};
    // Any visible element that still looks like a cookie banner?
    const visible = await page.evaluate(() => {
      const re = /cookie|consent|gdpr|privacy choices|onetrust|didomi|cmp/i;
      return [...document.querySelectorAll('body *')].filter((el) => {
        if (!re.test(`${el.id} ${el.className}`)) return false;
        const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
        return (cs.position === 'fixed' || cs.position === 'sticky') && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 200 && r.height > 40 && r.bottom > 0 && r.top < innerHeight;
      }).map((el) => `${el.tagName.toLowerCase()}#${el.id}.${String(el.className).slice(0, 40)}`).slice(0, 3);
    }).catch(() => ['eval failed']);
    console.log(new URL(url).hostname.padEnd(22), 'consent:', JSON.stringify(st.consent || null).padEnd(48), 'still visible:', JSON.stringify(visible));
    await page.screenshot({ path: path.join(out, `consent-${new URL(url).hostname}.png`) }).catch(() => {});
  }
  const log = await ext({ type: 'log:get' });
  for (const e of log.filter((e) => e.kind === 'consent')) console.log('  ', e.detail, (e.url || '').slice(0, 60));
} finally {
  await close();
  srv.close();
}
