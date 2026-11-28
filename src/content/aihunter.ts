// AI ad hunter: scores page boxes with the small neural network in
// src/shared/admodel.json (trained by tools/ai) and hides the ones it is sure
// are ads, including ones no filter list knows yet. Runs entirely in the page;
// nothing is sent anywhere.
import MODEL from '../shared/admodel.json';
import { CANDIDATE_SELECTOR, FEATURE_NAMES, N_FEATURES, featureContext, features, hasAdLabelNode, isCandidate, quickGate, signalCandidates } from '../shared/adfeatures';

interface Model { inputs: number; hidden: number; threshold: number; thresholdAnon?: number; attrIdx?: number[]; W1: number[][]; b1: number[]; W2: number[]; b2: number }
export type AiStrength = 'careful' | 'balanced' | 'aggressive';
const M = MODEL as unknown as Model;

// Plain words for the strongest signals, shown in the log.
const WHY: Partial<Record<(typeof FEATURE_NAMES)[number], string>> = {
  iabSize: 'standard ad size', iabSizeChild: 'standard ad size inside', adIframe: 'ad network frame', thirdPartyIframe: 'third-party frame',
  adClickLink: 'links to an ad network', tokSponsored: '"Sponsored" label', tokAdvert: '"Advertisement" label', tokAdLabel: '"Ad" label',
  tokPromoted: '"Promoted" label', tokPartner: '"partner content" label', tokAdChoices: 'AdChoices badge', tokRecommended: '"around the web" widget',
  tokTaboolaOutbrain: 'Taboola/Outbrain widget', attrAd: 'ad-style class name', attrSponsor: 'sponsor class name', attrPromo: 'promo class name',
  attrBanner: 'banner class name', attrGpt: 'ad-tech class name', attrNative: 'native-ad class name', attrRecirc: 'recommendation-widget class name',
  dataAdAttr: 'ad slot attributes', ariaAdvert: 'labelled as an ad', thirdPartyLinkFrac: 'mostly off-site links', rightRail: 'sidebar box',
  topBanner: 'banner position', fixedOrSticky: 'floating box', adDescArea: 'box is mostly an ad frame', attrAdKids: 'ad-style inner block',
};

function score(x: Float32Array): { p: number; why: string[] } {
  const H = M.hidden, D = M.inputs;
  const z = new Float64Array(H);
  let o = M.b2;
  for (let h = 0; h < H; h++) {
    let acc = M.b1[h];
    const w = M.W1[h];
    for (let d = 0; d < D; d++) acc += w[d] * x[d];
    z[h] = acc;
    if (acc > 0) o += M.W2[h] * acc;
  }
  const p = 1 / (1 + Math.exp(-o));
  // Gradient x input: which inputs pushed this score up the most.
  const contrib: [number, number][] = [];
  for (let d = 0; d < D; d++) {
    if (!x[d]) continue;
    let g = 0;
    for (let h = 0; h < H; h++) if (z[h] > 0) g += M.W2[h] * M.W1[h][d];
    contrib.push([d, g * x[d]]);
  }
  contrib.sort((a, b) => b[1] - a[1]);
  const why = contrib.filter(([, c]) => c > 0).map(([d]) => WHY[FEATURE_NAMES[d]]).filter((w): w is string => !!w).slice(0, 3);
  return { p, why };
}

const FI = Object.fromEntries(FEATURE_NAMES.map((n, i) => [n, i])) as Record<(typeof FEATURE_NAMES)[number], number>;
/**
 * Hand rule, checked on the 96k-box training crawl: its "non-ad" hits were ad
 * frames the filter lists hadn't labelled themselves. Requires all of: an ad
 * label ("Sponsored", "Advertisement", "Ad", "Promoted", aria-label), an
 * ad-shaped payload (third-party or ad-network frame, standard ad size, ad-click
 * link, or mostly off-site links), and almost no other text, headline or form.
 */
function labelledAd(x: Float32Array, el: Element): boolean {
  const label = x[FI.tokAdLabel] || x[FI.tokSponsored] || x[FI.tokAdvert] || x[FI.tokPromoted] || x[FI.ariaAdvert] || hasAdLabelNode(el);
  if (!label) return false;
  const payload = x[FI.thirdPartyIframe] || x[FI.adIframe] || x[FI.iabSize] || x[FI.iabSizeChild] || x[FI.adClickLink] || x[FI.thirdPartyLinkFrac] > 0.5;
  const ownText = Math.expm1(x[FI.logOwnText] * 10);
  return !!payload && ownText < 250 && !x[FI.hasHeading] && !x[FI.hasForm] && !x[FI.hasMainOrArticle];
}

