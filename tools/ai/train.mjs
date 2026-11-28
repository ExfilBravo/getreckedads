// Trains the AI ad finder: a small neural network (features -> 24 hidden ->
// ad probability). Evaluation holds out whole SITES, so the scores say how it
// does on sites it has never seen. The hide threshold is picked on those
// held-out sites for high precision (rarely hiding real content).
//   node tools/ai/train.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rows = fs.readFileSync(path.join(root, '.build/ai/data.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const D = rows[0].f.length;
const H = 24;
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const isTest = (r) => hash(r.site) % 5 === 0;
// Your corrections (tools/ai/import-feedback.mjs): always training data, never
// test data, and counted 4x, since each is a judgement on a real page you use.
const fbFile = path.join(root, '.build/ai/feedback.jsonl');
const feedback = fs.existsSync(fbFile)
  ? fs.readFileSync(fbFile, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.f.length === D)
  : [];
const train = [...rows.filter((r) => !isTest(r)), ...feedback.flatMap((r) => [r, r, r, r])];
const test = rows.filter(isTest);
console.log(`rows ${rows.length} (train ${train.length}, test ${test.length}); positives ${rows.filter((r) => r.y).length}; sites ${new Set(rows.map((r) => r.site)).size} (test ${new Set(test.map((r) => r.site)).size}); your corrections ${feedback.length} (${feedback.filter((r) => r.y).length} missed ads, ${feedback.filter((r) => !r.y).length} not-ads)`);

// Feature indexes that come from class / id / attribute NAMES. Filter lists find
// ads mostly by those names, so a model trained on list labels leans on them;
// but the ads lists MISS are the ones without telling names. During training
// these are hidden at random (attribute dropout) so the model also learns the
// signals humans use: labels, sizes, frames, off-site links.
const NAMES = fs.readFileSync(path.join(root, 'src/shared/adfeatures.ts'), 'utf8').match(/FEATURE_NAMES = \[([\s\S]*?)\] as const/)[1].split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean);
const ATTR_IDX = NAMES.map((n, i) => (/^(attr|dataAd)/.test(n) ? i : -1)).filter((i) => i >= 0);
const DROP_ATTR = Number(process.env.DROP_ATTR ?? 0.5);
const maskAttrs = (x) => { const c = Float64Array.from(x); for (const i of ATTR_IDX) c[i] = 0; return c; };

function rng(seed) { let s = seed >>> 0; return () => ((s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 >>> 0) / 4294967296); }

function fit(data, { epochs = 80, lr = 0.003, l2 = 1e-4, seed = 7 } = {}) {
  const rand = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const W1 = Array.from({ length: H }, () => Float64Array.from({ length: D }, () => gauss() * Math.sqrt(2 / D)));
  const b1 = new Float64Array(H);
  const W2 = Float64Array.from({ length: H }, () => gauss() * Math.sqrt(1 / H));
  let b2 = 0;
  const params = [...W1, b1, W2];
  const m = params.map((p) => new Float64Array(p.length)), v = params.map((p) => new Float64Array(p.length));
  let mb2 = 0, vb2 = 0, t = 0;
  const pos = data.filter((r) => r.y).length;
  const wPos = Math.min(8, (data.length - pos) / Math.max(1, pos));
  const idx = data.map((_, i) => i);
  const z = new Float64Array(H), a = new Float64Array(H);
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    for (let s = 0; s < idx.length; s += 256) {
      const gW1 = W1.map(() => new Float64Array(D)), gb1 = new Float64Array(H), gW2 = new Float64Array(H);
      let gb2 = 0;
      const batch = idx.slice(s, s + 256);
      for (const k of batch) {
        const { f: raw, y } = data[k];
        const x = DROP_ATTR && rand() < DROP_ATTR ? maskAttrs(raw) : raw;
        let o = b2;
        for (let h = 0; h < H; h++) { let acc = b1[h]; const w = W1[h]; for (let d = 0; d < D; d++) acc += w[d] * x[d]; z[h] = acc; a[h] = acc > 0 ? acc : 0; o += W2[h] * a[h]; }
        const p = 1 / (1 + Math.exp(-o));
        const wt = y ? wPos : 1;
        const go = (p - y) * wt;
        gb2 += go;
        for (let h = 0; h < H; h++) {
          gW2[h] += go * a[h];
          if (z[h] <= 0) continue;
          const gh = go * W2[h];
          gb1[h] += gh;
          const g = gW1[h];
          for (let d = 0; d < D; d++) g[d] += gh * x[d];
        }
      }
      t++;
      const n = batch.length;
      const grads = [...gW1, gb1, gW2];
      const b1c = 1 - 0.9 ** t, b2c = 1 - 0.999 ** t;
      params.forEach((p, pi) => {
        const g = grads[pi], mm = m[pi], vv = v[pi];
        for (let d = 0; d < p.length; d++) {
          const gd = g[d] / n + (pi < H || pi === H + 1 ? l2 * p[d] : 0);
          mm[d] = 0.9 * mm[d] + 0.1 * gd;
          vv[d] = 0.999 * vv[d] + 0.001 * gd * gd;
          p[d] -= lr * (mm[d] / b1c) / (Math.sqrt(vv[d] / b2c) + 1e-8);
        }
      });
      const g2 = gb2 / n;
      mb2 = 0.9 * mb2 + 0.1 * g2; vb2 = 0.999 * vb2 + 0.001 * g2 * g2;
      b2 -= lr * (mb2 / b1c) / (Math.sqrt(vb2 / b2c) + 1e-8);
    }
  }
  return { W1: W1.map((r) => Array.from(r)), b1: Array.from(b1), W2: Array.from(W2), b2 };
}

