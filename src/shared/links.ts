// Tracking-parameter stripping and redirect-wrapper unwrapping. No imports:
// this runs in the content script too, so copied links come out clean.

const PARAM_PREFIXES = ['utm_', 'hsa_', '__hs', '_hsenc', 'mtm_', 'pk_', 'piwik_', 'oly_', 'vero_', 'mkt_', 'ns_', 'sc_', 'pd_rd_', 'pf_rd_', 'cvid', 'icid'];
const PARAM_EXACT = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid', 'igsh',
  'yclid', 'ymclid', 'twclid', 'ttclid', 'li_fat_id', '_openstat', 'mkt_tok', 'trk', 'trkcampaign', 's_cid',
  'rb_clickid', 'wickedid', 'epik', 'srsltid', '_gl', '_ke', 'ref_src', 'ref_url', 'cmpid', 'spm',
  'trackingid', 'refid', '_branch_match_id', '_branch_referrer', 'irclickid', 'ranmid', 'ransiteid',
]);
// Parameters only stripped on specific sites (elsewhere they can be meaningful).
const SITE_PARAMS: [RegExp, Set<string>][] = [
  [/(^|\.)youtube\.com$|^youtu\.be$/, new Set(['si', 'pp', 'feature'])],
  [/(^|\.)amazon\.[a-z.]+$/, new Set(['ref_', '_encoding', 'crid', 'sprefix', 'dib', 'dib_tag', 'qid', 'sr', 'psc', 'content-id', 'linkcode', 'th'])],
  [/(^|\.)(twitter|x)\.com$/, new Set(['s', 't'])],
  [/(^|\.)spotify\.com$/, new Set(['si'])],
  [/(^|\.)instagram\.com$/, new Set(['img_index'])],
  [/(^|\.)reddit\.com$/, new Set(['share_id', 'rdt'])],
  [/(^|\.)tiktok\.com$/, new Set(['_r', '_t', 'is_from_webapp', 'sender_device'])],
];

/** Returns the URL without tracking parameters, or null if nothing changed. */
export function cleanUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (!u.search || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
  const host = u.hostname;
  const site = SITE_PARAMS.find(([re]) => re.test(host))?.[1];
  // forEach, not keys(): DOM iterators are not iterable across the content-script
  // boundary in Firefox.
  const keys: string[] = [];
  u.searchParams.forEach((_v, k) => { keys.push(k); });
  let changed = false;
  for (const k of keys) {
    const lk = k.toLowerCase();
    if (PARAM_EXACT.has(lk) || PARAM_PREFIXES.some((p) => lk.startsWith(p)) || site?.has(lk)) {
      u.searchParams.delete(k);
      changed = true;
    }
  }
  if (!changed) return null;
  let out = u.toString();
  if (!u.search) out = out.replace(/\?(?=#|$)/, '');
  return out;
}

function httpUrl(s: string | null | undefined): string | null {
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch { return null; }
}

function b64url(s: string): string | null {
  try { return atob(s.replace(/-/g, '+').replace(/_/g, '/')); } catch { return null; }
}

/**
 * Returns the real destination of a known redirect wrapper, or null. Security
 * scanners (Outlook Safe Links, Proofpoint) are deliberately not unwrapped.
 */
export function unwrapUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const h = u.hostname;
  const p = u.searchParams;
  const path = u.pathname;
  if (/^(www\.)?google\.[a-z.]+$/.test(h) && path === '/url') return httpUrl(p.get('q') || p.get('url'));
  if (/^(l|lm)\.facebook\.com$|^l\.messenger\.com$/.test(h) && path === '/l.php') return httpUrl(p.get('u'));
  if (h === 'l.instagram.com') return httpUrl(p.get('u'));
  if (h === 'out.reddit.com') return httpUrl(p.get('url'));
  if (/(^|\.)youtube\.com$/.test(h) && path === '/redirect') return httpUrl(p.get('q'));
  if (h === 'steamcommunity.com' && path.startsWith('/linkfilter')) return httpUrl(p.get('u') || p.get('url'));
  if (h === 'disq.us' && path === '/url') return httpUrl((p.get('url') || '').replace(/:[\w-]+$/, ''));
  if (h === 't.umblr.com' && path === '/redirect') return httpUrl(p.get('z'));
  if (h === 'href.li') return httpUrl(decodeURIComponent(u.search.slice(1)));
  if (/(^|\.)linkedin\.com$/.test(h) && path === '/safety/go') return httpUrl(p.get('url'));
  if (h === 'slack-redir.net' && path === '/link') return httpUrl(p.get('url'));
  if (h === 'away.vk.com') return httpUrl(p.get('to'));
  if (h === 'outgoing.prod.mozaws.net') return httpUrl(decodeURIComponent(path.replace(/^\/v1\/[0-9a-f]+\//, '')));
  if (/(^|\.)bing\.com$/.test(h) && path === '/ck/a') {
    const enc = p.get('u');
    if (enc && enc.startsWith('a1')) return httpUrl(b64url(enc.slice(2)));
  }
  return null;
}
