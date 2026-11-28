// "Copy to your other device", end to end through the real published page:
// device A makes a link; device B (a fresh profile) opens it on GitHub Pages,
// the extension opens its import screen, shows what would change, and only
// changes things when Import is pressed. Also: a tampered link does nothing.
import { start, serve, waitForEngine, sleep } from './harness.mjs';

let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };

// Device A: a few things changed from the defaults, plus a marked YouTube part.
let link = '';
{
  const srv = await serve(8790, {});
  const A = await start({ port: 8790 });
  try {
    await waitForEngine(A.ext);
    const d = await A.ext({ type: 'dash:get' });
    d.settings.youtube.hideShorts = true;
    d.settings.cosmetic = false;
    d.settings.sites['example.com'] = { mode: 'relaxed' };
    d.settings.myFilters = 'example.org##.promo\n';
    await A.ext({ type: 'dash:save', settings: d.settings });
    await A.ext({ type: 'yt:mark', videoId: 'ENuXsYY8354', start: 866, end: 899, category: 'selfpromo' });
    const r = await A.ext({ type: 'sync:make' });
    link = r.link;
    check('device A makes a short link', link.startsWith('https://exfilbravo.github.io/getreckedads-updates/sync.html#gr1.') && link.length < 1500, `${link.length} chars`);
  } finally { await A.close(); srv.close(); }
}

// Device B: fresh. Open the link like a scanned QR code would.
{
  const srv = await serve(8791, {});
  const B = await start({ port: 8791 });
  try {
    await waitForEngine(B.ext);
    const page = await B.browser.newPage();
    await page.goto(link, { waitUntil: 'load', timeout: 30000 });
    await sleep(1500);
    const status = await page.evaluate(() => document.getElementById('status')?.textContent || '');
    check('the page says the import screen opened', /opened its import screen/.test(status), status);
    const tabs = await B.ext({ type: 'test:tabs' });
    check('the import screen opened in a new tab', tabs.some((t) => /dashboard\.html#import$/.test(t.url || '')), JSON.stringify(tabs.map((t) => t.url)));
    const before = await B.ext({ type: 'dash:get' });
    check('nothing changed before pressing Import', before.settings.youtube.hideShorts === false && before.settings.cosmetic === true);
    const pv = await B.ext({ type: 'sync:pending' });
    const all = [...pv.changes, ...pv.notes].join(' | ');
    check('the preview lists what would change', /Hide Shorts: off → on/.test(all) && /Hide ad boxes and leftovers: on → off/.test(all) && /example\.com/.test(all) && /1 new line in My filters/.test(all) && /1 YouTube part/.test(all), all);
    const r = await B.ext({ type: 'sync:apply' });
    const after = await B.ext({ type: 'dash:get' });
    const marks = await B.ext({ type: 'yt:local' });
    check('Import brings everything over', r.ok && after.settings.youtube.hideShorts && !after.settings.cosmetic && after.settings.sites['example.com']?.mode === 'relaxed' && /example\.org##\.promo/.test(after.settings.myFilters) && marks.ENuXsYY8354?.length === 1, r.message);

    // A tampered link: the page says so, nothing opens.
    const bad = link.replace(/gr1\.(.{10})/, 'gr1.AAAAAAAAAA');
    await page.goto('about:blank');
    await page.goto(bad, { waitUntil: 'load', timeout: 30000 });
    await sleep(1200);
    const st2 = await page.evaluate(() => document.getElementById('status')?.textContent || '');
    check('a tampered link is refused', /couldn’t read this link/.test(st2), st2);
  } finally { await B.close(); srv.close(); }
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
