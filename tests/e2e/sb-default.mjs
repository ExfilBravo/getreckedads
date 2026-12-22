// SponsorBlock is on from install: Firefox's install prompt lists the
// browsing-activity data it needs, so lookups start straight away. The
// SponsorBlock switch turns community lookups off (your own marks keep
// working) and back on.
import { start, serve, waitForEngine } from './harness.mjs';

const VID = '-lGj0zkLkz8'; // has a community sponsor segment ~18.5s-128.3s
const srv = await serve(8793, {});
const { close, ext } = await start({ port: 8793 });
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
const setSb = async (on) => {
  const d = await ext({ type: 'dash:get' });
  d.settings.youtube.sponsorBlock = on;
  await ext({ type: 'dash:save', settings: d.settings });
};
try {
  await waitForEngine(ext);
  const perms = await ext({ type: 'test:perms' });
  check('Firefox granted browsing activity with the install', (perms.data_collection || []).includes('browsingActivity'), JSON.stringify(perms.data_collection));
  const d = await ext({ type: 'dash:get' });
  check('the SponsorBlock switch starts on', d.settings.youtube.sponsorBlock === true);
  const segs = await ext({ type: 'yt:segments', videoId: VID });
  check('community segments come back straight away', segs.some((s) => s.category === 'sponsor' && s.start > 15 && s.end > 100), JSON.stringify(segs.map((s) => [s.category, s.start, s.end])));

  await setSb(false);
  const off = await ext({ type: 'yt:segments', videoId: VID });
  check('switched off: no segments', Array.isArray(off) && off.length === 0, JSON.stringify(off));
  const cfg = await ext({ type: 'yt:config' }).catch(() => null);
  check('switched off: YouTube tabs are told', cfg === null || cfg.sponsorBlock === false);

  await setSb(true);
  const back = await ext({ type: 'yt:segments', videoId: VID });
  check('switched back on: segments return', back.some((s) => s.category === 'sponsor'), JSON.stringify(back.map((s) => [s.category, s.start, s.end])));
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
