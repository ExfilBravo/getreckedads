// Features the AI ad finder looks at for one page element. The SAME code runs
// in the training crawl and in the extension, so the model sees identical
// inputs in both. Everything here is cheap DOM reads; no network, no text
// leaves the page.

export const FEATURE_NAMES = [
  'logW', 'logH', 'areaFrac', 'iabSize', 'iabSizeChild', 'logAspect', 'fixedOrSticky', 'rightRail', 'topBanner',
  'logText', 'logOwnText', 'textDensity', 'logLinks', 'logOwnLinks', 'thirdPartyLinkFrac', 'adClickLink',
  'hasIframe', 'thirdPartyIframe', 'adIframe', 'adDescArea', 'logImages', 'hasVideo', 'logChildren',
  'tokSponsored', 'tokAdvert', 'tokAdLabel', 'tokPromoted', 'tokPartner', 'tokAdChoices', 'tokRecommended', 'tokTaboolaOutbrain',
  'attrAd', 'attrSponsor', 'attrPromo', 'attrBanner', 'attrGpt', 'attrNative', 'attrRecirc', 'dataAdAttr', 'ariaAdvert',
  'attrAdKids', 'dataAdDesc', 'ariaAdvertDesc',
  'tagDiv', 'tagSection', 'tagAside', 'tagLi', 'tagIframe', 'tagIns', 'tagArticle', 'tagFigure', 'tagA',
  'logDepth', 'hasHeading', 'hasMainOrArticle', 'logDescendants', 'hasForm', 'hasCloseButton',
] as const;
export const N_FEATURES = FEATURE_NAMES.length;

const IAB = [[300, 250], [728, 90], [160, 600], [320, 50], [300, 600], [970, 250], [336, 280], [468, 60], [970, 90], [320, 100], [300, 50], [120, 600], [250, 250], [200, 200], [970, 66], [300, 100]];
const AD_HOSTS = /(doubleclick\.net|googleadservices|googlesyndication|adservice\.google|adclick|taboola|outbrain|criteo|adnxs|amazon-adsystem|mgid\.com|revcontent|zergnet|adsrvr|rubiconproject|pubmatic|openx\.net|smartadserver|yieldmo|teads|sharethrough|nativo|triplelift|media\.net|adform|adroll|clickserve|serving-sys|moatads|ads\.|adserver|\/ads?\/|[?&]ad(id|unit|slot)=)/i;
const T_SPONSORED = /\b(sponsored|sponsorisé|gesponsert|patrocinado|sponsorizzato|gesponsord|sponsrad)\b/i;
const T_ADVERT = /\b(advertisement|advertising|advertisment|advertorial|anzeige|publicité|publicidad|pubblicità|reklame|annonce)\b/i;
const T_ADLABEL = /^\s*(ad|ads|ad\s*·|ad\s*\||advert|werbung)\s*$/i;
const T_PROMOTED = /\b(promoted|promotion|paid (post|content|partnership|for by)|presented by|brought to you by)\b/i;
const T_PARTNER = /\b(partner content|from our partners?|more from our partners?|our partners|affiliate)\b/i;
const T_ADCHOICES = /\b(adchoices|ad choices|why this ad|report (this )?ad|about this ad)\b/i;
const T_RECOMMENDED = /\b(around the web|you may like|recommended for you|from the web|you might also like|promoted stories|sponsored stories|trending (now|today))\b/i;
const T_TO = /\b(taboola|outbrain|by revcontent|zergnet|mgid)\b/i;
const A_AD = /(^|[-_\s])(ad|ads|adv|advert|advertisement|adslot|adunit|adbox|adwrap|adcontainer|ad-slot|ad-unit|dfp|adsense)([-_\s0-9]|$)/i;
const A_SPONSOR = /sponsor/i;
const A_PROMO = /promo(?!t)/i;
const A_BANNER = /banner|leaderboard|skyscraper|billboard|mpu|rectangle/i;
const A_GPT = /gpt|google_ads|googletag|div-gpt|adngin|prebid|pbjs|ezoic|freestar|mediavine|adthrive|raptive|nitropay|playwire|venatus/i;
const A_NATIVE = /native|commercial|paid|partner/i;
const A_RECIRC = /taboola|outbrain|trc_|ob-widget|recirc|mgid|revcontent|zergnet/i;

function regDomain(host: string): string {
  const p = host.split('.');
  return p.length <= 2 ? host : p.slice(-2).join('.');
}

