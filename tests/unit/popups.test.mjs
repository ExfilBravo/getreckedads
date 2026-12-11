// node --test tests/unit/ : pulling pop-up rules out of filter lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const out = path.resolve('.build/popups.test.bundle.mjs');
await esbuild.build({ entryPoints: ['src/shared/popups.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { popupFilterText, isPureHostnameRule } = await import(pathToFileURL(out).href);

test('keeps $popup rules, rewritten for the pop-up engine', () => {
  const list = [
    '! comment',
    '||adcash.example^$popup',
    '||ads.example^$popup,third-party',
    '&popunder=$popup',
    '/earn.php?z=$popup,subdocument',
    '||pop.example^$popup,domain=site.example|~good.example',
    '@@||checkout.example^$popup',
    '||plain-block.example^',
    '||script-only.example^$script',
    '||nopop.example^$~popup',
    'example.com##.ad',
    'site.example##+js(nowoif)',
    '||r.example^$popup,redirect=noop.js',
    '/^https?:\\/\\/x\\.example\\/ad$/',
  ].join('\n');
  assert.deepEqual(popupFilterText(list).split('\n'), [
    '||adcash.example^$subdocument',
    '||ads.example^$subdocument,third-party',
    '&popunder=$subdocument',
    '/earn.php?z=$subdocument',
    '||pop.example^$subdocument,domain=site.example|~good.example',
    '@@||checkout.example^$subdocument',
  ]);
});

test('works on the real EasyList and uBlock lists', async () => {
  const fs = await import('node:fs');
  const easy = popupFilterText(fs.readFileSync('assets/lists/easylist.txt', 'utf8')).split('\n').filter(Boolean);
  const ubo = popupFilterText(fs.readFileSync('assets/lists/ubo-filters.txt', 'utf8')).split('\n').filter(Boolean);
  assert.ok(easy.length > 2000, `EasyList pop-up rules: ${easy.length}`);
  assert.ok(ubo.length > 50, `uBlock pop-up rules: ${ubo.length}`);
  assert.ok(easy.every((l) => l.includes('$subdocument') && !/[$,]popup\b/.test(l)));
});

test('pure hostname rules', () => {
  assert.equal(isPureHostnameRule('||ads.example.com^'), true);
  assert.equal(isPureHostnameRule('||ads.example.com/path^'), false);
  assert.equal(isPureHostnameRule('||ads.example.com^$third-party'), true);
  assert.equal(isPureHostnameRule('||ads.example.com^$script'), false);
  assert.equal(isPureHostnameRule('||ads.example.com^$third-party,domain=x.com'), false);
  assert.equal(isPureHostnameRule('/banner/'), false);
});
