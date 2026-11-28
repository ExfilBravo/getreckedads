// Node: an ads-only engine used to LABEL training data (cookie/annoyance lists
// are left out so the model learns ads, not banners).
import fs from 'node:fs';
import path from 'node:path';
import { compile } from '../../src/background/compile';

export function labelEngine(root: string) {
  const ids = ['ubo-filters', 'easylist', 'ubo-quick-fixes'];
  const sources = ids.map((id) => ({ id, trusted: id.startsWith('ubo'), text: fs.readFileSync(path.join(root, 'assets/lists', `${id}.txt`), 'utf8') }));
  return compile(sources, fs.readFileSync(path.join(root, 'assets/resources.json'), 'utf8')).engine;
}

/** Selectors from a stylesheet like "a,\nb { display: none !important; }". */
export function selectorsFromCss(css: string): string[] {
  const out: string[] = [];
  for (const block of css.split('}')) {
    const head = block.split('{')[0];
    if (!head || !block.includes('{')) continue;
    for (const s of head.split(/,\n/)) {
      const t = s.trim();
      if (t) out.push(t);
    }
  }
  return out;
}
