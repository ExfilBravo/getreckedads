// node --test tests/unit/ : finding promo reads in captions.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const out = path.resolve('.build/promo.test.bundle.mjs');
await esbuild.build({ entryPoints: ['src/shared/promo.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { findPromos, parseCaptions } = await import(pathToFileURL(out).href);

// Lines every 4 seconds, starting at `t0`.
const script = (t0, lines) => lines.map((text, i) => ({ start: t0 + i * 4, end: t0 + i * 4 + 4, text }));
const filler = (t0, n, what = 'and the bass line here is playing the root and the fifth') => script(t0, Array.from({ length: n }, (_, i) => `${what} ${i}`));

test('finds a classic sponsor read with its opener and closer', () => {
  const cues = [
    ...filler(0, 15),
    ...script(60, [
      'but first, a quick word from',
      "today's sponsor, Skillshare.",
      'Skillshare is an online learning community',
      'with thousands of classes. The first 1000 people',
      'to use the link in the description',
      'will get a free trial of Premium membership.',
      'Go to skillshare.com/bass to sign up today.',
      'Anyway, back to the video.',
    ]),
    ...filler(92, 20),
  ];
  const w = findPromos(cues);
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.equal(w[0].category, 'sponsor');
  assert.equal(w[0].start, 60);
  assert.equal(w[0].end, 88);
});

test('finds a Patreon / merch plug as self-promotion', () => {
  const cues = [
    ...filler(0, 30),
    ...script(120, [
      "if you want to support the channel, we've got a Patreon",
      'where patrons get the lessons early,',
      'and our new merch store is live, link below.',
    ]),
    ...filler(132, 10),
  ];
  const w = findPromos(cues);
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.equal(w[0].category, 'selfpromo');
  assert.ok(w[0].start <= 120 && w[0].end >= 132, JSON.stringify(w[0]));
});

test('a passing mention is not a promo', () => {
  const cues = [...filler(0, 10), ...script(40, ['I put the tab link in the description.']), ...filler(44, 10),
    ...script(84, ['this pedal is about 20 percent off right now']), ...filler(88, 30)];
  assert.deepEqual(findPromos(cues), []);
});

test('reads json3, srv3 and the old XML format', () => {
  const j = JSON.stringify({ events: [{ tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'hello ' }, { utf8: 'there' }] }, { tStartMs: 3000 }] });
  assert.deepEqual(parseCaptions(j), [{ start: 1, end: 3, text: 'hello there' }]);
  const srv3 = '<?xml version="1.0"?><timedtext format="3"><body><p t="1500" d="1000">use code <s>BASS</s></p><p t="2500" d="900">it&#39;s &amp; done</p></body></timedtext>';
  assert.deepEqual(parseCaptions(srv3), [{ start: 1.5, end: 2.5, text: 'use code BASS' }, { start: 2.5, end: 3.4, text: "it's & done" }]);
  const old = '<transcript><text start="4.2" dur="1.5">sponsored by</text></transcript>';
  assert.deepEqual(parseCaptions(old), [{ start: 4.2, end: 5.7, text: 'sponsored by' }]);
});

test('weak hints alone are not enough to skip (no clear sponsor or promo statement)', () => {
  const cues = [...filler(0, 20), ...script(80, [
    'all the tabs are on my website,',
    'go to bassnotes.com for the sheet music,',
    'the link is in the description,',
    'and the t-shirt I am wearing is merch from a friend',
  ]), ...filler(96, 20)];
  assert.deepEqual(findPromos(cues), []);
});
