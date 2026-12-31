// Submits dist/ to addons.mozilla.org. GetWreckedAds is LISTED (public) from
// 0.4.0: Mozilla reviews each version, signs it, and delivers it to everyone
// who installed it. The listing text lives in tools/amo-listing.json and the
// notes for reviewers in tools/amo-reviewer-notes.md.
//
// One-time setup: create amo-credentials.json next to package.json:
//   { "issuer": "user:12345678:123", "secret": "…64 hex chars…" }
// (from https://addons.mozilla.org/developers/addon/api/key/). The file is
// git-ignored; the key is passed to web-ext through environment variables, never
// on the command line.
//
// Usage: npm run sign                 (build + submit a listed version for review)
//        npm run sign -- --unlisted   (private signed build, downloaded to releases/)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeSourceZip } from './source-zip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const credFile = path.join(root, 'amo-credentials.json');
const releases = path.join(root, 'releases');
const listed = !process.argv.includes('--unlisted');

let issuer = process.env.WEB_EXT_API_KEY;
let secret = process.env.WEB_EXT_API_SECRET;
if ((!issuer || !secret) && fs.existsSync(credFile)) {
  const c = JSON.parse(fs.readFileSync(credFile, 'utf8'));
  issuer = c.issuer;
  secret = c.secret;
}
if (!issuer || !secret) {
  console.error(`No AMO API key found. Create ${credFile} with {"issuer": "...", "secret": "..."}.\nGet the key at https://addons.mozilla.org/developers/addon/api/key/`);
  process.exit(1);
}

const marker = path.join(root, '.build', `submitted-${pkg.version}`);
const already = fs.existsSync(marker) || (fs.existsSync(releases) && fs.readdirSync(releases).some((f) => f.includes(`-${pkg.version}-`) && f.endsWith('.xpi')));
if (already) {
  console.error(`Version ${pkg.version} was already submitted. Bump it first:  npm version patch --no-git-tag-version`);
  process.exit(1);
}

const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

console.log(`Building ${pkg.version}…`);
run('node', ['build.mjs']);

// Mozilla rebuilds bundled code from source (see BUILDING.md).
const srcZip = makeSourceZip(path.join(root, '.build', `source-${pkg.version}.zip`));

const args = ['web-ext', 'sign', '--source-dir', 'dist', '--channel', listed ? 'listed' : 'unlisted', '--artifacts-dir', 'releases', '--upload-source-code', srcZip];
if (listed) {
  // Version metadata: licence and the notes reviewers read (how to build, what the data files are).
  const meta = {
    version: {
      license: 'GPL-3.0-only',
      approval_notes: fs.readFileSync(path.join(root, 'tools/amo-reviewer-notes.md'), 'utf8'),
      release_notes: fs.existsSync(path.join(root, '.build', `notes-${pkg.version}.md`))
        ? { 'en-US': fs.readFileSync(path.join(root, '.build', `notes-${pkg.version}.md`), 'utf8') } : undefined,
    },
  };
  const metaFile = path.join(root, '.build', `amo-metadata-${pkg.version}.json`);
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  args.push('--amo-metadata', metaFile, '--approval-timeout', '0');
}
fs.mkdirSync(releases, { recursive: true });
console.log(`Submitting to Mozilla (${listed ? 'listed: public after review' : 'unlisted'})…`);
run('npx', args, { WEB_EXT_API_KEY: issuer, WEB_EXT_API_SECRET: secret });
fs.writeFileSync(marker, new Date().toISOString());

// web-ext names a downloaded file after AMO's internal id; give it a readable name.
const fresh = fs.readdirSync(releases).filter((f) => f.endsWith(`-${pkg.version}.xpi`) && !f.startsWith('getreckedads-'))
  .map((f) => path.join(releases, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
if (fresh) {
  const signed = path.join(releases, `getreckedads-${pkg.version}-signed.xpi`);
  fs.renameSync(fresh, signed);
  fs.copyFileSync(signed, path.join(releases, 'getrreckedads.xpi'));
  console.log(`\nSigned: ${signed}`);
} else if (listed) {
  console.log(`\nSubmitted ${pkg.version} for review. Mozilla signs and publishes it once approved.\nCheck with: node tools/amo-api.mjs GET "addons/addon/getrreckedads@effectiverange/versions/?filter=all_with_unlisted&page_size=3"`);
}
