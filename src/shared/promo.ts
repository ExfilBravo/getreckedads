// Spots likely sponsor reads and self-promos in a video's captions, for videos
// SponsorBlock knows nothing about. The player skips them automatically (Undo
// jumps back and remembers it wasn't one), so a part must clearly sound like
// an ad read before it counts.
//
// The captions come from the YouTube player's own caption download (loaded
// out of sight when CC is off); nothing else is requested from YouTube.

export interface Cue { start: number; end: number; text: string }
export type PromoCategory = 'sponsor' | 'selfpromo';
export interface PromoWindow { start: number; end: number; category: PromoCategory; score: number; why: string[] }

// [pattern, weight, what it points at, short reason]
const SIGNS: [RegExp, number, PromoCategory | null, string][] = [
  [/\b(this (video|episode|part) is|today'?s (video|episode) is|is) (sponsored|brought to you) by\b/, 6, 'sponsor', 'sponsored by'],
  [/\btoday'?s sponsor\b|\bour sponsor\b/, 5, 'sponsor', 'sponsor'],
  [/\bfor sponsoring\b|\bsponsor(s|ed)? (of )?(this|today'?s) (video|episode)\b/, 5, 'sponsor', 'sponsoring'],
  [/\bbrought to you by\b|\bpartnered with\b|\bpartnering with\b/, 4, 'sponsor', 'brought to you by'],
  [/\b(use|enter|with|using) (my |the |our )?(code|coupon)\b|\b(promo|discount|coupon) code\b|\bcode [a-z0-9]{3,}\b at checkout/, 4, 'sponsor', 'promo code'],
  [/\b\d{1,2} ?(%|percent) off\b|\bget \d+ ?(%|percent)\b/, 3, 'sponsor', 'percent off'],
  [/\bfree trial\b|\btry it (for )?free\b|\bfirst month free\b/, 3, 'sponsor', 'free trial'],
  [/\bfirst \d+ (people|viewers|of you|subscribers)\b/, 3, 'sponsor', 'first N people'],
  [/\bexclusive (offer|deal|discount)\b|\blimited[- ]time (offer|deal)\b/, 3, 'sponsor', 'special offer'],
  [/\b(link|links) (is |are )?(in|below|down (in|below)) (the )?(description|below|pinned comment)\b|\blink below\b/, 2, null, 'link in description'],
  [/\b(click|tap|hit|use) (the|my) link\b/, 2, null, 'click the link'],
  [/\b(go|head|visit|check out|over) (over )?(to )?[a-z0-9-]+ ?(\.|dot) ?(com|io|co|net|org|tv|gg)\b/, 3, null, 'go to a website'],
  [/\b(dot com|\.com) ?(slash|\/) ?[a-z]/, 3, null, 'dot com slash'],
  [/\bsign up (today|now|at|for free)\b/, 2, 'sponsor', 'sign up'],
  [/\bpatreon\b|\bpatrons?\b/, 4, 'selfpromo', 'Patreon'],
  [/\b(my|our) (new |own )?(merch|store|shop|course|courses|book|album|app|newsletter|masterclass|tour)\b/, 3, 'selfpromo', 'our own product'],
  [/\bmerch\b/, 2, 'selfpromo', 'merch'],
  [/\b(become|join) (a |the )?(channel )?members?\b|\bchannel membership\b/, 3, 'selfpromo', 'channel membership'],
  [/\b(my|our) (other|second|gaming|podcast) channel\b/, 2, 'selfpromo', 'other channel'],
  [/\bsupport (the|this|our|my) (channel|show|work)\b/, 2, 'selfpromo', 'support the channel'],
  [/\b(nord ?vpn|express ?vpn|surfshark|squarespace|skillshare|audible|raid shadow legends|manscaped|ridge wallet|hello ?fresh|better ?help|brilliant(\.org)?|curiosity ?stream|athletic greens|ag1|ground news|incogni|shopify|displate|private internet access|established titles|keeps|mint mobile|factor meals?|honey|dashlane|nebula|rocket money|aura|delete ?me|opera gx|blue ?apron|function of beauty|liquid i\.?v\.?|wix)\b/, 2, 'sponsor', 'known sponsor'],
];
// Phrases that tend to open or close an ad read.
const OPENERS = /\b(but first|before we (get|dive|jump|start|go)|speaking of|a quick (word|message|break)|let'?s talk about|i want to (tell|talk to) you about|a word from|this (video|episode) is sponsored|today'?s sponsor)\b/;
const CLOSERS = /\b(anyway|anyways|back to (the|our|it|today|what)|now back|let'?s get (back|into it|started)|alright,? (so|let'?s|back)|with that (said|out of the way)|on (to|with) the (video|show)|now,? let'?s|so,? where were we)\b/;

const MAX_GAP = 40;
const MIN_LEN = 8;
const MAX_LEN = 180;

export function normalize(text: string): string {
  return text.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
}

/** YouTube caption bodies: json3, srv3 / timedtext XML, or WebVTT. */
export function parseCaptions(body: string): Cue[] {
  const s = body.trim();
  const cues: Cue[] = [];
  if (s.startsWith('{')) {
    try {
      const j = JSON.parse(s) as { events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[] };
      for (const e of j.events || []) {
        const text = (e.segs || []).map((x) => x.utf8 || '').join('').replace(/\n/g, ' ').trim();
        if (!text || e.tStartMs === undefined) continue;
        cues.push({ start: e.tStartMs / 1000, end: (e.tStartMs + (e.dDurationMs || 2000)) / 1000, text });
      }
    } catch { /* not JSON */ }
    return cues;
  }
  if (s.startsWith('<')) {
    const decode = (x: string) => x.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
    // srv3: <p t="ms" d="ms">…</p>; older format: <text start="s" dur="s">…</text>
    const attr = (a: string, name: string) => new RegExp(`\\b${name}="([\\d.]+)"`).exec(a)?.[1];
    for (const m of s.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/g)) {
      const t = attr(m[1], 't');
      const text = decode(m[2]).replace(/\s+/g, ' ').trim();
      if (t && text) cues.push({ start: Number(t) / 1000, end: (Number(t) + Number(attr(m[1], 'd') || 2000)) / 1000, text });
    }
    if (!cues.length) {
      for (const m of s.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
        const t = attr(m[1], 'start');
        const text = decode(decode(m[2])).replace(/\s+/g, ' ').trim();
        if (t && text) cues.push({ start: Number(t), end: Number(t) + Number(attr(m[1], 'dur') || 2), text });
      }
    }
    return cues;
  }
  if (/^WEBVTT/.test(s)) {
    const ts = (x: string) => { const p = x.split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
    for (const block of s.split(/\r?\n\r?\n/)) {
      const m = /(\d[\d:.]+) --> (\d[\d:.]+)[^\n]*\n([\s\S]+)/.exec(block);
      if (m) cues.push({ start: ts(m[1]), end: ts(m[2]), text: m[3].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() });
    }
  }
  return cues;
}

interface Hit { i: number; t: number; end: number; w: number; cat: PromoCategory | null; why: string }

export function findPromos(cues: Cue[]): PromoWindow[] {
  if (cues.length < 4) return [];
  const norm = cues.map((c) => normalize(c.text));
  // A phrase is often split over two caption lines, so read each line with the next.
  const hits: Hit[] = [];
  for (let i = 0; i < cues.length; i++) {
    const text = `${norm[i]} ${norm[i + 1] || ''}`;
    const prev = i > 0 ? `${norm[i - 1]} ${norm[i]}` : '';
    for (const [re, w, cat, why] of SIGNS) {
      if (re.test(text) && !(prev && re.test(prev))) hits.push({ i, t: cues[i].start, end: cues[i].end, w, cat, why });
    }
  }
  hits.sort((a, b) => a.t - b.t);
  const clusters: Hit[][] = [];
  for (const h of hits) {
    const c = clusters[clusters.length - 1];
    if (c && h.t - c[c.length - 1].t <= MAX_GAP) c.push(h); else clusters.push([h]);
  }
  const out: PromoWindow[] = [];
  for (const c of clusters) {
    const seen = new Map<string, Hit>();
    for (const h of c) if (!seen.has(h.why) || seen.get(h.why)!.w < h.w) seen.set(h.why, h);
    const distinct = [...seen.values()];
    const score = distinct.reduce((a, h) => a + h.w, 0);
    const anchor = distinct.some((h) => h.w >= 4);
    // It skips on its own, so it must be sure: a clear sponsor/promo statement plus
    // supporting signs, or a lot of supporting signs together.
    if (!(score >= 9 && (anchor || score >= 11))) continue;
    const firstI = c[0].i;
    const lastI = c[c.length - 1].i;
    // Start: an opener shortly before the first sign, else just before it.
    let start = Math.max(0, cues[firstI].start - 2);
    for (let i = firstI; i >= 0 && cues[firstI].start - cues[i].start <= 25; i--) {
      if (OPENERS.test(norm[i])) { start = cues[i].start; break; }
    }
    // End: a "back to the video" line shortly after the last sign, else a beat after it.
    let end = cues[lastI].end + 6;
    for (let i = lastI + 1; i < cues.length && cues[i].start - cues[lastI].end <= 30; i++) {
      if (CLOSERS.test(norm[i])) { end = cues[i].start; break; }
    }
    end = Math.min(end, cues[cues.length - 1].end);
    if (end - start < MIN_LEN) end = start + MIN_LEN;
    if (end - start > MAX_LEN) end = start + MAX_LEN;
    const w = { sponsor: 0, selfpromo: 0 };
    for (const h of distinct) if (h.cat) w[h.cat] += h.w;
    out.push({ start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10, category: w.selfpromo > w.sponsor ? 'selfpromo' : 'sponsor', score, why: distinct.map((h) => h.why) });
  }
  return out;
}
