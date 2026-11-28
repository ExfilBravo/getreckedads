// Training data for the AI ad finder. Visits ad-heavy sites in a hidden Firefox
// WITHOUT any blocker, labels every box the ads filter lists would hide
// (positives) and samples ordinary page boxes (negatives), and records the
// features from src/shared/adfeatures.ts for each.
//   node tools/ai/crawl.mjs [concurrency]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { launch } from '../../tests/e2e/firefox.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = path.join(root, '.build/ai');
fs.mkdirSync(outDir, { recursive: true });
const CONC = Number(process.argv[2] || 4);

await esbuild.build({ entryPoints: [path.join(root, 'tools/ai/label-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: path.join(outDir, 'label.mjs'), logLevel: 'error' });
const feat = await esbuild.build({ entryPoints: [path.join(root, 'src/shared/adfeatures.ts')], bundle: true, format: 'iife', globalName: '__grFeat', write: false, logLevel: 'error' });
const FEAT_JS = feat.outputFiles[0].text;
const { labelEngine, selectorsFromCss } = await import(pathToFileURL(path.join(outDir, 'label.mjs')).href);
const engine = labelEngine(root);
console.log('label engine ready');

const sites = fs.readFileSync(path.join(root, 'tools/ai/sites.txt'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('http'));
const outFile = path.join(outDir, 'data.jsonl');
// Resumable: sites already in the data file are skipped.
const doneSites = new Set(fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l).site) : []);
const out = fs.createWriteStream(outFile, { flags: 'a' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const domainOf = (h) => h.split('.').slice(-2).join('.');

const ff = await launch({ headless: true });
let done = 0, totalPos = 0, totalNeg = 0;

// Each site: its homepage, then up to two article pages from it (articles carry most ads).
async function crawl(item) {
  const { url, site = new URL(url).hostname, depth = 0 } = typeof item === 'string' ? { url: item } : item;
  if (depth === 0 && doneSites.has(site)) { done++; return; }
  let page;
  try {
    page = await ff.browser.newPage();
    await page.setViewport({ width: 1366, height: 900 });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
    await sleep(6000);
    for (let i = 0; i < 3; i++) { await page.evaluate(() => window.scrollBy(0, 800)).catch(() => {}); await sleep(700); }
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await sleep(1500);
    const info = await page.evaluate(() => {
      const classes = new Set(), ids = new Set(), hrefs = new Set();
      let n = 0;
      for (const el of document.querySelectorAll('*')) {
        if (n++ > 30000) break;
        for (const c of el.classList) classes.add(c);
        if (el.id) ids.add(el.id);
        if (el.tagName === 'A' && el.getAttribute('href')) hrefs.add(el.getAttribute('href'));
      }
      return { url: location.href, host: location.hostname, classes: [...classes], ids: [...ids], hrefs: [...hrefs].slice(0, 3000) };
    });
    const q = { url: info.url, hostname: info.host, domain: domainOf(info.host), getInjectionRules: false, getExtendedRules: false };
    const specificCss = engine.getCosmeticsFilters({ ...q, getBaseRules: false, getRulesFromHostname: true, getRulesFromDOM: false }).styles;
    const genericCss = engine.getCosmeticsFilters({ ...q, classes: info.classes, ids: info.ids, hrefs: info.hrefs, getBaseRules: true, getRulesFromHostname: false, getRulesFromDOM: true }).styles;
    const specific = selectorsFromCss(specificCss);
    const generic = selectorsFromCss(genericCss);
    await page.evaluate(FEAT_JS + ';0');
    const rows = await page.evaluate((specific, generic) => {
      const F = window.__grFeat;
      const ctx = F.featureContext();
      const pos = new Map();
      const mark = (sels, isSpecific) => {
        for (const s of sels) {
          let els;
          try { els = document.querySelectorAll(s); } catch { continue; }
          for (const el of els) if (!pos.has(el) || isSpecific) pos.set(el, isSpecific);
        }
      };
      mark(generic, false);
      mark(specific, true);
      const rows = [];
      const inPos = (el) => { for (let p = el.parentElement; p; p = p.parentElement) if (pos.has(p)) return true; return false; };
      const visible = (el, r) => r.width >= 30 && r.height >= 20 && getComputedStyle(el).visibility !== 'hidden';
      for (const [el, isSpecific] of pos) {
        if (inPos(el)) continue;
        const r = el.getBoundingClientRect();
        if (!visible(el, r)) continue;
        rows.push({ y: 1, s: isSpecific ? 1 : 0, g: F.quickGate(el, r) ? 1 : 0, f: Array.from(F.features(el, ctx, r)) });
      }
      // Negatives: ordinary candidates, plus the containers around ads (hard negatives).
      const hard = new Set();
      for (const el of pos.keys()) { let p = el.parentElement; for (let k = 0; p && k < 3; k++, p = p.parentElement) if (!pos.has(p)) hard.add(p); }
      const cands = [];
      for (const el of document.querySelectorAll(F.CANDIDATE_SELECTOR)) {
        if (pos.has(el) || inPos(el)) continue;
        const r = el.getBoundingClientRect();
        if (!F.isCandidate(el, r, ctx) || !visible(el, r)) continue;
        cands.push([el, r]);
        if (cands.length > 4000) break;
      }
      for (let i = cands.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [cands[i], cands[j]] = [cands[j], cands[i]]; }
      const picked = new Set(cands.slice(0, 300).map((c) => c[0]));
      for (const h of hard) picked.add(h);
      for (const el of picked) {
        const r = el.getBoundingClientRect();
        if (!F.isCandidate(el, r, ctx) || !visible(el, r)) continue;
        rows.push({ y: 0, h: hard.has(el) ? 1 : 0, g: F.quickGate(el, r) ? 1 : 0, f: Array.from(F.features(el, ctx, r)) });
      }
      return rows;
    }, specific, generic);
    if (depth === 0) {
      const arts = await page.evaluate(() => {
        const out = new Set();
        for (const a of document.querySelectorAll('a[href]')) {
          try {
            const u = new URL(a.href);
            if (u.hostname !== location.hostname || u.hash) continue;
            if (u.pathname.length > 30 && /[a-z]+-[a-z]+-[a-z]+/i.test(u.pathname)) out.add(u.origin + u.pathname);
          } catch { /* ignore */ }
        }
        return [...out];
      }).catch(() => []);
      for (const a of arts.sort(() => Math.random() - 0.5).slice(0, 2)) queue.push({ url: a, site, depth: 1 });
    }
    let p = 0, n = 0;
    for (const r of rows) { out.write(JSON.stringify({ site, ...r }) + '\n'); if (r.y) p++; else n++; }
    totalPos += p; totalNeg += n;
    console.log(`${String(++done).padStart(3)} ${depth ? '  article ' : ''}${site.padEnd(32)} +${p} -${n}`);
  } catch (e) {
    console.log(`${String(++done).padStart(3)} ${url} FAILED ${String(e.message || e).slice(0, 80)}`);
  } finally {
    await page?.close().catch(() => {});
  }
}

const queue = [...sites];
await Promise.all(Array.from({ length: CONC }, async () => { while (queue.length) await crawl(queue.shift()); }));
out.end();
await ff.close();
console.log(`DONE positives=${totalPos} negatives=${totalNeg} -> ${outFile}`);
