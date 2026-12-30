// Turns filter-list text into a ready engine. Runs in the background page at
// runtime (after list updates) and in Node at build time (bundled snapshot).
import {
  FiltersEngine,
  parseFilters,
  Resources,
  type CosmeticFilter,
  type NetworkFilter,
  type Preprocessor,
} from '@ghostery/adblocker';
import { popupFilterText } from '../shared/popups';
import { tidyListText } from '../shared/listtext';

/** Raise when compiling changes, so engines saved by an older version are rebuilt. */
export const COMPILER_VERSION = 2;

export const ENGINE_CONFIG = {
  debug: false,
  enableCompression: false,
  enableHtmlFiltering: true,
  enableInMemoryCache: true,
  enableMutationObserver: true,
  enableOptimizations: true,
  enablePushInjectionsOnNavigationEvents: false,
  guessRequestTypeFromUrl: false,
  integrityCheck: true,
  loadCSPFilters: true,
  loadCosmeticFilters: true,
  loadExceptionFilters: true,
  loadExtendedSelectors: true,
  loadGenericCosmeticsFilters: true,
  loadNetworkFilters: true,
  loadPreprocessors: true,
};

/** Preprocessor bindings (`!#if env_firefox` ...) for desktop Firefox. */
export function firefoxEnv(): Map<string, boolean> {
  return new Map<string, boolean>([
    ['env_firefox', true],
    ['cap_html_filtering', true],
    ['cap_user_stylesheet', true],
    ['env_chromium', false],
    ['env_edge', false],
    ['env_safari', false],
    ['env_mobile', false],
    ['env_mv3', false],
    ['ext_ubol', false],
    ['ext_ublock', false],
    ['ext_ghostery', false],
    ['ext_abp', false],
    ['adguard', false],
    ['cap_ipaddress', false],
    ['false', false],
  ]);
}

export interface ListSource {
  id: string;
  text: string;
  trusted: boolean;
  format?: 'abp' | 'domains';
}

export interface CompileResult {
  engine: FiltersEngine;
  /** Sorted filter ids and the index (into `listIds`) of the list each came from. */
  attribution: { ids: Uint32Array; lists: Uint8Array; listIds: string[] };
  counts: Record<string, { network: number; cosmetic: number; dropped: number }>;
  /** The lists' `$popup` rules, rewritten for the pop-up engine (see shared/popups.ts). */
  popup: string;
  ms: number;
}

/** Hosts / plain-domain lists become `||domain^` network filters. */
export function domainsToFilters(text: string): string {
  const out: string[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line[0] === '#' || line[0] === '!') continue;
    const parts = line.split(/\s+/);
    const host = parts.length > 1 && /^(0\.0\.0\.0|127\.0\.0\.1|::1?)$/.test(parts[0]) ? parts[1] : parts[0];
    if (!host || host === 'localhost' || host.includes('/')) continue;
    out.push(`||${host}^`);
  }
  return out.join('\n');
}

export function compile(sources: ListSource[], resourcesJson: string): CompileResult {
  const t0 = Date.now();
  const resources = Resources.parse(resourcesJson, { checksum: 'bundled' });
  const trustOnly = new Set<string>();
  for (const s of resources.scriptlets) {
    if (s.requiresTrust) {
      trustOnly.add(s.name);
      for (const a of s.aliases) trustOnly.add(a);
    }
  }
  const needsTrust = (f: CosmeticFilter): boolean => {
    if (!f.isScriptInject()) return false;
    const parsed = f.parseScript();
    if (!parsed) return false;
    const n = parsed.name.endsWith('.js') ? parsed.name : `${parsed.name}.js`;
    return trustOnly.has(n) || trustOnly.has(parsed.name) || parsed.name.startsWith('trusted-');
  };

  const network: NetworkFilter[] = [];
  const cosmetic: CosmeticFilter[] = [];
  const preprocessors: Preprocessor[] = [];
  const idList: number[] = [];
  const idSrc: number[] = [];
  const counts: CompileResult['counts'] = {};
  const listIds = sources.map((s) => s.id);
  const seen = new Set<number>();
  const popupLines: string[] = [];

  sources.forEach((src, idx) => {
    const text = src.format === 'domains' ? domainsToFilters(src.text) : tidyListText(src.text, firefoxEnv());
    const parsed = parseFilters(text, ENGINE_CONFIG);
    if (src.format !== 'domains') { const p = popupFilterText(text); if (p) popupLines.push(p); }
    let dropped = 0;
    const keepCos = src.trusted
      ? parsed.cosmeticFilters
      : parsed.cosmeticFilters.filter((f) => (needsTrust(f) ? (dropped++, false) : true));
    for (const f of parsed.networkFilters) {
      const id = f.getId();
      if (!seen.has(id)) { seen.add(id); idList.push(id); idSrc.push(idx); }
      network.push(f);
    }
    for (const f of keepCos) {
      const id = f.getId();
      if (!seen.has(id)) { seen.add(id); idList.push(id); idSrc.push(idx); }
      cosmetic.push(f);
    }
    preprocessors.push(...parsed.preprocessors);
    counts[src.id] = { network: parsed.networkFilters.length, cosmetic: keepCos.length, dropped };
  });

  const engine = new FiltersEngine({ config: ENGINE_CONFIG });
  engine.update(
    { newNetworkFilters: network, newCosmeticFilters: cosmetic, newPreprocessors: preprocessors },
    firefoxEnv() as never,
  );
  engine.resources = resources;

  // Sorted parallel arrays: binary-searchable, ~5 bytes per filter.
  const order = idList.map((_, i) => i).sort((a, b) => idList[a] - idList[b]);
  const ids = new Uint32Array(order.length);
  const lists = new Uint8Array(order.length);
  order.forEach((o, i) => { ids[i] = idList[o]; lists[i] = idSrc[o]; });

  return { engine, attribution: { ids, lists, listIds }, counts, popup: popupLines.join('\n'), ms: Date.now() - t0 };
}

export function listForFilter(attr: CompileResult['attribution'], id: number): string | undefined {
  let lo = 0;
  let hi = attr.ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = attr.ids[mid];
    if (v === id) return attr.listIds[attr.lists[mid]];
    if (v < id) lo = mid + 1; else hi = mid - 1;
  }
  return undefined;
}
