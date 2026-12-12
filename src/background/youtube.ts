// YouTube: network-level ad pruning (Firefox's filterResponseData lets us
// rewrite InnerTube JSON before the page receives it) and SponsorBlock
// lookups that only reveal a 4-character hash prefix of the video id.
import { prune, YT_API } from '../shared/ytprune';
import { addLog, tabState, stats } from './tabs';
import { settings } from './settings-store';
import { mergeMarks, type Marks } from '../shared/transfer';
import { findPromos, parseCaptions, chaptersFromDescription, type Cue, type Chapter, type PromoWindow } from '../shared/promo';
import { sbConsent } from './sbconsent';

const MAX_BODY = 8 * 1024 * 1024;

export function maybePruneYouTube(d: browser.webRequest._OnBeforeRequestDetails): void {
  if (!YT_API.test(d.url) || d.method !== 'POST' && d.method !== 'GET') return;
  let filter: browser.webRequest.StreamFilter;
  try { filter = browser.webRequest.filterResponseData(d.requestId); } catch { return; }
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  let passthrough = false;
  filter.ondata = (ev) => {
    if (passthrough) { filter.write(ev.data); return; }
    size += ev.data.byteLength;
    chunks.push(ev.data);
    if (size > MAX_BODY) {
      passthrough = true;
      for (const c of chunks) filter.write(c);
      chunks.length = 0;
    }
  };
  filter.onstop = () => {
    if (passthrough) { filter.close(); return; }
    const all = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { all.set(new Uint8Array(c), off); off += c.byteLength; }
    let out: Uint8Array = all;
    try {
      const text = new TextDecoder().decode(all);
      const json = JSON.parse(text);
      const n = prune(json);
      if (n > 0) {
        out = new TextEncoder().encode(JSON.stringify(json));
        stats.ytPruned += n;
        if (d.tabId >= 0) tabState(d.tabId).ytPruned += n;
        addLog({ kind: 'ytprune', tabId: d.tabId, type: d.type, url: d.url, detail: `removed ${n} ad payload(s) from ${d.url.match(YT_API)?.[2]}` });
      }
    } catch { /* not JSON: pass through untouched */ }
    filter.write(out);
    filter.close();
  };
  filter.onerror = () => { try { filter.disconnect(); } catch { /* gone */ } };
}

// ---------------------------------------------------------------------------
// Promo hints: when the player downloads captions (captions on), read a copy
// as it passes through untouched, and tell the tab where promo-sounding parts
// are. Nothing extra is requested from YouTube.
// ---------------------------------------------------------------------------
const TIMEDTEXT = /^https:\/\/(www|m)\.youtube\.com\/api\/timedtext\?/;
const MAX_CAPTIONS = 4 * 1024 * 1024;

export function maybeCaptureCaptions(d: browser.webRequest._OnBeforeRequestDetails): void {
  if (d.tabId < 0 || !TIMEDTEXT.test(d.url)) return;
  let videoId = '';
  try { videoId = new URL(d.url).searchParams.get('v') || ''; } catch { return; }
  if (!/^[\w-]{11}$/.test(videoId)) return;
  let filter: browser.webRequest.StreamFilter;
  try { filter = browser.webRequest.filterResponseData(d.requestId); } catch { return; }
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  filter.ondata = (ev) => {
    filter.write(ev.data); // the player gets every byte at once, unchanged
    size += ev.data.byteLength;
    if (size <= MAX_CAPTIONS) chunks.push(ev.data);
  };
  filter.onstop = () => {
    filter.close();
    if (size > MAX_CAPTIONS) return;
    const all = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { all.set(new Uint8Array(c), off); off += c.byteLength; }
    onCaptions(d.tabId, videoId, new TextDecoder().decode(all), d.url);
  };
  filter.onerror = () => { try { filter.disconnect(); } catch { /* gone */ } };
}

// The last few videos' captions and chapters, so whichever arrives second can use both.
const cuesByVideo = new Map<string, Cue[]>();
const chaptersByVideo = new Map<string, Chapter[]>();
function remember<T>(m: Map<string, T>, key: string, value: T): void {
  m.delete(key);
  m.set(key, value);
  if (m.size > 8) m.delete(m.keys().next().value as string);
}

