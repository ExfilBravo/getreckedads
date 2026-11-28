// One-time move of early private installs (0.2.6–0.3.1, which check the
// self-hosted updates.json) onto Mozilla's own updates: once Mozilla approves a
// listed version, put that exact signed file in the feed. Firefox installs it,
// and since listed builds carry no update_url, every later update comes from
// addons.mozilla.org.
//   node tools/feed-from-amo.mjs [version]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { amo } from './amo-api.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const want = process.argv[2] || JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const r = await amo('GET', 'addons/addon/getrreckedads@effectiverange/versions/?filter=all_with_unlisted&page_size=10');
const v = (r.data.results || []).find((x) => x.version === want);
if (!v) { console.error(`Version ${want} isn't on addons.mozilla.org.`); process.exit(1); }
if (v.channel !== 'listed' || v.file?.status !== 'public') {
  console.error(`Version ${want} is ${v.channel}, file status "${v.file?.status}". Wait until Mozilla approves it.`);
  process.exit(2);
}
const res = await fetch(v.file.url, { redirect: 'follow' });
if (!res.ok) { console.error(`Download failed: HTTP ${res.status}`); process.exit(1); }
const out = path.join(root, 'releases', `getreckedads-${want}-signed.xpi`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
console.log(`Downloaded the approved listed file: ${out}`);
const p = spawnSync('node', [path.join(root, 'tools/publish-update.mjs'), want], { stdio: 'inherit' });
process.exit(p.status ?? 1);
