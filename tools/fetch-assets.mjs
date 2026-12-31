// Downloads the default filter lists and the scriptlet/redirect resources into
// assets/, which the build compiles into the bundled known-good engine snapshot.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lists = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/lists.json'), 'utf8'));
const outDir = path.join(root, 'assets/lists');
fs.mkdirSync(outDir, { recursive: true });

async function get(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'GetWreckedAds-build' } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

const jobs = lists.map(async (l) => {
  let text;
  try { text = await get(l.url); } catch (e) {
    if (!l.mirror) throw e;
    text = await get(l.mirror);
  }
  fs.writeFileSync(path.join(outDir, `${l.id}.txt`), text);
  return `${l.id.padEnd(24)} ${(text.length / 1024).toFixed(0).padStart(6)} KB`;
});
jobs.push(get('https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/resources.json')
  .then((t) => { JSON.parse(t); fs.writeFileSync(path.join(root, 'assets/resources.json'), t); return 'resources.json ok'; }));
for (const r of await Promise.allSettled(jobs)) console.log(r.status === 'fulfilled' ? r.value : `FAILED ${r.reason}`);
fs.writeFileSync(path.join(root, 'assets/fetched-at.txt'), new Date().toISOString());