function attrText(el: Element): string {
  let s = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`;
  // Include one level of children: wrappers often carry the telling class.
  let k = 0;
  for (const c of el.children) {
    if (k++ > 6) break;
    s += ` ${c.id} ${typeof c.className === 'string' ? c.className : ''}`;
  }
  return s;
}

/** A short sample of the element's text: labels like "Advertisement" sit at the top. */
function shortText(el: Element): string {
  const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
  return t.length > 400 ? `${t.slice(0, 200)} ${t.slice(-120)}` : t;
}

function labelTexts(el: Element): string[] {
  // Tiny standalone labels ("Ad", "Sponsored") anywhere in the first part of the subtree.
  const out: string[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n = 0;
  for (let node = walker.nextNode(); node && n < 60; node = walker.nextNode(), n++) {
    const v = (node.nodeValue || '').trim();
    if (v && v.length <= 14) out.push(v);
  }
  return out;
}

export interface FeatureContext { vw: number; vh: number; host: string }
export function featureContext(): FeatureContext {
  return { vw: innerWidth, vh: innerHeight, host: regDomain(location.hostname) };
}

/** True for a descendant that is itself ad-like (frame, <ins>, or ad attributes). */
function adLike(el: Element): boolean {
  if (el.tagName === 'IFRAME' || el.tagName === 'INS') return true;
  const own = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`;
  if (A_AD.test(own) || A_GPT.test(own) || A_BANNER.test(own)) return true;
  return el.hasAttribute('data-google-query-id') || el.hasAttribute('data-ad-slot') || el.hasAttribute('data-ad-client');
}

