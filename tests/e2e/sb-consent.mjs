// SponsorBlock lookups wait for the user's OK (Firefox's data-consent prompt):
// without it no community segments are fetched, while your own marks still
// work; with it, segments come back. Also checks Firefox's real permission
// check works (a fresh profile has not granted it).
import { start, serve, waitForEngine } from './harness.mjs';

const VID = '-lGj0zkLkz8'; // has a community sponsor segment ~18.5s-128.3s
const srv = await serve(8793, {});
const { close, ext } = await start({ port: 8793 });
let failures = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) failures++; };
try {
  await waitForEngine(ext);
  // Real Firefox permission state (test override off).
  await ext({ type: 'test:sbConsent', on: null });
  check('a fresh install has not granted SponsorBlock lookups', (await ext({ type: 'sb:consent' })) === false);
  const d = await ext({ type: 'dash:get' });
  check('dashboard knows it is waiting for the OK', d.sbConsent === false);
  const none = await ext({ type: 'yt:segments', videoId: VID });
  check('no community lookup without the OK', Array.isArray(none) && none.length === 0, JSON.stringify(none));
  const mark = await ext({ type: 'yt:mark', videoId: VID, start: 3, end: 9, category: 'selfpromo' });
  const mine = await ext({ type: 'yt:segments', videoId: VID });
  check('your own marks still work without the OK', mine.length === 1 && mine[0].uuid === mark.uuid, JSON.stringify(mine));
  const cfg = await ext({ type: 'yt:config' }).catch(() => null);
  check('YouTube tabs are told it is waiting', cfg === null || cfg.sbConsent === false);

  // With the OK (stands in for the user's click on Firefox's prompt).
  await ext({ type: 'test:sbConsent', on: true });
  const segs = await ext({ type: 'yt:segments', videoId: VID });
  check('with the OK, community segments come back', segs.some((s) => s.category === 'sponsor' && s.start > 15 && s.end > 100), JSON.stringify(segs.map((s) => [s.category, s.start, s.end])));
  await ext({ type: 'yt:unmark', videoId: VID, uuid: mark.uuid });
} finally {
  await close();
  srv.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
