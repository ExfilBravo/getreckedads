// Build: bundles the extension into dist/, generates per-scriptlet page-world
// files from assets/resources.json, and compiles the bundled engine snapshot.
//   node build.mjs            full build
//   node build.mjs --no-snap  skip the engine snapshot (faster UI iteration)
//   node build.mjs --watch    rebuild code on change (snapshot built once)
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NAME, GECKO_ID } from './tools/brand.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const TEST = process.argv.includes('--test');
const dist = path.join(root, TEST ? 'dist-test' : 'dist');
const args = new Set(process.argv.slice(2));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

const ENTRIES = {
  background: 'src/background/main.ts',
  content: 'src/content/main.ts',
  youtube: 'src/content/youtube.ts',
  'youtube-main': 'src/main-world/youtube.ts',
  picker: 'src/content/picker.ts',
  consent: 'src/content/consent.ts',
  syncpage: 'src/content/syncpage.ts',
  compiler: 'src/background/worker.ts',
  blocked: 'src/pages/blocked.ts',
  ...(TEST ? { 'test-bridge': 'tests/e2e/bridge.ts' } : {}),
  popup: 'src/pages/popup.ts',
  dashboard: 'src/pages/dashboard.ts',
};

// Icons: the PNG set made by tools/make-icons.ps1 from the artwork in art/,
// or the SVG placeholder before that exists.
const iconDir = path.join(root, 'src/static/icons');
const hasPng = fs.existsSync(path.join(iconDir, 'icon-16.png'));
const ICONS = hasPng
  ? {
      app: { 48: 'icons/icon-48.png', 64: 'icons/icon-64.png', 96: 'icons/icon-96.png', 128: 'icons/icon-128.png', 256: 'icons/icon-256.png' },
      on: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
      off: { 16: 'icons/icon-off-16.png', 32: 'icons/icon-off-32.png' },
      page: 'icons/icon-128.png',
    }
  : { app: { 48: 'icons/icon.svg', 96: 'icons/icon.svg' }, on: 'icons/icon.svg', off: 'icons/icon-off.svg', page: 'icons/icon.svg' };

const esbuildOptions = {
  entryPoints: Object.fromEntries(Object.entries(ENTRIES).map(([k, v]) => [k, path.join(root, v)])),
  outdir: dist,
  bundle: true,
  format: 'iife',
  target: 'firefox128',
  minify: false,
  sourcemap: false,
  legalComments: 'inline',
  logLevel: 'warning',
  minifySyntax: true,
  define: { 'process.env.NODE_ENV': '"production"', __TEST__: TEST ? 'true' : 'false', __ICON_ON__: JSON.stringify(ICONS.on), __ICON_OFF__: JSON.stringify(ICONS.off) },
};

function writeManifest() {
  const m = JSON.parse(fs.readFileSync(path.join(root, 'src/manifest.json'), 'utf8'));
  m.name = NAME;
  m.version = pkg.version;
  m.browser_action.default_title = NAME;
  m.icons = ICONS.app;
  m.browser_action.default_icon = ICONS.on;
  m.browser_specific_settings.gecko.id = GECKO_ID;
  // Listed on addons.mozilla.org from 0.4.0: Mozilla delivers updates (no update_url allowed).
  m.web_accessible_resources = ['redirects/*'];
  if (TEST) m.content_scripts.push({ matches: ['http://127.0.0.1/__control*'], js: ['test-bridge.js'], run_at: 'document_start' });
  fs.writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(m, null, 2));
}

function copyStatic() {
  copyDir(path.join(root, 'src/static'), dist);
  // Pages reference icons/icon.svg; point them at the artwork when it exists.
  if (hasPng) {
    for (const f of ['popup.html', 'dashboard.html', 'blocked.html']) {
      const p = path.join(dist, f);
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('icons/icon.svg', ICONS.page));
    }
  }
  fs.copyFileSync(path.join(root, 'node_modules/@duckduckgo/autoconsent/rules/compact-rules.json'), path.join(dist, 'consent-rules.json'));
  fs.copyFileSync(path.join(root, 'assets/resources.json'), path.join(dist, 'resources.json'));
}

// ---------------------------------------------------------------------------
// Scriptlets: one static file per scriptlet, run in the page's MAIN world.
// The background registers only the files a given hostname needs, and hands
// the arguments over from an isolated-world script via a shared queue. No
// <script> elements are involved, so page Content-Security-Policy cannot block
// them (it blocks the inline-script approach in Firefox).
// ---------------------------------------------------------------------------
const SHARE_SAFE_SELF = `if (typeof safeSelf === 'function') { if (scriptletGlobals.safeSelf) { safeSelf.safe = scriptletGlobals.safeSelf; } else { scriptletGlobals.safeSelf = safeSelf(); } }`;
export const QUEUE_KEY = '__grAdsQ';

