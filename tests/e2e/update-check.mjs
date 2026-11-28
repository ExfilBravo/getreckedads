// Self-updating, for real: regular (signature-enforcing) Firefox, a throwaway
// profile with a signed older version installed the normal way (profile
// extensions folder), Firefox's own add-on update timer sped up. It must read
// the public updates.json on GitHub Pages, download the signed file from the
// GitHub release, check its hash and install it.
//   node tests/e2e/update-check.mjs [oldVersion] [expectedVersion]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { FIREFOX } from './firefox.mjs';

const OLD = process.argv[2] || '0.2.6';
const want = process.argv[3] || JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const ID = 'getrreckedads@effectiverange';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'grads-upd-'));
fs.mkdirSync(path.join(profile, 'extensions'));
fs.copyFileSync(path.resolve(`releases/getreckedads-${OLD}-signed.xpi`), path.join(profile, 'extensions', `${ID}.xpi`));

const version = () => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(profile, 'extensions.json'), 'utf8'));
    const a = j.addons.find((x) => x.id === ID);
    return a ? `${a.version}${a.active ? '' : ' (inactive)'}${a.signedState === 2 ? ' signed' : ` signedState=${a.signedState}`}` : 'missing';
  } catch { return 'unknown'; }
};

const browser = await puppeteer.launch({
  browser: 'firefox', executablePath: FIREFOX, headless: true, userDataDir: profile,
  env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  extraPrefsFirefox: {
    'xpinstall.signatures.required': true,
    'extensions.autoDisableScopes': 0, // the profile folder is a normal install location
    'extensions.enabledScopes': 15,
    'extensions.update.enabled': true,
    'extensions.update.autoUpdateDefault': true,
    // Fire the background add-on update check within seconds instead of a day.
    'extensions.update.interval': 20,
    'app.update.timerFirstInterval': 2000,
    'app.update.timerMinimumDelay': 1,
    'app.update.lastUpdateTime.addon-background-update-timer': 1,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.enabled': false,
  },
});
let ok = false;
let seen = '';
try {
  const t0 = Date.now();
  while (Date.now() - t0 < 150_000) {
    await new Promise((r) => setTimeout(r, 3000));
    seen = version();
    if (seen.startsWith(`${want} `) && !seen.includes('inactive')) { ok = true; break; }
  }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${OLD} updated itself to ${want} from the public feed (now: ${seen}, ${Math.round((Date.now() - t0) / 1000)} s)`);
} finally {
  await browser.close().catch(() => {});
  if (!ok) console.log('extensions.json kept at', profile);
  else fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