// Guardrails, whatever the score: page structure and embedded media are never ads.
const STRUCT_NAME = /(^|[-_\s])(nav|navbar|navigation|menu|sidebar|side-bar|header|footer|masthead|toolbar|breadcrumbs?|comments?|player-controls)([-_\s]|$)/i;
const EMBED_SRC = /(iframe\.ly|cdn\.iframe\.ly|youtube(-nocookie)?\.com\/embed|player\.vimeo\.com|platform\.twitter\.com|twitter\.com\/.+\/status|instagram\.com\/p\/|tiktok\.com\/embed|open\.spotify\.com\/embed|w\.soundcloud\.com|facebook\.com\/plugins\/(video|post)|bandcamp\.com\/EmbeddedPlayer|dailymotion\.com\/embed|codepen\.io|gist\.github|maps\.google|google\.com\/maps|datawrapper|flourish\.studio|infogram)/i;
function isStructural(el: Element): boolean {
  if (el.matches('nav, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"][aria-label]')) return true;
  if (STRUCT_NAME.test(`${el.id} ${typeof el.className === 'string' ? el.className : ''}`)) return true;
  return !!el.querySelector('nav, [role="navigation"]');
}
function isEmbed(el: Element): boolean {
  const frames = el.tagName === 'IFRAME' ? [el] : [...el.querySelectorAll('iframe')].slice(0, 6);
  if (frames.some((f) => EMBED_SRC.test((f as HTMLIFrameElement).src || f.getAttribute('data-src') || ''))) return true;
  return /iframely|embed-(tweet|video|youtube)|twitter-tweet|instagram-media|tiktok-embed/i.test(`${el.id} ${typeof el.className === 'string' ? el.className : ''}`);
}

/**
 * Two operating points, both picked on held-out sites: one for boxes with
 * ad-ish class/id names, a lower one for boxes with none (the ads filter lists
 * miss), where the model is just as accurate but less confident.
 */
function thresholds(strength: AiStrength): { named: number; anon: number } {
  const t = M.threshold;
  // Floor of 0.85 for name-less boxes: on real pages (tests/e2e/ai-real.mjs)
  // the held-out pick of 0.6 hid Reddit's left sidebar and an article embed,
  // both scored 61-64%. Labelled ads are caught by labelledAd() regardless.
  const ta = Math.max(0.85, M.thresholdAnon ?? t);
  if (strength === 'careful') return { named: Math.min(0.997, t + (1 - t) / 2), anon: Math.min(0.97, ta + 0.1) };
  if (strength === 'aggressive') return { named: Math.max(0.9, t - 0.03), anon: Math.max(0.5, ta - 0.15) };
  return { named: t, anon: ta };
}

/** A correction for the next model: label 1 = ad, 0 = not an ad. */
export function sendFeedback(label: 0 | 1, x: Float32Array, source: 'undo' | 'picker'): void {
  browser.runtime.sendMessage({
    type: 'ai:feedback',
    label,
    source,
    f: Array.from(x, (v) => Math.round(v * 1e4) / 1e4),
    site: location.hostname,
  }).catch(() => {});
}