function predict(model, x) {
  let o = model.b2;
  for (let h = 0; h < H; h++) { let acc = model.b1[h]; const w = model.W1[h]; for (let d = 0; d < D; d++) acc += w[d] * x[d]; if (acc > 0) o += model.W2[h] * acc; }
  return 1 / (1 + Math.exp(-o));
}

function evaluate(model, data) {
  const scored = data.map((r) => ({ p: predict(model, r.f), y: r.y, s: r.s, h: r.h }));
  const P = scored.filter((r) => r.y).length;
  // AUC by rank
  const sorted = [...scored].sort((a, b) => a.p - b.p);
  let rankSum = 0;
  sorted.forEach((r, i) => { if (r.y) rankSum += i + 1; });
  const N = scored.length - P;
  const auc = (rankSum - (P * (P + 1)) / 2) / (P * N);
  const at = (t) => {
    const tp = scored.filter((r) => r.y && r.p >= t).length;
    const fp = scored.filter((r) => !r.y && r.p >= t).length;
    const sp = scored.filter((r) => r.y && r.s);
    const hard = scored.filter((r) => !r.y && r.h);
    return {
      t, precision: tp / Math.max(1, tp + fp), recall: tp / Math.max(1, P),
      specificRecall: sp.filter((r) => r.p >= t).length / Math.max(1, sp.length),
      hardNegFalsePos: hard.filter((r) => r.p >= t).length / Math.max(1, hard.length), fp,
    };
  };
  return { auc, at };
}

