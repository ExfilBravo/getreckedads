// Publishes a signed version to the public update feed, so every installed copy
// (desktop Firefox, Firefox for Android, Developer Edition) updates by itself.
//
//   node tools/publish-update.mjs [version]     (default: package.json version)
//
// 1. Attaches releases/getreckedads-<ver>-signed.xpi to a GitHub release in
//    UPDATE_REPO (keeps the Pages repo small).
// 2. Adds the version, its download link and its SHA-256 to updates.json in the
//    local clone (updates-site/) and pushes it; GitHub Pages serves it at
//    UPDATE_BASE/updates.json, which the manifest's update_url points at.
// Needs `gh` signed in. Commits use the repo-local NightWriter identity.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GECKO_ID, UPDATE_REPO } from './brand.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = process.argv[2] || pkg.version;
const site = path.join(root, 'updates-site');
const signed = path.join(root, 'releases', `getreckedads-${version}-signed.xpi`);

const sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}\n${r.stderr || r.stdout}`);
  return r.stdout.trim();
};

if (!fs.existsSync(signed)) { console.error(`No signed file for ${version}: ${signed}`); process.exit(1); }
if (!fs.existsSync(path.join(site, '.git'))) {
  console.log('Cloning the update feed…');
  sh('gh', ['repo', 'clone', UPDATE_REPO, site]);
  sh('git', ['config', 'user.name', 'NightWriter'], { cwd: site });
  sh('git', ['config', 'user.email', '347199447+ExfilBravo@users.noreply.github.com'], { cwd: site });
}
sh('git', ['pull', '--ff-only', '-q'], { cwd: site });

const bytes = fs.readFileSync(signed);
const hash = crypto.createHash('sha256').update(bytes).digest('hex');
const asset = `getreckedads-${version}.xpi`;
const tag = `v${version}`;
const link = `https://github.com/${UPDATE_REPO}/releases/download/${tag}/${asset}`;

// The release first, so the link works before Firefox can read about it.
const tmp = path.join(root, '.build', asset);
fs.mkdirSync(path.dirname(tmp), { recursive: true });
fs.copyFileSync(signed, tmp);
const exists = spawnSync('gh', ['release', 'view', tag, '--repo', UPDATE_REPO], { encoding: 'utf8' }).status === 0;
const notesFile = path.join(root, '.build', `notes-${version}.md`);
const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : 'Signed by Mozilla. Installed copies pick this up on their own.';
if (exists) sh('gh', ['release', 'upload', tag, tmp, '--clobber', '--repo', UPDATE_REPO]);
else sh('gh', ['release', 'create', tag, tmp, '--repo', UPDATE_REPO, '--title', `GetWreckedAds ${version}`, '--notes', notes]);
fs.rmSync(tmp);

// Then the manifest: newest first, one entry per version.
const feedPath = path.join(site, 'updates.json');
const feed = JSON.parse(fs.readFileSync(feedPath, 'utf8'));
const entry = (feed.addons[GECKO_ID] ||= { updates: [] });
entry.updates = entry.updates.filter((u) => u.version !== version);
entry.updates.unshift({ version, update_link: link, update_hash: `sha256:${hash}` });
const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 4; i++) { const d = (y[i] || 0) - (x[i] || 0); if (d) return d; } return 0; };
entry.updates.sort((a, b) => cmp(a.version, b.version));
fs.writeFileSync(feedPath, JSON.stringify(feed, null, 2) + '\n');
sh('git', ['add', 'updates.json'], { cwd: site });
sh('git', ['commit', '-q', '-m', `GetWreckedAds ${version}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`], { cwd: site });
sh('git', ['push', '-q'], { cwd: site });
console.log(`Published ${version}: ${link}\nsha256 ${hash}\nFirefox reads it from the feed within a day (Pages takes ~1 min to refresh).`);
