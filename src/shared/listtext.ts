// Tidies a filter list before the engine reads it. Two things the engine gets
// wrong once it merges rules for speed took whole sites down (2026-12-29):
//
// - Rules in a `!#if` section that doesn't apply to us are only marked to be
//   skipped, and merging loses the mark. So those sections are cut out here.
// - An option whose value is a regex (`ipaddress=/^1\.2$/`, `header=x:/…$/`)
//   hides the "$" that starts the options, so `/ads/$script,to=com|de|in,…$/`
//   is read as one long address pattern, where "|" means "or": it then blocks
//   every address containing "de". The engine can't use such rules, so they go.
import { evaluatePreprocessor } from '@ghostery/adblocker';

const OPTION = /\$~?(?:script|xhr|xmlhttprequest|3p|1p|third-party|first-party|strict1p|strict3p|document|doc|subdocument|frame|image|stylesheet|css|font|media|object|other|ping|beacon|websocket|popup|popunder|all|match-case|important|badfilter|domain|from|to|denyallow|method|header|requestheader|responseheader|ipaddress|removeparam|queryprune|redirect|redirect-rule|rewrite|csp|permissions|replace|uritransform|urltransform|urlskip|reason|inline-script|inline-font|cname|generichide|ghide|elemhide|ehide|specifichide|shide|genericblock|empty|mp4)(?=[=,]|$)/;

/** Would the engine read this network rule's options as part of its address pattern? */
export function optionsMisread(line: string): boolean {
  let i = line.lastIndexOf('$');
  while (i > 0 && line[i - 1] === '\\') i = line.lastIndexOf('$', i - 1);
  if (i < 0 || line[i + 1] !== '/') return false; // the engine finds the options (or there are none)
  return OPTION.test(line);
}

export function tidyListText(text: string, env: Map<string, boolean>): string {
  const out: string[] = [];
  const open: boolean[] = []; // one entry per !#if we are inside: does it apply?
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('!#')) {
      if (line.startsWith('!#if ')) { open.push(evaluatePreprocessor(line.slice(5).replace(/\s+/g, ''), env as never)); continue; }
      if (line.startsWith('!#else')) { if (open.length) open.push(!open.pop()); continue; }
      if (line.startsWith('!#endif')) { open.pop(); continue; }
    }
    if (open.includes(false)) continue;
    if (line.includes('$/') && !/#[@?$%]*#/.test(line) && line[0] !== '!' && optionsMisread(line)) continue;
    out.push(raw);
  }
  return out.join('\n');
}
