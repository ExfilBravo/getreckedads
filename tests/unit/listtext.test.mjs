// node --test tests/unit/ : rules the engine would misread must never block a whole site.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const load = async (name, contents) => {
  const out = path.resolve(`.build/${name}.test.bundle.mjs`);
  await esbuild.build({ stdin: { contents, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
  return import(pathToFileURL(out).href);
};
const { tidyListText, optionsMisread, mayBlockPage, compile, firefoxEnv, NetworkFilter, Request } = await load('listtext', `
  export { tidyListText, optionsMisread } from './src/shared/listtext';
  export { mayBlockPage } from './src/shared/pagerule';
  export { compile, firefoxEnv } from './src/background/compile';
  export { NetworkFilter, Request } from '@ghostery/adblocker';`);

const R = String.raw;
// The rule that blocked sites on 2026-12-26..29: "|" and "de" end up in the address pattern.
const CULPRIT = R`/^https:\/\/[0-9a-z]{6,12}\.(?:com|de|in)(?:\/[a-z]{2,10}){1,3}(?:\?id=\d+)?$/$script,xhr,3p,match-case,from=~edu|~gov,to=com|de|in,ipaddress=/^64\.120\.116\.15[34]$/`;
const page = (url) => Request.fromRawDetails({ url, type: 'main_frame' });
const build = (text) => compile([{ id: 'x', text, trusted: true }], '{"redirects":[],"scriptlets":[]}').engine;

test('spots rules whose options would be read as part of the address', () => {
  assert.equal(optionsMisread(CULPRIT), true);
  assert.equal(optionsMisread(R`/\.js$/$script,3p,header=etag:/^W\/"[0-9a-f]{64}"$/`), true);
  assert.equal(optionsMisread(R`/^https:\/\/ads[0-9]+\.example\/$/`), false); // plain regex rule
  assert.equal(optionsMisread(R`/banner[0-9]+\.js$/$script,third-party`), false);
  assert.equal(optionsMisread('||ads.example^$script'), false);
});

test('the culprit no longer blocks any page, inside or outside a condition', () => {
  assert.equal(NetworkFilter.parse(CULPRIT).match(page('https://developer.mozilla.org/')), true, 'the engine still misreads it on its own');
  for (const text of [CULPRIT, `!#if cap_ipaddress\n${CULPRIT}\n!#endif`]) {
    const e = build(`||ads.example^\n${text}`);
    for (const u of ['https://developer.mozilla.org/', 'https://www.ign.com/videos', 'https://en.wikipedia.org/wiki/Index']) assert.equal(e.match(page(u)).match, false, u);
    assert.equal(e.match(page('https://ads.example/')).match, true);
  }
});

test('sections that do not apply to Firefox are cut out, the rest is kept', () => {
  const text = ['a^', '!#if env_chromium', 'chrome^', '!#if env_firefox', 'both^', '!#endif', '!#else', 'not-chrome^', '!#endif', '!#if env_firefox && !env_mobile', 'ff^', '!#endif', '! note', 'z^'].join('\n');
  assert.deepEqual(tidyListText(text, firefoxEnv()).split('\n'), ['a^', 'not-chrome^', 'ff^', '! note', 'z^']);
});

test('cosmetic rules and scriptlets with "$/" are left alone', () => {
  const text = [R`site.example##+js(trusted-replace-xhr-response, /ads$/, , /x$/script,1p/)`, R`site.example##div:has-text(/^Ad$/)`].join('\n');
  assert.equal(tidyListText(text, firefoxEnv()), text);
});

test('only rules about a site or a page may block a whole page', () => {
  const may = (r) => mayBlockPage(NetworkFilter.parse(r));
  for (const r of ['||malware.example^', '||malware.example^$document', '/phish-kit/$document']) assert.equal(may(r), true, r);
  for (const r of ['/ads/', '-banner-', R`/ad[0-9]+/`, '@@||good.example^', '||site.example^$removeparam=from', "||site.example^$csp=script-src 'self'"]) assert.equal(may(r), false, r);
});
