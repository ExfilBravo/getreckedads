// Copy your setup to another device without any account: settings (only what
// differs from the defaults) plus the YouTube parts you marked, compressed into
// a short code. The code travels in a link's #fragment, which browsers never
// send to a server, or gets pasted by hand.
//
// Firefox Sync can't do this job: Firefox for Android never syncs add-on
// storage (Mozilla bug 1625257).
import { defaultSettings, normalizeSettings, type Settings } from './settings';

export const TRANSFER_PAGE = 'https://exfilbravo.github.io/getreckedads-updates/sync.html';
const PREFIX = 'gr1.';
const MAX_CODE = 200_000;
const MAX_JSON = 1_000_000;

export interface Mark { start: number; end: number; category: string; action: string; uuid: string; at: number; shared?: boolean }
export type Marks = Record<string, Mark[]>;
export interface TransferPayload { v: 1; at: number; from: string; settings: unknown; marks: Marks }

// --- settings diff ----------------------------------------------------------
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** Only the parts of `s` that differ from `base` (objects recurse; arrays/scalars whole). */
export function diffFrom(s: unknown, base: unknown): unknown {
  if (isObj(s) && isObj(base)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(s)) {
      if (!(k in base)) { out[k] = s[k]; continue; }
      const d = diffFrom(s[k], base[k]);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return JSON.stringify(s) === JSON.stringify(base) ? undefined : s;
}

function overlay(base: unknown, diff: unknown): unknown {
  if (isObj(base) && isObj(diff)) {
    const out: Record<string, unknown> = { ...base };
    for (const k of Object.keys(diff)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = overlay(base[k], diff[k]);
    }
    return out;
  }
  return diff === undefined ? base : diff;
}

/** The other device's full settings, rebuilt from its diff. */
export function incomingSettings(diff: unknown): Settings {
  return normalizeSettings(overlay(defaultSettings(), diff));
}

/**
 * Merge the other device's setup into yours: its switches win, and lists of
 * things (site rules, My filters lines, your own lists, AI-off sites) are
 * combined so nothing you have here is lost.
 */
export function mergeSettings(mine: Settings, theirs: Settings): Settings {
  const out: Settings = JSON.parse(JSON.stringify(theirs));
  out.sites = { ...mine.sites, ...theirs.sites };
  const lines = mine.myFilters.split('\n');
  const have = new Set(lines.map((l) => l.trim()));
  const extra = theirs.myFilters.split('\n').filter((l) => l.trim() && !have.has(l.trim()));
  out.myFilters = [...lines, ...extra].join('\n').replace(/^\n+/, '');
  const urls = new Set(theirs.customLists.map((c) => c.url));
  out.customLists = [...theirs.customLists, ...mine.customLists.filter((c) => !urls.has(c.url))];
  out.ai.offSites = [...new Set([...mine.ai.offSites, ...theirs.ai.offSites])];
  return out;
}

/** Marks from both devices; the same part (same uuid) appears once. */
export function mergeMarks(mine: Marks, theirs: Marks): { merged: Marks; added: number } {
  const merged: Marks = JSON.parse(JSON.stringify(mine));
  let added = 0;
  for (const [vid, segs] of Object.entries(theirs)) {
    if (!/^[\w-]{11}$/.test(vid) || !Array.isArray(segs)) continue;
    const list = (merged[vid] ||= []);
    for (const g of segs) {
      if (!g || typeof g.start !== 'number' || typeof g.end !== 'number' || typeof g.category !== 'string' || !(g.end > g.start)) continue;
      const same = list.find((m) => m.uuid === g.uuid || (m.category === g.category && Math.abs(m.start - g.start) < 1 && Math.abs(m.end - g.end) < 1));
      if (same) { if (g.shared) same.shared = true; continue; }
      list.push({ start: g.start, end: g.end, category: g.category, action: 'skip', uuid: String(g.uuid || `local-${Date.now().toString(36)}`), at: Number(g.at) || Date.now(), ...(g.shared ? { shared: true } : {}) });
      added++;
    }
    if (!list.length) delete merged[vid];
  }
  return { merged, added };
}

// --- encoding ---------------------------------------------------------------
function toB64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { void reader.cancel(); throw new Error('too big'); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}

export async function encodeTransfer(p: TransferPayload): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(p));
  return PREFIX + toB64url(await pipe(raw, new CompressionStream('deflate-raw')));
}

/** Pulls a code out of whatever was pasted or opened (bare code, or a link with it after #). */
export function findCode(text: string): string | null {
  const m = /gr1\.[A-Za-z0-9_-]+/.exec(text || '');
  return m && m[0].length <= MAX_CODE ? m[0] : null;
}

export async function decodeTransfer(code: string): Promise<TransferPayload | null> {
  try {
    if (!code.startsWith(PREFIX) || code.length > MAX_CODE) return null;
    const json = new TextDecoder().decode(await pipe(fromB64url(code.slice(PREFIX.length)), new DecompressionStream('deflate-raw'), MAX_JSON));
    const p = JSON.parse(json) as TransferPayload;
    if (!p || p.v !== 1 || !isObj(p.marks ?? {})) return null;
    return { v: 1, at: Number(p.at) || 0, from: String(p.from || 'another device').slice(0, 40), settings: p.settings, marks: (p.marks || {}) as Marks };
  } catch { return null; }
}

export function transferLink(code: string): string { return `${TRANSFER_PAGE}#${code}`; }