export function features(el: Element, ctx: FeatureContext, rect?: DOMRect): Float32Array {
  const f = new Float32Array(N_FEATURES);
  const r = rect || el.getBoundingClientRect();
  const w = r.width, h = r.height;
  const area = Math.max(1, w * h);
  const tag = el.tagName;
  const cs = getComputedStyle(el);
  const near = (a: number, b: number) => Math.abs(a - b) <= 4;
  const iab = (ww: number, hh: number) => IAB.some(([x, y]) => near(ww, x) && near(hh, y));

  // Ad-like descendants (outermost ones only): how much of this box IS the ad?
  const adDesc: Element[] = [];
  let looked = 0;
  for (const d of el.querySelectorAll('iframe, ins, [id*="ad" i], [class*="ad" i], [class*="banner" i], [id*="gpt" i], [data-google-query-id], [data-ad-slot], [data-ad-client]')) {
    if (++looked > 60) break;
    if (!adLike(d)) continue;
    if (adDesc.some((a) => a.contains(d))) continue;
    adDesc.push(d);
  }
  let adArea = tag === 'IFRAME' || tag === 'INS' ? area : 0;
  let childIab = 0;
  let adText = 0;
  let adLinks = 0;
  for (const d of adDesc) {
    const dr = d.getBoundingClientRect();
    adArea = Math.max(adArea, Math.min(area, dr.width * dr.height));
    if (iab(dr.width, dr.height)) childIab = 1;
    adText += (d.textContent || '').length;
    adLinks += d.querySelectorAll('a[href]').length + (d.tagName === 'A' ? 1 : 0);
  }

  let i = 0;
  f[i++] = Math.log1p(w) / 8;
  f[i++] = Math.log1p(h) / 8;
  f[i++] = Math.min(1, area / (ctx.vw * ctx.vh));
  f[i++] = iab(w, h) ? 1 : 0;
  f[i++] = childIab;
  f[i++] = Math.max(-3, Math.min(3, Math.log((w + 1) / (h + 1)))) / 3;
  f[i++] = cs.position === 'fixed' || cs.position === 'sticky' ? 1 : 0;
  f[i++] = r.left > ctx.vw * 0.6 && w < ctx.vw * 0.4 ? 1 : 0;
  f[i++] = r.top + scrollY < 400 && w > 600 && h < 300 ? 1 : 0;

  const text = shortText(el);
  const fullLen = (el.textContent || '').length;
  f[i++] = Math.log1p(fullLen) / 10;
  f[i++] = Math.log1p(Math.max(0, fullLen - adText)) / 10;
  f[i++] = Math.min(1, fullLen / area * 50);
  const links = el.querySelectorAll('a[href]');
  f[i++] = Math.log1p(links.length) / 5;
  f[i++] = Math.log1p(Math.max(0, links.length - adLinks)) / 5;
  let third = 0, adLink = 0, li = 0;
  for (const a of links) {
    if (li++ > 60) break;
    const href = (a as HTMLAnchorElement).href || '';
    try { if (regDomain(new URL(href).hostname) !== ctx.host) third++; } catch { /* ignore */ }
    if (AD_HOSTS.test(href)) adLink = 1;
  }
  f[i++] = links.length ? third / Math.min(links.length, 61) : 0;
  f[i++] = adLink;
  const iframes = tag === 'IFRAME' ? [el] : [...el.querySelectorAll('iframe')];
  f[i++] = iframes.length ? 1 : 0;
  let tpIframe = 0, adIframe = 0;
  for (const fr of iframes.slice(0, 10)) {
    const src = (fr as HTMLIFrameElement).src || '';
    try { if (src && regDomain(new URL(src).hostname) !== ctx.host) tpIframe = 1; } catch { /* about:blank */ }
    if (AD_HOSTS.test(src) || /google_ads_iframe|aswift_|ad_iframe/i.test(`${fr.id}${fr.getAttribute('name')}`)) adIframe = 1;
  }
  f[i++] = tpIframe;
  f[i++] = adIframe;
  f[i++] = adArea / area;
  f[i++] = Math.log1p(el.querySelectorAll('img').length) / 4;
  f[i++] = el.querySelector('video') ? 1 : 0;
  f[i++] = Math.log1p(el.children.length) / 4;

  const labels = labelTexts(el);
  const aria = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
  f[i++] = T_SPONSORED.test(text) || T_SPONSORED.test(aria) ? 1 : 0;
  f[i++] = T_ADVERT.test(text) || T_ADVERT.test(aria) ? 1 : 0;
  f[i++] = labels.some((t) => T_ADLABEL.test(t)) ? 1 : 0;
  f[i++] = T_PROMOTED.test(text) ? 1 : 0;
  f[i++] = T_PARTNER.test(text) ? 1 : 0;
  f[i++] = T_ADCHOICES.test(text) || !!el.querySelector('[href*="adchoices"], [class*="adchoices"], [id*="adchoices"]') ? 1 : 0;
  f[i++] = T_RECOMMENDED.test(text) ? 1 : 0;
  f[i++] = T_TO.test(text) ? 1 : 0;

  // The element's OWN id/class, separately from its children's.
  const own = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`;
  f[i++] = A_AD.test(own) ? 1 : 0;
  f[i++] = A_SPONSOR.test(own) ? 1 : 0;
  f[i++] = A_PROMO.test(own) ? 1 : 0;
  f[i++] = A_BANNER.test(own) ? 1 : 0;
  f[i++] = A_GPT.test(own) ? 1 : 0;
  f[i++] = A_NATIVE.test(own) ? 1 : 0;
  f[i++] = A_RECIRC.test(own) ? 1 : 0;
  let dataAd = 0;
  for (const name of el.getAttributeNames()) if (/^data-(ad|google-query-id|native|sponsor|dfp|gpt|slot|placement)/i.test(name)) { dataAd = 1; break; }
  f[i++] = dataAd;
  f[i++] = /advert|sponsor|\bads?\b/i.test(aria) ? 1 : 0;
  const kids = attrText(el).slice(own.length);
  f[i++] = A_AD.test(kids) || A_GPT.test(kids) || A_BANNER.test(kids) ? 1 : 0;
  f[i++] = el.querySelector('[data-google-query-id], [data-ad-slot], [data-ad-client], [data-adunit]') ? 1 : 0;
  f[i++] = el.querySelector('[aria-label*="dvertis" i], [aria-label="Ad" i], [aria-label*="ponsor" i]') ? 1 : 0;

  for (const t of ['DIV', 'SECTION', 'ASIDE', 'LI', 'IFRAME', 'INS', 'ARTICLE', 'FIGURE', 'A']) f[i++] = tag === t ? 1 : 0;
  let depth = 0;
  for (let p = el.parentElement; p && depth < 60; p = p.parentElement) depth++;
  f[i++] = Math.log1p(depth) / 4;
  f[i++] = el.querySelector('h1, h2, h3') ? 1 : 0;
  f[i++] = el.querySelector('main, article, [role="main"]') || tag === 'MAIN' ? 1 : 0;
  f[i++] = Math.log1p(el.getElementsByTagName('*').length) / 8;
  f[i++] = el.querySelector('form, input, textarea, select') ? 1 : 0;
  f[i++] = el.querySelector('[aria-label*="close" i], [class*="close" i], button[title*="close" i]') ? 1 : 0;
  return f;
}

/**
 * A standalone ad label in the box: a short text piece that is exactly
 * "Sponsored", "Advertisement", "Ad", "Promoted"... Reads text nodes one by
 * one, because textContent glues neighbours together ("AdvertisementBuy now").
 */
const AD_LABEL_NODE = /^(sponsored( content| post| by .{1,30})?|advertisement|advertising|advertisment|ad|ads|advert|promoted( content)?|paid (post|content|partnership)|partner content|anzeige|werbung|publicité|publicidad|pubblicità|annonce)$/i;
export function hasAdLabelNode(el: Element): boolean {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n = 0;
  for (let node = walker.nextNode(); node && n < 80; node = walker.nextNode(), n++) {
    const v = (node.nodeValue || '').replace(/[\s\u00a0]+/g, ' ').replace(/[·|:•-]+$/, '').trim();
    if (v && v.length <= 40 && AD_LABEL_NODE.test(v)) return true;
    // (whitespace normalised above: any run of spaces / no-break spaces)
  }
  return false;
}

/**
 * Candidate boxes for the AI, found from signals instead of by measuring every
 * element: ad frames / <ins> / ad-slot attributes (and the few boxes around
 * them), elements with ad-ish names, and boxes around standalone ad labels.
 * On a busy page this is a few hundred elements instead of several thousand.
 */
const ADISH_NAME = /sponsor|promo(?!t)|taboola|outbrain|native|commercial|partner|recirc/i;
export function signalCandidates(root: Element, boundary: Element = root, out: Set<Element> = new Set()): Set<Element> {
  // Walks up from each signal to its wrapping boxes, stopping at `boundary`
  // (the page body), so a frame added inside an existing slot finds the slot.
  const addUp = (start: Element | null, levels: number) => {
    let el = start;
    for (let k = 0; el && el !== boundary && k <= levels; k++, el = el.parentElement) out.add(el);
  };
  if (root !== boundary && root.matches('iframe, ins')) addUp(root, 4);
  for (const f of root.querySelectorAll('iframe, ins, [data-google-query-id], [data-ad-slot], [data-ad-client], [data-adunit]')) addUp(f, 4);
  for (const el of root.querySelectorAll('[id*="ad" i], [class*="ad" i], [id*="sponsor" i], [class*="sponsor" i], [class*="promo" i], [class*="banner" i], [class*="taboola" i], [class*="outbrain" i], [class*="native" i], [class*="partner" i], [class*="recirc" i], [id*="gpt" i]')) {
    const own = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`;
    if (A_AD.test(own) || A_GPT.test(own) || A_BANNER.test(own) || ADISH_NAME.test(own)) addUp(el, 1);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n = 0;
  for (let node = walker.nextNode(); node && n < 20000; node = walker.nextNode(), n++) {
    const raw = node.nodeValue || '';
    if (raw.length > 60) continue;
    const v = raw.replace(/[\s ]+/g, ' ').replace(/[·|:•-]+$/, '').trim();
    if (v && v.length <= 40 && AD_LABEL_NODE.test(v)) addUp(node.parentElement, 4);
  }
  return out;
}