/** Captions for a video arrived in a tab: find promo-sounding parts and tell the tab. */
export function onCaptions(tabId: number, videoId: string, body: string, url?: string): void {
  let cues: Cue[] = [];
  try { cues = parseCaptions(body); } catch { /* unreadable captions */ }
  if (cues.length) remember(cuesByVideo, videoId, cues);
  // Always answer, even with nothing: the tab may be waiting to switch CC back off.
  reportPromos(tabId, videoId, true, url);
}

/** The watch page's description: its chapters give promo parts exact edges (and name some). */
export function onVideoInfo(tabId: number, videoId: string, description: string, length: number): void {
  if (!/^[\w-]{11}$/.test(videoId)) return;
  remember(chaptersByVideo, videoId, chaptersFromDescription(description.slice(0, 20000), length));
  reportPromos(tabId, videoId, cuesByVideo.has(videoId));
}

function reportPromos(tabId: number, videoId: string, captions: boolean, url?: string): void {
  const cues = cuesByVideo.get(videoId) || [];
  const chapters = chaptersByVideo.get(videoId) || [];
  let windows: PromoWindow[] = [];
  try { windows = findPromos(cues, chapters); } catch { /* nothing to suggest */ }
  if (captions || windows.length) {
    const where = windows.map((w) => `${Math.round(w.start)}s-${Math.round(w.end)}s (${w.why.slice(0, 3).join(', ')})`).join('; ');
    addLog({
      kind: 'note', tabId, url,
      detail: windows.length
        ? `${videoId} has a promo at ${where}`
        : `read ${cues.length} caption lines${chapters.length ? ` and ${chapters.length} chapters` : ''} of ${videoId}: nothing sounds like a promo`,
    });
  }
  void browser.tabs.sendMessage(tabId, { type: 'yt:promos', videoId, windows, captions }, { frameId: 0 }).catch(() => {});
}

// ---------------------------------------------------------------------------
// SponsorBlock
// ---------------------------------------------------------------------------
export interface Segment { start: number; end: number; category: string; action: string; uuid: string }
const sbCache = new Map<string, { at: number; segs: Segment[] }>();

async function sha256hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sponsorSegments(videoId: string): Promise<Segment[]> {
  const s = settings();
  if (!s.youtube.sponsorBlock || !/^[\w-]{11}$/.test(videoId)) return [];
  // Community lookups wait for your yes (Firefox's data-consent prompt); your own marks don't.
  if (!sbConsent()) return mergeLocal(videoId, []);
  const cats = s.youtube.sbCategories;
  const key = `${videoId}|${cats.join(',')}`;
  const hit = sbCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60_000) return mergeLocal(videoId, hit.segs);
  const prefix = (await sha256hex(videoId)).slice(0, 4);
  const url = `https://sponsor.ajay.app/api/skipSegments/${prefix}?categories=${encodeURIComponent(JSON.stringify(cats))}&actionTypes=${encodeURIComponent('["skip","mute"]')}`;
  let segs: Segment[] = [];
  try {
    const res = await fetch(url, { credentials: 'omit', cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { videoID: string; segments: { category: string; actionType: string; segment: [number, number]; UUID: string }[] }[];
      const mine = data.find((v) => v.videoID === videoId);
      segs = (mine?.segments || [])
        .map((x) => ({ start: x.segment[0], end: x.segment[1], category: x.category, action: x.actionType, uuid: x.UUID }))
        .filter((x) => x.end - x.start >= 0.5)
        .sort((a, b) => a.start - b.start);
    }
  } catch { /* offline: no segments */ }
  if (sbCache.size > 300) sbCache.clear();
  sbCache.set(key, { at: Date.now(), segs });
  return mergeLocal(videoId, segs);
}

// ---------------------------------------------------------------------------
// Segments you marked yourself: kept in this browser, always skipped, and
// shared with SponsorBlock only when you press "Share".
// ---------------------------------------------------------------------------
export interface LocalSegment extends Segment { at: number; shared?: boolean }
type LocalStore = Record<string, LocalSegment[]>;
let localCache: LocalStore | null = null;

async function loadLocal(): Promise<LocalStore> {
  if (!localCache) {
    const { sbLocal } = await browser.storage.local.get('sbLocal');
    localCache = (sbLocal && typeof sbLocal === 'object' ? sbLocal : {}) as LocalStore;
  }
  return localCache;
}
async function saveLocal(): Promise<void> {
  if (localCache) await browser.storage.local.set({ sbLocal: localCache });
}

