// Link hygiene: tracking-parameter stripping, redirect-wrapper unwrapping,
// referrer trimming and CNAME uncloaking. Shared with the content script
// (cleanUrl / unwrapUrl run there too, so copied links come out clean).
import { getDomain } from 'tldts-experimental';

export { cleanUrl, unwrapUrl } from '../shared/links';

/** Cross-site referrers are cut to the origin, whatever the page asked for. */
export function trimmedReferer(referer: string, requestUrl: string): string | null {
  let r: URL, t: URL;
  try { r = new URL(referer); t = new URL(requestUrl); } catch { return null; }
  if (r.pathname === '/' && !r.search) return null;
  const rd = getDomain(r.hostname) || r.hostname;
  const td = getDomain(t.hostname) || t.hostname;
  if (rd === td) return null;
  return `${r.origin}/`;
}

// ---------------------------------------------------------------------------
// CNAME uncloaking: trackers hidden as a first-party subdomain
// (metrics.example.com -> example.com.tracker-cdn.net).
// ---------------------------------------------------------------------------
const cnameCache = new Map<string, { cname: string | null; at: number }>();
const CNAME_TTL = 3600_000;

export function cachedCname(hostname: string): string | null | undefined {
  const c = cnameCache.get(hostname);
  if (!c) return undefined;
  if (Date.now() - c.at > CNAME_TTL) { cnameCache.delete(hostname); return undefined; }
  return c.cname;
}

export async function resolveCname(hostname: string): Promise<string | null> {
  const hit = cachedCname(hostname);
  if (hit !== undefined) return hit;
  let cname: string | null = null;
  try {
    if (!browser.dns?.resolve) return null; // not available on Firefox for Android
    const rec = await browser.dns.resolve(hostname, ['canonical_name']);
    const c = (rec.canonicalName || '').replace(/\.$/, '');
    if (c && c !== hostname && (getDomain(c) || c) !== (getDomain(hostname) || hostname)) cname = c;
  } catch { /* NXDOMAIN, offline: treat as no cname */ }
  if (cnameCache.size > 4000) cnameCache.clear();
  cnameCache.set(hostname, { cname, at: Date.now() });
  return cname;
}

export function isIp(host: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || host.startsWith('[');
}