/**
 * Cheap pre-check before full scoring: at least one ad-ish signal. Plain
 * content boxes (the vast majority) are skipped without computing features.
 */
const GATE_ATTR = /ad|sponsor|promo|banner|gpt|dfp|taboola|outbrain|native|commercial|partner|recirc/i;
export function quickGate(el: Element, r: DOMRect): boolean {
  if (el.tagName === 'IFRAME' || el.tagName === 'INS') return true;
  const near = (a: number, b: number) => Math.abs(a - b) <= 4;
  if (IAB.some(([x, y]) => near(r.width, x) && near(r.height, y))) return true;
  if (GATE_ATTR.test(`${el.id} ${typeof el.className === 'string' ? el.className : ''}`)) return true;
  for (const name of el.getAttributeNames()) if (/^data-(ad|google-query-id|native|sponsor|dfp|gpt|slot|placement)/i.test(name)) return true;
  if (el.querySelector('iframe, ins, [data-google-query-id], [data-ad-slot]')) return true;
  const t = (el.textContent || '').slice(0, 300);
  return T_SPONSORED.test(t) || T_ADVERT.test(t) || T_PROMOTED.test(t) || /(^|\s)(Ad|Ads)(\s|$)/.test(t) || T_TO.test(t) || hasAdLabelNode(el);
}

/** Elements worth scoring: visible boxes of ad-like size. */
export const CANDIDATE_SELECTOR = 'div, section, aside, li, iframe, ins, article, figure, a';
export function isCandidate(el: Element, r: DOMRect, ctx: FeatureContext): boolean {
  if (r.width < 60 || r.height < 30) return false;
  if (r.width * r.height > ctx.vw * ctx.vh * 0.8) return false;
  if (r.bottom + scrollY < 0) return false;
  return true;
}
