// Shared e2e helpers: launch hidden Firefox with the TEST build installed
// (dist-test, which adds a bridge content script for /__control pages), and
// talk to the background page through that bridge.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { launch } from './firefox.mjs';

export const EXT_ID = 'getrreckedads@effectiverange';
export const UUID = '6d5a1c1e-2f40-4b6c-9a51-6e2b9b0c7a11';

/** Tiny local server: /__control for the bridge, plus caller-supplied routes. */
export function serve(port, routes = {}) {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith('/__control')) {
      res.setHeader('content-type', 'text/html');
      return res.end('<!doctype html><title>control</title><body>control</body>');
    }
    const h = routes[url.pathname];
    if (h) return h(req, res, url);
    res.statusCode = 404;
    res.end('nope');
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
}

export async function start({ headless = true, extraExtensions = [], withOurs = true, port = 8770, prefs = {} } = {}) {
  const exts = [...(withOurs ? [path.resolve('dist-test')] : []), ...extraExtensions];
  const ff = await launch({
    extensions: exts,
    headless,
    prefs: {
      'extensions.webextensions.uuids': JSON.stringify({ [EXT_ID]: UUID }),
      // Fixture pages live on grads.test (resolves to 127.0.0.1): filter lists
      // deliberately switch generic hiding off for bare local addresses.
      'network.dns.localDomains': 'grads.test,www.grads.test',
      ...prefs,
    },
  });
  const ctl = await ff.browser.newPage();
  await ctl.goto(`http://127.0.0.1:${port}/__control`);
  const ext = async (msg) => {
    const r = await ctl.evaluate((m) => new Promise((resolve) => {
      const id = Math.random().toString(36).slice(2);
      const on = (ev) => { if (ev.data && ev.data.__grTestReply === id) { removeEventListener('message', on); resolve(ev.data); } };
      addEventListener('message', on);
      postMessage({ __grTest: id, msg: m }, '*');
      setTimeout(() => resolve({ error: 'timeout' }), 15000);
    }), msg);
    if (r.error) throw new Error(`ext(${msg.type}): ${r.error}`);
    return r.result;
  };
  return { ...ff, ctl, ext };
}

export async function waitForEngine(ext, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const ok = await ext({ type: 'engine:ready' }).catch(() => false);
    if (ok) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('engine never became ready');
}

/** Find the puppeteer Page for a tab the extension opened (e.g. its dashboard). */
export async function pageFor(browser, urlPart, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    for (const p of await browser.pages()) if (p.url().includes(urlPart)) return p;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

export function shotDir() {
  const d = path.resolve('tests/e2e/out');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