async function mergeLocal(videoId: string, remote: Segment[]): Promise<Segment[]> {
  const mine = (await loadLocal())[videoId] || [];
  if (!mine.length) return remote;
  // Yours win where they overlap a community segment of the same kind.
  const kept = remote.filter((r) => !mine.some((m) => m.category === r.category && m.start < r.end && r.start < m.end));
  return [...kept, ...mine].sort((a, b) => a.start - b.start);
}

export async function markSegment(videoId: string, start: number, end: number, category: string): Promise<LocalSegment | null> {
  if (!/^[\w-]{11}$/.test(videoId) || !(end - start >= 1)) return null;
  const store = await loadLocal();
  const seg: LocalSegment = { start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10, category, action: 'skip', uuid: `local-${Date.now().toString(36)}`, at: Date.now() };
  (store[videoId] ||= []).push(seg);
  await saveLocal();
  addLog({ kind: 'note', tabId: -1, detail: `you marked ${category} ${seg.start}s-${seg.end}s in ${videoId}; it will be skipped from now on` });
  return seg;
}

export async function deleteLocalSegment(videoId: string, uuid: string): Promise<boolean> {
  const store = await loadLocal();
  const before = store[videoId]?.length || 0;
  store[videoId] = (store[videoId] || []).filter((s) => s.uuid !== uuid);
  if (!store[videoId].length) delete store[videoId];
  await saveLocal();
  return (store[videoId]?.length || 0) < before;
}

export async function listLocalSegments(): Promise<LocalStore> {
  return { ...(await loadLocal()) };
}

/** Adds marks brought over from another device; returns how many were new. */
export async function importMarks(theirs: Marks): Promise<number> {
  const { merged, added } = mergeMarks(await loadLocal(), theirs);
  if (added || Object.keys(theirs).length) { localCache = merged as LocalStore; await saveLocal(); }
  return added;
}

/** Random, anonymous submitter id, made once (SponsorBlock needs one; no account). */
async function sbUserId(): Promise<string> {
  const { sbUserId: existing } = await browser.storage.local.get('sbUserId');
  if (typeof existing === 'string' && existing.length >= 36) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const id = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  await browser.storage.local.set({ sbUserId: id });
  return id;
}

/** Sends one of your segments to SponsorBlock's public database. */
export async function shareSegment(videoId: string, uuid: string): Promise<{ ok: boolean; message: string }> {
  const store = await loadLocal();
  const seg = store[videoId]?.find((s) => s.uuid === uuid);
  if (!seg) return { ok: false, message: 'That segment is gone.' };
  if (seg.shared) return { ok: true, message: 'Already shared.' };
  try {
    const res = await fetch('https://sponsor.ajay.app/api/skipSegments', {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        videoID: videoId,
        userID: await sbUserId(),
        userAgent: `GetReckedAds/${browser.runtime.getManifest().version}`,
        segments: [{ segment: [seg.start, seg.end], category: seg.category, actionType: 'skip' }],
      }),
    });
    if (res.ok) {
      seg.shared = true;
      await saveLocal();
      return { ok: true, message: 'Shared with SponsorBlock. Thanks!' };
    }
    const why = res.status === 409 ? 'SponsorBlock already has this segment.' : res.status === 429 ? 'SponsorBlock says: too many submissions, try later.' : `SponsorBlock refused it (${res.status}): ${(await res.text()).slice(0, 120)}`;
    if (res.status === 409) { seg.shared = true; await saveLocal(); }
    return { ok: res.status === 409, message: why };
  } catch (e) {
    return { ok: false, message: `Couldn't reach SponsorBlock: ${(e as Error).message}` };
  }
}

export function noteSponsorSkip(tabId: number, seg: Segment, videoId: string, source?: string): void {
  stats.sponsorSeconds += Math.max(0, seg.end - seg.start);
  stats.dirty = true;
  if (tabId >= 0) tabState(tabId).sponsor++;
  addLog({ kind: 'sponsor', tabId, detail: `skipped ${seg.category} ${seg.start.toFixed(1)}s-${seg.end.toFixed(1)}s in ${videoId}${source === 'captions' ? ' (found in the captions)' : ''}` });
}
