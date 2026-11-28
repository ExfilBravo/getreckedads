// Zips dist/ into releases/getrreckedads-<version>.xpi (unsigned). Firefox
// Developer Edition runs it as-is; release Firefox needs `npm run sign`.
// Entry names use forward slashes (Windows tools that write backslashes
// produce archives other programs can't read).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dist = path.join(root, 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
if (manifest.version !== pkg.version) {
  console.error(`dist/ is version ${manifest.version} but package.json says ${pkg.version}: run npm run build first`);
  process.exit(1);
}
const zip = new AdmZip();
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs);
    else zip.addFile(path.relative(dist, abs).split(path.sep).join('/'), fs.readFileSync(abs));
  }
};
walk(dist);
const out = path.join(root, 'releases', `getrreckedads-${pkg.version}.xpi`);
fs.mkdirSync(path.dirname(out), { recursive: true });
zip.writeZip(out);
const bad = zip.getEntries().filter((e) => e.entryName.includes('\\'));
if (bad.length) { console.error('backslash in entry names:', bad.slice(0, 3).map((e) => e.entryName)); process.exit(1); }
// Stable name for Developer Edition's install policy: always the newest build.
const stable = path.join(root, 'releases', 'getrreckedads.xpi');
fs.copyFileSync(out, stable);
console.log(`${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB, ${zip.getEntries().length} files)
${stable} (copy)`);
