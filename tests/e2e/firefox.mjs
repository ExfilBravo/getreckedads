// Launches the user's installed Firefox headless, in a throwaway profile,
// with an unpacked extension installed temporarily over WebDriver BiDi.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FIREFOX = process.env.FIREFOX_BIN || 'C:/Program Files/Mozilla Firefox/firefox.exe';

export async function launch({ extensions = [], headless = true, prefs = {}, env = {}, bin = FIREFOX } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bouncer-ff-'));
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath: bin,
    headless,
    userDataDir: profile,
    // Firefox 160+ wants this for BiDi viewport changes (setViewport).
    env: { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1', ...process.env, ...env },
    dumpio: !!process.env.FF_LOG,
    defaultViewport: { width: 1280, height: 900 },
    extraPrefsFirefox: {
      'xpinstall.signatures.required': false,
      'extensions.experiments.enabled': true,
      'browser.shell.checkDefaultBrowser': false,
      'datareporting.policy.dataSubmissionEnabled': false,
      'toolkit.telemetry.enabled': false,
      ...(process.env.FF_LOG ? { 'devtools.console.stdout.content': true, 'devtools.console.stdout.chrome': true, 'browser.dom.window.dump.enabled': true } : {}),
      ...prefs,
    },
  });
  const ids = [];
  for (const ext of extensions) ids.push(await browser.installExtension(path.resolve(ext)));
  const close = async () => {
    await browser.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  };
  return { browser, ids, profile, close };
}
