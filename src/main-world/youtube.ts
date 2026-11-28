// Runs in YouTube's own page context before any of its scripts. The first
// page of a watch/feed load arrives inline in the HTML (not via the network
// hook), so trap the globals it is assigned to and prune them on the way in.
import { prune } from '../shared/ytprune';

(() => {
  const g = window as unknown as Record<string, unknown>;
  const trap = (name: string) => {
    let value: unknown = g[name];
    if (value && typeof value === 'object') prune(value);
    try {
      Object.defineProperty(g, name, {
        configurable: true,
        enumerable: true,
        get: () => value,
        set: (v) => {
          if (v && typeof v === 'object') {
            try { prune(v); } catch { /* never break the page */ }
          }
          value = v;
        },
      });
    } catch { /* already locked by someone else */ }
  };
  trap('ytInitialPlayerResponse');
  trap('ytInitialData');
  trap('ytInitialReelWatchSequenceResponse');

  // Belt and braces for API responses (the network-level filter is primary):
  // Response.json() on InnerTube endpoints.
  const API = /\/youtubei\/v1\/(player|next|browse|search|get_watch|reel\/)/;
  const origJson = Response.prototype.json;
  const patched = function (this: Response) {
    const p = origJson.call(this);
    if (!API.test(this.url)) return p;
    return p.then((data: unknown) => { try { prune(data); } catch { /* ignore */ } return data; });
  };
  try {
    Object.defineProperty(patched, 'name', { value: 'json' });
    Object.defineProperty(patched, 'toString', { value: () => origJson.toString() });
    Response.prototype.json = patched as typeof origJson;
  } catch { /* ignore */ }
})();
