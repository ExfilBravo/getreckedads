// node --test tests/unit/ : "copy to another device" codes and merging.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const out = path.resolve('.build/transfer.test.bundle.mjs');
await esbuild.build({ entryPoints: ['src/shared/transfer.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const T = await import(pathToFileURL(out).href);
const S = await (async () => {
  const o = path.resolve('.build/settings.test.bundle.mjs');
  await esbuild.build({ entryPoints: ['src/shared/settings.ts'], bundle: true, format: 'esm', platform: 'node', outfile: o, logLevel: 'error' });
  return import(pathToFileURL(o).href);
})();

const mark = (start, end, extra = {}) => ({ start, end, category: 'selfpromo', action: 'skip', uuid: `local-${start}`, at: 1, ...extra });

test('a code round-trips and only carries what differs from the defaults', async () => {
  const s = S.defaultSettings();
  s.youtube.autoSkip = false;
  s.sites['example.com'] = { mode: 'off' };
  s.myFilters = 'example.org##.ad\n';
  const diff = T.diffFrom(s, S.defaultSettings());
  assert.deepEqual(Object.keys(diff).sort(), ['myFilters', 'sites', 'youtube']);
  assert.deepEqual(diff.youtube, { autoSkip: false });
  const code = await T.encodeTransfer({ v: 1, at: 5, from: 'your phone', settings: diff, marks: { ENuXsYY8354: [mark(866, 899)] } });
  assert.match(code, /^gr1\.[A-Za-z0-9_-]+$/);
  assert.ok(T.transferLink(code).length < 600, `link is short enough for a QR code (${T.transferLink(code).length})`);
  const back = await T.decodeTransfer(T.findCode(`see ${T.transferLink(code)} !`));
  assert.equal(back.from, 'your phone');
  const full = T.incomingSettings(back.settings);
  assert.equal(full.youtube.autoSkip, false);
  assert.equal(full.youtube.sponsorBlock, true);
  assert.equal(full.sites['example.com'].mode, 'off');
  assert.equal(back.marks.ENuXsYY8354[0].start, 866);
});

test('garbage and tampered codes are refused', async () => {
  assert.equal(await T.decodeTransfer('gr1.!!!'), null);
  assert.equal(await T.decodeTransfer('gr1.AAAA'), null);
  assert.equal(await T.decodeTransfer('nope'), null);
  assert.equal(T.findCode('no code here'), null);
});

test('merging keeps what you have and adds theirs', () => {
  const mine = S.defaultSettings();
  mine.sites['a.com'] = { mode: 'off' };
  mine.myFilters = 'a.com##.x\n';
  mine.customLists = [{ id: 'c1', url: 'https://lists.example/a.txt', title: 'a', enabled: true }];
  mine.ai.offSites = ['a.com'];
  const theirs = S.defaultSettings();
  theirs.cosmetic = false;
  theirs.sites['b.com'] = { mode: 'relaxed' };
  theirs.myFilters = 'b.com##.y\na.com##.x';
  theirs.customLists = [{ id: 'c2', url: 'https://lists.example/b.txt', title: 'b', enabled: true }];
  theirs.ai.offSites = ['b.com'];
  const m = T.mergeSettings(mine, theirs);
  assert.equal(m.cosmetic, false);
  assert.deepEqual(Object.keys(m.sites).sort(), ['a.com', 'b.com']);
  assert.deepEqual(m.myFilters.split('\n').filter(Boolean), ['a.com##.x', 'b.com##.y']);
  assert.deepEqual(m.customLists.map((c) => c.url).sort(), ['https://lists.example/a.txt', 'https://lists.example/b.txt']);
  assert.deepEqual(m.ai.offSites.sort(), ['a.com', 'b.com']);
});

test('marks merge without duplicates and keep "shared"', () => {
  const mine = { ENuXsYY8354: [mark(866, 899)] };
  const theirs = { ENuXsYY8354: [mark(866.2, 899.1, { uuid: 'other', shared: true }), mark(10, 20)], 'bad id!': [mark(1, 2)], dQw4w9WgXcQ: [mark(5, 3)] };
  const { merged, added } = T.mergeMarks(mine, theirs);
  assert.equal(added, 1);
  assert.equal(merged.ENuXsYY8354.length, 2);
  assert.equal(merged.ENuXsYY8354.find((g) => g.start === 866).shared, true);
  assert.equal(merged['bad id!'], undefined);
  assert.equal(merged.dQw4w9WgXcQ, undefined);
});
