// node --test tests/unit/ : finding promo reads in captions.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const out = path.resolve('.build/promo.test.bundle.mjs');
await esbuild.build({ entryPoints: ['src/shared/promo.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { findPromos, parseCaptions, chaptersFromDescription } = await import(pathToFileURL(out).href);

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
  assert.equal(w[0].end, 92); // "Anyway, back to the video." is part of the read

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

// Shaped like the plugs that slipped through on a Scott's Bass Lessons video
// (6Uu07QJDq0I): a giveaway-club pitch and "our flagship program is on sale".
const giveawayPitch = (t0) => script(t0, [
  "hey, quick one, we'll be going back to the main video in a few",
  'seconds, but quickly I want to let you know that we run a free',
  'giveaway club, and it is 100% free to join. every month',
  'we give away amps, strings and pedals. to join the giveaway club',
  'all you need to do is go to bassgiveaway.com',
  'or just click the link in the description. with that said, good',
  "luck this month, and let's get back to the main video.",
]);
const salePitch = (t0) => script(t0, [
  'hey, let me tell you about something. our flagship program',
  'called Groove Builder is on sale right now. it is 50% off.',
  'it is the best sale we do all year. if you are interested',
  'check it out. it is at groovebuilder.com.',
]);

test('finds a giveaway-club pitch and a sale on our own program', () => {
  const cues = [...filler(0, 30), ...giveawayPitch(120), ...filler(148, 40), ...salePitch(308), ...filler(324, 20)];
  const w = findPromos(cues);
  assert.equal(w.length, 2, JSON.stringify(w));
  assert.equal(w[0].category, 'selfpromo');
  assert.equal(w[0].start, 120);
  assert.equal(w[0].end, 148, 'ends with "back to the main video", not inside the next part');
  assert.equal(w[1].category, 'selfpromo');
  assert.equal(w[1].start, 308);
  assert.ok(w[1].end >= 324 && w[1].end <= 327, JSON.stringify(w[1]));
});

// Shaped like the end plug that slipped through on a cooking channel (YHjkPU4PM6k):
// a discount at the creators' own places, with no sponsor, code or website named.
test('finds a creator giving viewers a discount at their own shop, even at the very end', () => {
  const cues = [...filler(0, 40), ...script(160, [
    'thanks for cooking along with us all year, we want to give back to you. so,',
    "we're giving you 15% off at all three of our kitchens. all you have to do is",
    'go to our shop and click the link here.',
  ])];
  const w = findPromos(cues);
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.equal(w[0].category, 'selfpromo');
  assert.equal(w[0].start, 158);
  assert.equal(w[0].end, 172);
  assert.ok(w[0].why.includes('our own discount'), w[0].why.join(', '));
});

test('talk about giving and offering is not a discount pitch', () => {
  const cues = [...filler(0, 20), ...script(80, ["we're giving it 10% more heat this time, and I'm offering you a tip"]), ...filler(84, 10),
    ...script(124, ['they gave back to the community, it was 30% off at the market']), ...filler(128, 30)];
  assert.deepEqual(findPromos(cues), []);
});

test('everyday talk about sales and giving things away is not a promo', () => {
  const cues = [...filler(0, 20), ...script(80, ['yes, a fire sale. now what about the bridge']), ...filler(84, 10),
    ...script(124, ["I don't want to give away the ending, but this pedal was 20% off"]), ...filler(128, 30)];
  assert.deepEqual(findPromos(cues), []);
});

const description = [
  'Get 50% off the course: https://example.com/x',
  '',
  'Video Breakdown:',
  '00:00 - Introduction',
  '02:28 - Giveaway',
  '03:02 Q1 - Mount Rushmore?',
  '(14:01) Groove Builder',
  '14:24 | Q6 - Most overrated educator',
  '1:02:03 - Outro',
  '',
  'ignored 5:00 because the line does not start or end with a time',
].join('\n');

test('reads chapters from the description, like YouTube does', () => {
  const ch = chaptersFromDescription(description, 3800);
  assert.deepEqual(ch.map((c) => [c.start, c.end, c.title]), [
    [0, 148, 'Introduction'], [148, 182, 'Giveaway'], [182, 841, 'Q1 - Mount Rushmore?'],
    [841, 864, 'Groove Builder'], [864, 3723, 'Q6 - Most overrated educator'], [3723, 3800, 'Outro'],
  ]);
  assert.deepEqual(chaptersFromDescription('Intro - 0:00\nVerse - 0:40\nSolo - 2:10', 300).map((c) => c.title), ['Intro', 'Verse', 'Solo']);
  assert.deepEqual(chaptersFromDescription('00:10 starts late\n01:00 two\n02:00 three', 300), [], 'the first chapter must be at 0:00');
  assert.deepEqual(chaptersFromDescription('00:00 one\n01:00 two', 300), [], 'needs three chapters');
});

test('a short chapter named like a giveaway or ad is skipped even without captions', () => {
  const ch = chaptersFromDescription('0:00 Intro\n0:45 Sponsor: Acme\n1:30 Giveaway\n2:00 Ad-lib solo\n2:40 Ads\n3:10 The lesson\n9:00 Merch and more merch talk for ages', 900);
  const w = findPromos([], ch);
  assert.deepEqual(w.map((x) => [x.start, x.end, x.category]), [[45, 90, 'sponsor'], [90, 120, 'selfpromo'], [160, 190, 'sponsor']]);
});

test('a promo found in the captions takes the edges of the chapter it fills', () => {
  const cues = [...filler(0, 30), ...giveawayPitch(120), ...filler(148, 40), ...salePitch(308), ...filler(324, 20)];
  const ch = [
    { start: 0, end: 117, title: 'Intro' }, { start: 117, end: 147, title: 'Club' },
    { start: 147, end: 306, title: 'Q1' }, { start: 306, end: 325, title: 'Groove Builder' }, { start: 325, end: 404, title: 'Q2' },
  ];
  const w = findPromos(cues, ch);
  assert.deepEqual(w.map((x) => [x.start, x.end]), [[117, 147], [306, 325]]);
  assert.ok(w[1].why.includes('chapter "Groove Builder"'));
  // A long chapter is not taken whole.
  const long = findPromos(cues, [{ start: 0, end: 117, title: 'Intro' }, { start: 117, end: 404, title: 'Everything' }]);
  assert.equal(long[0].start, 120);
});
