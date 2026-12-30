// Whole-page blocking: a site named by a rule shows our "blocked" page (not a
// blank tab), and a loose or misread rule never takes an ordinary page down.
import { start, serve, waitForEngine, sleep } from './harness.mjs';

const PORT = 8798;
const ok = (req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>real page</title><h1>real page</h1>'); };
const srv = await serve(PORT, { '/': ok, '/index': ok, '/loose-page/article': ok, '/bad': ok });
const { browser, close, ext } = await start({ port: PORT });
let failures = 0;
const check = (name, pass, extra = '') => { console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!pass) failures++; };
const visit = async (url) => {
  const page = await browser.newPage();
  await page.goto(url, { timeout: 8000 }).catch(() => {});
  await sleep(1200);
  // Ask the page: page.url() keeps the address the tab was first sent to.
  const at = await page.evaluate(() => location.href).catch(() => page.url());
  const text = await page.evaluate(() => document.body?.innerText || '').catch((e) => `(unreadable: ${String(e.message).slice(0, 60)})`);
  return { page, at, text };
};
try {
  await waitForEngine(ext);
  const d = await ext({ type: 'dash:get' });
  d.settings.myFilters = [
    '||www.grads.test^$document',
    '/loose-page/',
    String.raw`/^https:\/\/[0-9a-z]{6,12}\.(?:com|de|in)(?:\/[a-z]{2,10}){1,3}$/$script,3p,match-case,to=com|de|in,ipaddress=/^64\.120\.116\.15[34]$/`,
  ].join('\n');
  await ext({ type: 'dash:save', settings: d.settings });
  await sleep(400);

  const loose = await visit(`http://grads.test:${PORT}/loose-page/article`);
  check('a loose rule leaves the page alone', /real page/.test(loose.text), loose.at.slice(0, 60));
  const misread = await visit(`http://grads.test:${PORT}/index`);
  check('a misread rule leaves the page alone', /real page/.test(misread.text), misread.at.slice(0, 60));
  const bad = await visit(`http://www.grads.test:${PORT}/bad`);
  check('a blocked site shows our blocked page', /^moz-extension:.*blocked\.html/.test(bad.at), `${bad.at.slice(0, 80)} "${bad.text.slice(0, 60).replace(/\n/g, ' ')}"`);
  await bad.page.evaluate(() => document.getElementById('once').click()).catch(() => {});
  await sleep(1500);
  const after = await bad.page.evaluate(() => document.body?.innerText || '').catch(() => '');
  check('"open once" still opens it', /real page/.test(after), bad.page.url().slice(0, 60));
  const log = (await ext({ type: 'log:get' })).filter((e) => e.kind === 'strict');
  check('exactly the blocked site is in the log', log.length === 1 && log[0].url.includes('/bad'), `${log.length} entries`);
} catch (e) { console.log('FAIL', e.message); failures++; } finally { await close(); srv.close(); }
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
