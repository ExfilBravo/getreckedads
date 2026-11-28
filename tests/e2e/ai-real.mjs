// What does the AI hunter hide on real sites, on top of the filter lists?
// Prints every AI decision so a human can judge it, plus a screenshot each.
import path from 'node:path';
import { start, serve, waitForEngine, shotDir, sleep } from './harness.mjs';

const SITES = (process.env.SITES || [
  'https://www.cnn.com/', 'https://www.foxnews.com/', 'https://www.theverge.com/', 'https://www.dailymail.co.uk/home/index.html',
  'https://www.allrecipes.com/', 'https://www.ign.com/', 'https://www.weather.com/', 'https://www.reddit.com/r/popular/',
  'https://www.yahoo.com/', 'https://www.huffpost.com/',
].join(',')).split(',');
const srv = await serve(8781, {});
const { browser, close, ext } = await start({ port: 8781 });
const out = shotDir();
try {
  await waitForEngine(ext);
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  let total = 0;
  for (const url of SITES) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await sleep(6000);
    for (let i = 0; i < 4; i++) { await page.evaluate(() => window.scrollBy(0, 800)).catch(() => {}); await sleep(1500); }
    await sleep(2000);
    const hits = await page.evaluate(() => [...document.querySelectorAll('[data-grads-ai]')].map((el) => {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.split(' ').slice(0, 2).join('.')}` : ''} "${t.slice(0, 80)}"`;
    })).catch(() => []);
    total += hits.length;
    console.log(`== ${new URL(url).hostname}: ${hits.length} hidden by AI`);
    for (const h of hits) console.log('    ', h);
    await page.screenshot({ path: path.join(out, `ai-real-${new URL(url).hostname}.png`) }).catch(() => {});
  }
  const log = await ext({ type: 'log:get' });
  console.log(`\nAI decisions logged: ${log.filter((e) => e.kind === 'ai').length} (elements still marked: ${total})`);
  for (const e of log.filter((x) => x.kind === 'ai').slice(0, 40)) console.log('  ', (e.url || '').replace(/^https?:\/\//, '').slice(0, 30).padEnd(30), e.detail);
} finally {
  await close();
  srv.close();
}