export function startAiHunter(strength: AiStrength): void {
  const th = thresholds(strength);
  const threshold = th.named;
  // A model trained on a different feature set would score garbage: stay off.
  if (!M.W1 || !M.W1.length || M.inputs !== N_FEATURES || threshold > 1) return;
  const hidden: HTMLElement[] = [];
  const seen = new WeakMap<Element, string>();
  let stopped = false;
  let scans = 0;

  const isHiddenAncestor = (el: Element): boolean => {
    for (let p: Element | null = el; p && p !== document.body; p = p.parentElement) if ((p as HTMLElement).dataset?.gradsAi) return true;
    return false;
  };

  const hiddenSignals = new WeakMap<HTMLElement, Float32Array>();
  const known = new Set<Element>();
  const pending = new Set<Element>();
  let fullRescan = true;

  const MAX_HIDES = 30; // safety cap per page
  const scan = () => {
    if (stopped || !document.body || scans++ > 30 || hidden.length >= MAX_HIDES) return;
    const ctx = featureContext();
    const active = document.activeElement;
    const yMin = -innerHeight, yMax = innerHeight * 3;
    let scored = 0;
    const hits: { el: Element; r: DOMRect; p: number; why: string[]; depth: number; x: Float32Array }[] = [];
    // Only boxes near an ad signal; plain content is never even measured.
    // The whole page is read once; after that only the parts that changed.
    if (fullRescan) { known.clear(); signalCandidates(document.body, document.body, known); fullRescan = false; }
    for (const root of pending) if (root.isConnected) signalCandidates(root, document.body, known);
    pending.clear();
    for (const el of known) {
      if (!el.isConnected) { known.delete(el); continue; }
      if (scored > 150) break;
      if (!el.matches(CANDIDATE_SELECTOR)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < yMin || r.top > yMax) continue;
      if (!isCandidate(el, r, ctx)) continue;
      const key = `${Math.round(r.width)}x${Math.round(r.height)}`;
      if (seen.get(el) === key) continue; // unchanged since last look
      seen.set(el, key);
      if (!quickGate(el, r)) continue;
      if (active && el.contains(active)) continue;
      if (isStructural(el) || isEmbed(el)) continue;
      if (el.matches('main, [role="main"], article:only-of-type, form') || el.querySelector('main, [role="main"], input:not([type="hidden"]), textarea')) continue;
      if (isHiddenAncestor(el)) continue;
      scored++;
      const x = features(el, ctx, r);
      const anonymous = (M.attrIdx || []).every((i) => !x[i]);
      const s = score(x);
      let p = s.p;
      let why = s.why;
      if (p < (anonymous ? th.anon : th.named)) {
        // Beside the model: a small box that labels itself an ad and carries
        // an ad-shaped payload is one, whatever its class names say.
        if (!labelledAd(x, el)) continue;
        why = ['labelled as an ad', ...why.filter((w) => !/label/.test(w))].slice(0, 3);
        p = Math.max(p, 0.99);
      }
      let depth = 0;
      for (let q = el.parentElement; q; q = q.parentElement) depth++;
      hits.push({ el, r, p, why, depth, x });
    }
    // Hide the INNERMOST box that looks like an ad, never the boxes around it:
    // a wrapper around a real ad often holds real content too. Wrappers get
    // another look on the next scan, once the ad inside them is gone.
    hits.sort((a, b) => b.depth - a.depth);
    const done: Element[] = [];
    for (const h of hits) {
      if (hidden.length >= MAX_HIDES) break;
      if (done.some((d) => h.el.contains(d) || d.contains(h.el))) continue;
      const box = h.el as HTMLElement;
      box.dataset.gradsAi = '1';
      box.style.setProperty('display', 'none', 'important');
      hidden.push(box);
      hiddenSignals.set(box, h.x);
      done.push(box);
      // Let the wrappers be re-scored later with the ad gone.
      for (let q = box.parentElement; q && q !== document.body; q = q.parentElement) seen.delete(q);
      browser.runtime.sendMessage({
        type: 'ai:hit',
        detail: `${Math.round(h.r.width)}×${Math.round(h.r.height)} ${h.el.tagName.toLowerCase()}${h.why.length ? ` (${h.why.join(', ')})` : ''}, ${Math.round(h.p * 100)}% sure`,
      }).catch(() => {});
    }
    if (done.length) later(1500);
  };

  let t: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  const later = (delay = 1200) => {
    if (t || stopped) return;
    const wait = Math.max(delay, 4000 - (Date.now() - last));
    t = setTimeout(() => {
      t = undefined;
      const run = () => { last = Date.now(); scan(); };
      // Call it ON window: a detached reference throws in Firefox content scripts.
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 1000 }); else run();
    }, wait);
  };
  const mo = new MutationObserver((muts) => {
    let added = false;
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType === 1) { pending.add(n as Element); added = true; } else if (n.nodeType === 3 && n.parentElement) { pending.add(n.parentElement); added = true; }
      }
    }
    if (pending.size > 400) { pending.clear(); fullRescan = true; }
    if (added) later();
  });
  const start = () => {
    later(1500);
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
    addEventListener('scroll', () => later(800), { passive: true });
    addEventListener('load', () => later(500), { once: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();

  browser.runtime.onMessage.addListener((m: { type?: string }) => {
    if (m?.type !== 'ai:undo') return undefined;
    stopped = true;
    mo.disconnect();
    // Teach the model: each box it hid here was NOT an ad. Only the box's
    // signals (numbers) are kept, never page text, and only on this computer.
    for (const el of hidden) {
      const x = hiddenSignals.get(el);
      if (x) sendFeedback(0, x, 'undo');
      el.style.removeProperty('display');
      delete el.dataset.gradsAi;
    }
    return Promise.resolve(hidden.length);
  });
}
