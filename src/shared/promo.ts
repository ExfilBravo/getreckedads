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
  [/\b\d{1,2} ?(%|percent) off\b|\bget \d+ ?(%|percent)\b/, 3, null, 'percent off'],
  [/\bfree trial\b|\btry it (for )?free\b|\bfirst month free\b/, 3, 'sponsor', 'free trial'],
  [/\bfirst \d+ (people|viewers|of you|subscribers)\b/, 3, 'sponsor', 'first N people'],
  [/\bexclusive (offer|deal|discount)\b|\blimited[- ]time (offer|deal)\b/, 3, 'sponsor', 'special offer'],
  [/\b(link|links) (is |are )?(in|below|down (in|below)) (the )?(description|below|pinned comment)\b|\blink below\b/, 2, null, 'link in description'],
  [/\b(click|tap|hit|use) (the|my) link\b/, 2, null, 'click the link'],
  [/\b(go|head|visit|check out|over|it'?s at|it is at|find (it|us|them) at) (over )?(to )?[a-z0-9-]+ ?(\.|dot) ?(com|io|co|net|org|tv|gg|shop|store)\b/, 3, null, 'go to a website'],
  [/\b(dot com|\.com) ?(slash|\/) ?[a-z]/, 3, null, 'dot com slash'],
  [/\bsign up (today|now|at|for free)\b/, 2, 'sponsor', 'sign up'],
  [/\b(is|are|it'?s|now|currently) on sale\b|\b(best|biggest) sale\b|\b(black friday|cyber monday|holiday|christmas|launch) (sale|deal|discount|special)s?\b/, 3, null, 'on sale'],
  [/\bpatreon\b|\bpatrons?\b/, 4, 'selfpromo', 'Patreon'],
  [/\b(my|our) ((new|own|online|flagship|signature|latest|official|premium|full|free|brand new) ){0,2}(merch|store|shop|course|courses|program|programme|book|album|app|newsletter|masterclass|tour|academy|membership|coaching|mentorship|workshop|bootcamp|presets?|sample packs?)\b/, 3, 'selfpromo', 'our own product'],
  [/\bmerch\b/, 2, 'selfpromo', 'merch'],
  // The creator offering their own discount ("we're giving you 10% off"); a sponsor's offer is "they're giving".
  [/\b(we'?re|we are|i'?m|i am) (giving|offering) (you |you guys |you all |all of you |everyone |our viewers |my viewers )?(a |an )?(\d{1,2} ?(%|percent)|(special )?discount\b)/, 4, 'selfpromo', 'our own discount'],
  [/\b(want(ed)?|like|love) to give (something )?back to (you|you guys|you all|everyone|our (viewers|community|audience|fans)|the community)\b/, 2, 'selfpromo', 'give back'],
  [/\bgiveaways?\b|\bwe give away\b/, 3, 'selfpromo', 'giveaway'],
  [/\bfree to join\b|\bjoin (the|our|my) ([a-z]+ ){0,3}(club|community|discord|newsletter|mailing list)\b/, 3, 'selfpromo', 'join our club'],
  // The creator stepping out of the video for a pitch.
  [/\b(let me|i want to|i wanna|i'd like to) (tell you|let you know) about\b|\bi (just )?want(ed)? to let you know\b/, 2, null, 'pitch opener'],
  [/\b(going|go|get|getting|head|jump|jumping) back to the (main )?video\b|\bback to the main video\b/, 2, null, 'back to the video'],
  [/\b(become|join) (a |the )?(channel )?members?\b|\bchannel membership\b/, 3, 'selfpromo', 'channel membership'],
  [/\b(my|our) (other|second|gaming|podcast) channel\b/, 2, 'selfpromo', 'other channel'],
  [/\bsupport (the|this|our|my) (channel|show|work)\b/, 2, 'selfpromo', 'support the channel'],
  [/\b(nord ?vpn|express ?vpn|surfshark|squarespace|skillshare|audible|raid shadow legends|manscaped|ridge wallet|hello ?fresh|better ?help|brilliant(\.org)?|curiosity ?stream|athletic greens|ag1|ground news|incogni|shopify|displate|private internet access|established titles|keeps|mint mobile|factor meals?|honey|dashlane|nebula|rocket money|aura|delete ?me|opera gx|blue ?apron|function of beauty|liquid i\.?v\.?|wix)\b/, 2, 'sponsor', 'known sponsor'],
];
// Phrases that tend to open or close an ad read.
const OPENERS = /\b(but first|before we (get|dive|jump|start|go)|speaking of|a quick (word|message|break)|let'?s talk about|i want to (tell|talk to) you about|let me tell you about|i (just )?want(ed)? to let you know|back to the (main )?video in|a word from|this (video|episode) is sponsored|today'?s sponsor)\b/;
const CLOSERS = /\b(anyway|anyways|back to (the|our|it|today|what)|now back|let'?s get (back|into it|started)|alright,? (so|let'?s|back)|with that (said|out of the way)|on (to|with) the (video|show)|now,? let'?s|so,? where were we)\b/;

/** Where the last "back to the video" phrase in a line ends, or -1. */
function closerEnd(line: string): number {
  let at = -1;
  for (const m of line.matchAll(new RegExp(CLOSERS.source, 'g'))) at = (m.index ?? 0) + m[0].length;
  return at;
}

/** Where the last promo sign in a line ends, or -1. */
function lastSignEnd(line: string): number {
  let at = -1;
  for (const [re, , , why] of SIGNS) {
    if (why === 'back to the video') continue; // itself the end of a pitch
    for (const m of line.matchAll(new RegExp(re.source, 'g'))) at = Math.max(at, (m.index ?? 0) + m[0].length);
  }
  return at;
}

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

/**
 * Promo parts of a video: from its captions, and from its chapters (a chapter
 * named like an ad or giveaway, or a promo found in the captions that fills a
 * short chapter, which then gives its exact start and end).
 */
export function findPromos(cues: Cue[], chapters: Chapter[] = []): PromoWindow[] {
  const out = cues.length >= 4 ? fromCaptions(cues) : [];
  for (const w of out) snapToChapter(w, chapters);
  for (const ch of chapters) {
    const cat = promoChapter(ch);
    if (!cat || out.some((w) => w.start < ch.end && ch.start < w.end)) continue;
    out.push({ start: ch.start, end: ch.end, category: cat, score: 9, why: [`chapter "${ch.title}"`] });
  }
  return out.sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------------------
// Chapters, read from the video's description the way YouTube makes them:
// timestamped lines, the first at 0:00, at least three, in order.
// ---------------------------------------------------------------------------
export interface Chapter { start: number; end: number; title: string }

const STAMP = String.raw`\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?`;
const STAMP_FIRST = new RegExp(String.raw`^[^\w(]*${STAMP}\s*[-–—:|.)\]]*\s*(.+)$`);
const STAMP_LAST = new RegExp(String.raw`^[^\w(]*(.+?)\s*[-–—:|]*\s*${STAMP}\s*$`);

function seconds(stamp: string): number {
  return stamp.split(':').map(Number).reduce((a, n) => a * 60 + n, 0);
}

export function chaptersFromDescription(description: string, length: number): Chapter[] {
  const found: { start: number; title: string }[] = [];
  for (const raw of description.split(/\r?\n/)) {
    const line = raw.trim();
    let m = STAMP_FIRST.exec(line);
    let start: number;
    let title: string;
    if (m) { start = seconds(m[1]); title = m[2]; } else if ((m = STAMP_LAST.exec(line))) { start = seconds(m[2]); title = m[1]; } else continue;
    title = title.replace(/\s+/g, ' ').trim();
    if (!title) continue;
    if (!found.length) { if (start === 0) found.push({ start, title }); continue; }
    if (start > found[found.length - 1].start) found.push({ start, title });
  }
  if (found.length < 3) return [];
  return found.map((c, i) => ({ start: c.start, end: i + 1 < found.length ? found[i + 1].start : (length > c.start ? length : c.start), title: c.title }))
    .filter((c) => c.end > c.start);
}

// A short chapter whose name says it's an ad read, a giveaway or a plug.
const PROMO_CHAPTER: [RegExp, PromoCategory][] = [
  [/\b(sponsor(ed|s|ship)?|advert(isement)?|paid promotion|ad (break|read|spot))\b|^\W*(an? )?ads?\W*$/i, 'sponsor'],
  [/\b(giveaways?|merch|patreon|self[- ]promo(tion)?|promo|shameless plug)\b/i, 'selfpromo'],
];
const CHAPTER_MAX = 180;

function promoChapter(ch: Chapter): PromoCategory | null {
  if (ch.end - ch.start > CHAPTER_MAX || ch.title.split(/\s+/).length > 6) return null;
  for (const [re, cat] of PROMO_CHAPTER) if (re.test(ch.title)) return cat;
  return null;
}

/** A promo that fills a short chapter takes the chapter's exact start and end. */
function snapToChapter(w: PromoWindow, chapters: Chapter[]): void {
  let best: Chapter | null = null;
  let overlap = 0;
  for (const ch of chapters) {
    const o = Math.min(ch.end, w.end) - Math.max(ch.start, w.start);
    if (o > overlap) { overlap = o; best = ch; }
  }
  if (!best || best.end - best.start > CHAPTER_MAX) return;
  if (Math.abs(w.start - best.start) > 12 || Math.abs(w.end - best.end) > 15) return;
  w.start = best.start;
  w.end = best.end;
  w.why.push(`chapter "${best.title}"`);
}

function fromCaptions(cues: Cue[]): PromoWindow[] {
  const norm = cues.map((c) => normalize(c.text));
  // A phrase is often split over two caption lines, so read each line with the next.
  const hits: Hit[] = [];
  for (let i = 0; i < cues.length; i++) {
    const text = `${norm[i]} ${norm[i + 1] || ''}`;
    for (const [re, w, cat, why] of SIGNS) {
      if (!re.test(text)) continue;
      // Wholly inside the next line: that line gets it, so the promo doesn't start a line early.
      if (!re.test(norm[i]) && norm[i + 1] && re.test(norm[i + 1])) continue;
      hits.push({ i, t: cues[i].start, end: cues[i].end, w, cat, why });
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
    const near = (i: number) => i >= 0 && cues[firstI].start - cues[i].start <= 25;
    for (let i = firstI; near(i); i--) {
      if (!OPENERS.test(norm[i])) continue;
      // "But first, a quick word from" / "today's sponsor": take the first of a run of opener lines.
      while (near(i - 1) && OPENERS.test(norm[i - 1])) i--;
      start = cues[i].start;
      break;
    }
    // End: where a "back to the video" phrase after the last sign ends (the whole
    // line when it ends the line; part-way through by the share of its words before
    // that), else the end of the last sign's line, plus a beat if the sentence runs on.
    // Auto-generated captions overlap, so a line ends where the next one starts.
    const lineEnd = (i: number) => Math.min(cues[i].end, cues[i + 1]?.start ?? Infinity);
    const sentenceDone = /[.!?]["')\]]?\s*$/.test(cues[lastI].text.trim());
    let end = lineEnd(lastI) + (sentenceDone ? 0 : 3);
    for (let i = lastI; i < cues.length && cues[i].start - cues[lastI].end <= 30; i++) {
      const at = closerEnd(norm[i]);
      if (at < 0 || (i === lastI && at < lastSignEnd(norm[i]))) continue;
      const endsLine = norm[i].slice(at).split(/\s+/).filter(Boolean).length <= 4;
      end = endsLine ? lineEnd(i) : cues[i].start + (lineEnd(i) - cues[i].start) * (at / norm[i].length);
      break;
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
