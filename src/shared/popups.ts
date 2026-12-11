// Pop-up rules. Filter lists mark ad pop-ups / pop-unders with the `$popup`
// option (EasyList alone has ~3,000). Ghostery's engine drops that option, so
// these rules are pulled out here and rewritten for a small second engine:
// `$popup` becomes `$subdocument`, and a pop-up's URL is matched as if the
// page that opened it had loaded it in a frame. That keeps `third-party`,
// `domain=` and exceptions meaning what the list authors intended.

// Request-type options to drop: in the pop-up engine only the pop-up matters.
const TYPES = new Set([
  'script', 'image', 'stylesheet', 'css', 'object', 'xmlhttprequest', 'xhr', 'subdocument', 'frame',
  'ping', 'websocket', 'webrtc', 'document', 'doc', 'font', 'media', 'other', 'beacon', 'object-subrequest',
  'genericblock', 'generichide', 'elemhide', 'ehide', 'ghide', 'shide', 'specifichide', 'inline-script', 'inline-font', 'all',
]);
// Options that make a line something other than a plain block/allow rule.
const NOT_BLOCKING = /^(redirect|redirect-rule|rewrite|csp|removeparam|queryprune|replace|permissions|header|urltransform|uritransform|empty|mp4|cname)(=|$)/;

/** The `$popup` rules in one list, rewritten for the pop-up engine (one per line). */
export function popupFilterText(text: string): string {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '!' || line[0] === '[' || !line.includes('popup')) continue;
    if (/#[@?$%]?#|#\+js|##/.test(line)) continue; // cosmetic rules
    const i = line.lastIndexOf('$');
    if (i <= 0) continue;
    // A regex rule (/…/) whose "$" is inside the regex has no options.
    if (line[0] === '/' && i < line.lastIndexOf('/')) continue;
    const pattern = line.slice(0, i);
    const opts = line.slice(i + 1).split(',').map((o) => o.trim()).filter(Boolean);
    if (!opts.includes('popup')) continue;
    if (opts.some((o) => NOT_BLOCKING.test(o.replace(/^~/, '')))) continue;
    const kept = opts.filter((o) => {
      const k = o.replace(/^~/, '').split('=')[0];
      return k !== 'popup' && k !== 'popunder' && !TYPES.has(k);
    });
    out.push(`${pattern}$${['subdocument', ...kept].join(',')}`);
  }
  return out.join('\n');
}

/**
 * A rule that names a whole site, optionally only as a third party
 * (`||ads.example^`, `||sjv.io^$third-party`): uBlock applies those to pop-ups too.
 */
export function isPureHostnameRule(filterText: string): boolean {
  return /^\|\|[a-z0-9.-]+\^?(\$(third-party|3p|~first-party|~1p))?$/i.test(filterText);
}