function genScriptlets() {
  const res = JSON.parse(fs.readFileSync(path.join(root, 'assets/resources.json'), 'utf8'));
  const byName = new Map(res.scriptlets.map((s) => [s.name, s]));
  const depsOf = (s, acc = new Map()) => {
    for (const d of s.dependencies || []) {
      if (acc.has(d)) continue;
      const dep = byName.get(d);
      if (!dep) continue;
      acc.set(d, dep.body);
      depsOf(dep, acc);
    }
    return acc;
  };
  const outDir = path.join(dist, 'scriptlets');
  fs.mkdirSync(outDir, { recursive: true });
  const index = {};
  for (const s of res.scriptlets) {
    if (s.name.endsWith('.fn')) continue;
    const deps = [...depsOf(s).values()];
    const fnSrc = `function (args) {
if (typeof scriptletGlobals === 'undefined') { var scriptletGlobals = {}; }
${deps.join(';\n')}
${SHARE_SAFE_SELF}
try { (${s.body}).apply(null, args); } catch (e) {}
}`;
    const world = s.executionWorld === 'ISOLATED' ? 'ISOLATED' : 'MAIN';
    index[s.name] = { world, aliases: s.aliases || [] };
    if (world === 'ISOLATED') {
      index[s.name].fn = fnSrc; // the background inlines these into its isolated script
      continue;
    }
    const file = `(function () {
var K = '${QUEUE_KEY}', w = window, q = w[K];
if (!q) { q = { f: {}, c: [] }; try { Object.defineProperty(w, K, { value: q, configurable: true }); } catch (e) { return; } }
if (!q.f) q.f = {};
if (!q.c) q.c = [];
q.f[${JSON.stringify(s.name)}] = ${fnSrc};
if (!q.r) q.r = function () { for (var i = 0; i < q.c.length; i++) { var e = q.c[i]; if (!e.d && q.f[e.n]) { e.d = 1; q.f[e.n](e.a); } } };
q.r();
})();
`;
    fs.writeFileSync(path.join(outDir, s.name), file);
  }
  fs.writeFileSync(path.join(dist, 'scriptlets/index.json'), JSON.stringify(index));
  // Script stand-ins are served as extension files, not data: URLs, so a page's
  // script-src CSP cannot stop the neutered replacement from loading.
  const redirDir = path.join(dist, 'redirects');
  fs.mkdirSync(redirDir, { recursive: true });
  for (const r of res.redirects) {
    if (!r.contentType.includes('javascript')) continue;
    for (const n of [r.name, ...(r.aliases || [])]) if (/^[\w.-]+$/.test(n)) fs.writeFileSync(path.join(redirDir, n), r.body);
  }
  return Object.keys(index).length;
}

async function buildSnapshot() {
  const tmp = path.join(root, '.build/snapshot.mjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'tools/snapshot-entry.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: tmp, logLevel: 'warning',
  });
  const { buildSnapshot } = await import(pathToFileURL(tmp).href + `?t=${Date.now()}`);
  const snapDir = path.join(root, '.build/snapshot');
  const r = buildSnapshot(root, snapDir);
  console.log(`engine snapshot: ${(r.size / 1048576).toFixed(2)} MB in ${r.ms} ms`);
  return snapDir;
}

async function main() {
  const t0 = Date.now();
  const keepSnap = args.has('--no-snap') && fs.existsSync(path.join(root, '.build/snapshot/engine.bin'));
  rmrf(dist);
  fs.mkdirSync(dist, { recursive: true });
  const snapDir = keepSnap ? path.join(root, '.build/snapshot') : await buildSnapshot();
  copyDir(snapDir, path.join(dist, 'snapshot'));
  copyStatic();
  writeManifest();
  const n = genScriptlets();
  if (args.has('--watch')) {
    const ctx = await esbuild.context(esbuildOptions);
    await ctx.watch();
    console.log('watching...');
    return;
  }
  await esbuild.build(esbuildOptions);
  console.log(`built ${NAME} ${pkg.version} (${n} scriptlets) in ${Date.now() - t0} ms -> ${path.basename(dist)}/`);
}

main().catch((e) => { console.error(e); process.exit(1); });
