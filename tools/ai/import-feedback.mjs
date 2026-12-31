// Pulls the AI corrections out of saved log files (getreckedads-log-*.json)
// into .build/ai/feedback.jsonl, which train.mjs adds to the training data.
//   node tools/ai/import-feedback.mjs <log.json> [more logs...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outFile = path.join(root, '.build/ai/feedback.jsonl');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
// Two corrections can share a millisecond (an undo of several boxes), so the
// key includes the label and the signals themselves.
const keyOf = (r) => `${r.t}|${r.site}|${r.y ?? r.label}|${r.f.join(',')}`;
const have = new Set(fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => keyOf(JSON.parse(l))) : []);
let added = 0, dup = 0;
for (const file of process.argv.slice(2)) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.format !== 'getreckedads-log-1') { console.warn(`skip ${file}: not a GetWreckedAds log`); continue; }
  for (const r of data.aiFeedback || []) {
    const key = keyOf(r);
    if (have.has(key)) { dup++; continue; }
    have.add(key);
    fs.appendFileSync(outFile, JSON.stringify({ t: r.t, site: r.site, y: r.label, src: r.source, fb: 1, f: r.f }) + '\n');
    added++;
  }
}
console.log(`added ${added} corrections (${dup} already imported) -> ${outFile}`);
