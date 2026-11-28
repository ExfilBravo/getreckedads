// The source package Mozilla's reviewers rebuild the add-on from (see BUILDING.md).
//   node tools/source-zip.mjs [out.zip]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['src', 'tools', 'tests/unit', 'assets', 'build.mjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'README.md', 'BUILDING.md', 'LICENSE'];
// Never shipped: the AMO key, local crawl data, editor droppings.
const SKIP = /(^|[\\/])(amo-credentials\.json|\.build|node_modules|.*\.tmp\.mjs)$/;

export function makeSourceZip(out) {
  const zip = new AdmZip();
  const add = (rel) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs) || SKIP.test(rel)) return;
    if (fs.statSync(abs).isDirectory()) { for (const f of fs.readdirSync(abs)) add(path.join(rel, f)); return; }
    zip.addLocalFile(abs, path.dirname(rel) === '.' ? '' : path.dirname(rel).replace(/\\/g, '/'));
  };
  FILES.forEach(add);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  zip.writeZip(out);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const out = makeSourceZip(path.resolve(process.argv[2] || path.join(root, '.build', `source-${pkg.version}.zip`)));
  console.log(`${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
}