const model = fit(train);
fs.writeFileSync(path.join(root, '.build/ai/admodel-heldout.json'), JSON.stringify({ inputs: D, hidden: H, ...model }));
// At runtime only boxes passing the cheap pre-check get scored, so judge the
// model (and pick the threshold) on those, and report how many ads the
// pre-check lets through at all.
const gatedTest = test.filter((r) => r.g !== 0);
const posT = test.filter((r) => r.y);
console.log(`pre-check passes ${(posT.filter((r) => r.g !== 0).length / Math.max(1, posT.length) * 100).toFixed(1)}% of held-out ads and ${(test.filter((r) => !r.y && r.g !== 0).length / Math.max(1, test.length - posT.length) * 100).toFixed(1)}% of non-ads`);
const ev = evaluate(model, gatedTest);
// "Effective" precision: at runtime the hunter hides the INNERMOST high-scoring
// box and skips its ancestors, so a container around a real ad is not hidden
// as well. Mistakes that remain are the non-container false positives.
const effPrecision = (t) => {
  const s = gatedTest.map((r) => ({ p: predict(model, r.f), y: r.y, h: r.h }));
  const tp = s.filter((r) => r.y && r.p >= t).length;
  const fp = s.filter((r) => !r.y && !r.h && r.p >= t).length;
  return tp / Math.max(1, tp + fp);
};
console.log(`held-out AUC ${ev.auc.toFixed(4)}`);
console.log(' thresh  precision  effective  recall  site-specific-recall  container-false-pos  false-pos');
let chosen = null;
for (const t of [0.5, 0.7, 0.8, 0.85, 0.9, 0.93, 0.95, 0.97, 0.98, 0.99, 0.995]) {
  const r = { ...ev.at(t), eff: effPrecision(t) };
  console.log(`  ${t.toFixed(3)}   ${r.precision.toFixed(3)}     ${r.eff.toFixed(3)}     ${r.recall.toFixed(3)}        ${r.specificRecall.toFixed(3)}               ${r.hardNegFalsePos.toFixed(3)}            ${r.fp}`);
  if (!chosen && r.eff >= 0.96) chosen = r;
}
if (!chosen) chosen = { ...ev.at(0.995), eff: effPrecision(0.995) };
// Simulated never-seen ad: same held-out data with every name-based signal hidden.
const masked = evaluate(model, gatedTest.map((r) => ({ ...r, f: maskAttrs(r.f) })));
console.log(`with class/id names hidden: AUC ${masked.auc.toFixed(4)}, recall at 0.98 ${masked.at(0.98).recall.toFixed(3)}, at 0.95 ${masked.at(0.95).recall.toFixed(3)}, at 0.9 ${masked.at(0.9).recall.toFixed(3)}`);
console.log(`chosen threshold ${chosen.t}: effective precision ${chosen.eff.toFixed(3)} (raw ${chosen.precision.toFixed(3)}), recall ${chosen.recall.toFixed(3)} on unseen sites`);

// Second operating point for boxes with NO ad-ish names (the ads lists miss):
// positives with names hidden vs. negatives that genuinely have none.
const anonNeg = gatedTest.filter((r) => !r.y && ATTR_IDX.every((i) => !r.f[i]));
const anonPos = gatedTest.filter((r) => r.y).map((r) => predict(model, maskAttrs(r.f)));
const anonNegS = anonNeg.map((r) => ({ p: predict(model, r.f), h: r.h }));
let anon = null;
for (const t of [0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]) {
  const tp = anonPos.filter((p) => p >= t).length;
  const fp = anonNegS.filter((r) => !r.h && r.p >= t).length;
  const eff = tp / Math.max(1, tp + fp);
  if (!anon && eff >= 0.985) anon = { t, eff, recall: tp / Math.max(1, anonPos.length) };
}
anon ??= { t: 0.95, eff: 1, recall: 0 };
console.log(`no-name threshold ${anon.t}: effective precision ${anon.eff.toFixed(3)}, recall ${anon.recall.toFixed(3)}`);

// Final weights use every site; the thresholds come from the held-out run.
const final = fit([...rows, ...feedback.flatMap((r) => [r, r, r, r])]);
const out = {
  version: 1,
  trainedAt: new Date().toISOString(),
  inputs: D, hidden: H,
  threshold: chosen.t,
  thresholdAnon: anon.t,
  attrIdx: ATTR_IDX,
  heldOut: { auc: Number(ev.auc.toFixed(4)), precision: Number(chosen.precision.toFixed(3)), effectivePrecision: Number(chosen.eff.toFixed(3)), recall: Number(chosen.recall.toFixed(3)), anonPrecision: Number(anon.eff.toFixed(3)), anonRecall: Number(anon.recall.toFixed(3)), sites: new Set(test.map((r) => r.site)).size },
  W1: final.W1.map((r) => r.map((x) => Number(x.toFixed(5)))),
  b1: final.b1.map((x) => Number(x.toFixed(5))),
  W2: final.W2.map((x) => Number(x.toFixed(5))),
  b2: Number(final.b2.toFixed(5)),
};
fs.writeFileSync(path.join(root, 'src/shared/admodel.json'), JSON.stringify(out));
console.log(`wrote src/shared/admodel.json (${(JSON.stringify(out).length / 1024).toFixed(1)} KB)`);
