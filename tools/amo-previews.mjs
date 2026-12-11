// Uploads the listing screenshots (tests/e2e/out/amo-*.png, made by
// tests/e2e/amo-shots.mjs) with captions, skipping ones already there and
// waiting out API throttling.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { amo } from './amo-api.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = [
  ['amo-1-popup.png', 'See what got blocked on every site, switch a site off, fix a broken page or hide anything.'],
  ['amo-2-overview.png', 'A weekly summary of what got wrecked: the worst trackers and the sites with the most junk.'],
  ['amo-3-youtube.png', 'YouTube: ads removed, SponsorBlock built in, promos found in captions skipped, Shorts and end cards hidden if you like.'],
  ['amo-4-welcome.png', 'Works straight away. SponsorBlock lookups wait for one tap, because Firefox asks before an add-on sends anything.'],
  ['amo-5-devices.png', 'Copy your setup between phone and computer with a link or QR code. No account.'],
  ['amo-6-log.png', 'A plain-English log names the rule and list behind every block.'],
];
const ADDON = 'addons/addon/getrreckedads@effectiverange/';

async function call(method, p, opts) {
  for (;;) {
    const r = await amo(method, p, opts?.());
    if (r.status !== 429) return r;
    const s = Number(/(\d+) seconds/.exec(JSON.stringify(r.data))?.[1] || 60);
    console.log(`throttled, waiting ${s} s`);
    await sleep((s + 5) * 1000);
  }
}

const have = await call('GET', ADDON);
const existing = have.data.previews || [];
const done = existing.length;
console.log(`previews already there: ${done}`);
// Ones uploaded earlier without a caption get theirs now (they went up in order).
for (let i = 0; i < existing.length && i < SHOTS.length; i++) {
  if (existing[i].caption?.['en-US']) continue;
  const c = await call('PATCH', `${ADDON}previews/${existing[i].id}/`, () => ({ json: { caption: { 'en-US': SHOTS[i][1] } } }));
  console.log(`caption for existing preview ${i + 1}: ${c.status}`);
}
for (let i = done; i < SHOTS.length; i++) {
  const [file, caption] = SHOTS[i];
  // The image goes up as a form; the caption (a per-language object) is set after, as JSON.
  const r = await call('POST', `${ADDON}previews/`, () => {
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(path.join(root, 'tests/e2e/out', file))], { type: 'image/png' }), file);
    form.append('position', String(i));
    return { form };
  });
  if (r.status >= 300) { console.log(file, r.status, JSON.stringify(r.data).slice(0, 300)); continue; }
  const c = await call('PATCH', `${ADDON}previews/${r.data.id}/`, () => ({ json: { caption: { 'en-US': caption } } }));
  console.log(file, 'uploaded', c.status < 300 ? `caption ok` : `caption ${c.status} ${JSON.stringify(c.data).slice(0, 200)}`);
  await sleep(30000);
}
console.log('previews done');
