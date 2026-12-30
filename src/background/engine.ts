// Owns the filter engine: loads the fastest valid copy at startup, keeps
// filter lists fresh, rebuilds off the main thread, and layers "My filters"
// on top without a rebuild.
import { FiltersEngine, parseFilters, type NetworkFilter, type CosmeticFilter } from '@ghostery/adblocker';
import { tidyListText } from '../shared/listtext';
import { COMPILER_VERSION, ENGINE_CONFIG, firefoxEnv, listForFilter, type CompileResult, type ListSource } from './compile';
import { idbGet, idbSet } from './store';
import { CATALOG, type ListInfo, type Settings } from '../shared/settings';
import { settings, onSettings } from './settings-store';
import { setListPopupRules, setMyPopupRules } from './popups';
import { popupFilterText } from '../shared/popups';

export interface ListStatus {
  id: string;
  fetchedAt?: number;
  checkedAt?: number;
  size?: number;
  error?: string;
  network?: number;
  cosmetic?: number;
}
interface StoredList { text: string; etag?: string; lastModified?: string; fetchedAt: number; checkedAt: number }
interface CachedEngine { compiler?: number; key: string; bytes: Uint8Array; attr: Uint8Array; builtAt: number; counts: CompileResult['counts']; popup?: string }

export type EngineSource = 'none' | 'bundled' | 'cache' | 'rebuilt';

let engine: FiltersEngine | null = null;
let attribution: CompileResult['attribution'] | null = null;
let customIds: { network: number[]; cosmetic: number[] } = { network: [], cosmetic: [] };
let customTextApplied = '';
const listStatus = new Map<string, ListStatus>();
export const engineInfo = {
  source: 'none' as EngineSource,
  builtAt: 0,
  loadMs: 0,
  updating: false,
  lastUpdate: 0,
  lastError: '',
  counts: {} as CompileResult['counts'],
};
const changeListeners = new Set<() => void>();
let resolveReady!: () => void;
export const engineReady: Promise<void> = new Promise((r) => { resolveReady = r; });

export function getEngine(): FiltersEngine | null { return engine; }
export function onEngineChange(fn: () => void): void { changeListeners.add(fn); }
export function getListStatus(): ListStatus[] { return [...listStatus.values()]; }

export function enabledLists(s: Settings): ListInfo[] {
  const builtIn = CATALOG.filter((l) => s.lists[l.id]);
  const custom: ListInfo[] = s.customLists.filter((c) => c.enabled)
    .map((c) => ({ id: c.id, title: c.title, url: c.url, group: 'custom', trusted: false, default: false }));
  return [...builtIn, ...custom];
}

function listKey(s: Settings): string {
  return enabledLists(s).map((l) => `${l.id}=${l.url}`).sort().join('|');
}

function defaultKey(): string {
  return CATALOG.filter((l) => l.default).map((l) => `${l.id}=${l.url}`).sort().join('|');
}

function decodeAttribution(buf: Uint8Array, listIds: string[]): CompileResult['attribution'] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = dv.getUint32(0, true);
  const ids = new Uint32Array(buf.slice(4, 4 + n * 4).buffer);
  const lists = buf.slice(4 + n * 4, 4 + n * 5);
  return { ids, lists, listIds };
}

function encodeAttribution(a: CompileResult['attribution']): Uint8Array {
  const out = new Uint8Array(4 + a.ids.byteLength + a.lists.byteLength);
  new DataView(out.buffer).setUint32(0, a.ids.length, true);
  out.set(new Uint8Array(a.ids.buffer, a.ids.byteOffset, a.ids.byteLength), 4);
  out.set(a.lists, 4 + a.ids.byteLength);
  return out;
}

function install(e: FiltersEngine, attr: CompileResult['attribution'], source: EngineSource, builtAt: number, counts: CompileResult['counts'], popup: string): void {
  engine = e;
  setListPopupRules(popup);
  attribution = attr;
  customIds = { network: [], cosmetic: [] };
  customTextApplied = '';
  engineInfo.source = source;
  engineInfo.builtAt = builtAt;
  engineInfo.counts = counts;
  for (const [id, c] of Object.entries(counts)) {
    const st = listStatus.get(id) || { id };
    st.network = c.network;
    st.cosmetic = c.cosmetic;
    listStatus.set(id, st);
  }
  applyCustomFilters(settings().myFilters);
  for (const fn of changeListeners) fn();
}

/** "My filters" go straight into the live engine; no rebuild needed. */
export function applyCustomFilters(text: string): void {
  if (!engine || text === customTextApplied) return;
  const parsed = parseFilters(tidyListText(text, firefoxEnv()), ENGINE_CONFIG);
  const net = parsed.networkFilters as NetworkFilter[];
  const cos = parsed.cosmeticFilters as CosmeticFilter[];
  engine.update(
    {
      newNetworkFilters: net,
      newCosmeticFilters: cos,
      newPreprocessors: parsed.preprocessors,
      removedNetworkFilters: customIds.network,
      removedCosmeticFilters: customIds.cosmetic,
    },
    firefoxEnv() as never,
  );
  customIds = { network: net.map((f) => f.getId()), cosmetic: cos.map((f) => f.getId()) };
  customTextApplied = text;
  setMyPopupRules(popupFilterText(text));
  for (const fn of changeListeners) fn();
}

export function filterSource(id: number): string | undefined {
  if (customIds.network.includes(id) || customIds.cosmetic.includes(id)) return 'my-filters';
  return attribution ? listForFilter(attribution, id) : undefined;
}

async function loadBundled(): Promise<boolean> {
  const t0 = performance.now();
  const [bytes, attr, meta, popup] = await Promise.all([
    fetch(browser.runtime.getURL('snapshot/engine.bin')).then((r) => r.arrayBuffer()),
    fetch(browser.runtime.getURL('snapshot/attribution.bin')).then((r) => r.arrayBuffer()),
    fetch(browser.runtime.getURL('snapshot/snapshot.json')).then((r) => r.json()),
    fetch(browser.runtime.getURL('snapshot/popup.txt')).then((r) => r.text()).catch(() => ''),
  ]);
  const e = FiltersEngine.deserialize(new Uint8Array(bytes));
  install(e, decodeAttribution(new Uint8Array(attr), meta.listIds), 'bundled', Date.parse(meta.builtAt) || 0, meta.counts, popup);
  engineInfo.loadMs = Math.round(performance.now() - t0);
  return true;
}

/** An engine saved by an older version of the compiler may hold rules it read wrongly. */
let cacheOutdated = false;

async function loadCached(key: string): Promise<boolean> {
  const t0 = performance.now();
  const cached = await idbGet<CachedEngine>('engine');
  if (cached && cached.compiler !== COMPILER_VERSION) { cacheOutdated = true; return false; }
  // A cache from before pop-up rules existed is rebuilt once, so pop-ups get blocked too.
  if (!cached || cached.key !== key || typeof cached.popup !== 'string') return false;
  try {
    const e = FiltersEngine.deserialize(cached.bytes);
    const listIds = enabledLists(settings()).map((l) => l.id);
    const meta = await idbGet<{ listIds: string[] }>('engine-meta');
    install(e, decodeAttribution(cached.attr, meta?.listIds || listIds), 'cache', cached.builtAt, cached.counts, cached.popup || '');
    engineInfo.loadMs = Math.round(performance.now() - t0);
    return true;
  } catch (err) {
    // Engine format changed with an extension update: fall through to rebuild.
    console.warn('cached engine unusable', err);
    return false;
  }
}

export async function initEngine(): Promise<void> {
  for (const l of [...CATALOG, ...settings().customLists]) {
    const stored = await idbGet<StoredList>(`list:${l.id}`);
    listStatus.set(l.id, { id: l.id, fetchedAt: stored?.fetchedAt, checkedAt: stored?.checkedAt, size: stored?.text.length });
  }
  const key = listKey(settings());
  let ok = await loadCached(key);
  if (!ok && key === defaultKey()) ok = await loadBundled().catch((e) => { console.error(e); return false; });
  if (!ok) {
    // Non-default list set and no cache: start from the bundle so pages are
    // protected immediately, then rebuild with the chosen lists.
    await loadBundled().catch(() => {});
    void rebuild({ force: true });
  } else if (cacheOutdated) {
    // Running on the bundled lists: recompile the newer downloaded ones.
    void rebuild({ force: true });
  }
  resolveReady();
  onSettings((s, prev) => {
    if (s.myFilters !== prev.myFilters) applyCustomFilters(s.myFilters);
    if (listKey(s) !== listKey(prev)) void rebuild({ force: true });
  });
}

// ---------------------------------------------------------------------------
// Updating
// ---------------------------------------------------------------------------

async function fetchList(l: ListInfo, force: boolean): Promise<{ text: string; changed: boolean } | null> {
  const stored = await idbGet<StoredList>(`list:${l.id}`);
  const st = listStatus.get(l.id) || { id: l.id };
  const headers: Record<string, string> = {};
  if (stored && !force) {
    if (stored.etag) headers['if-none-match'] = stored.etag;
    if (stored.lastModified) headers['if-modified-since'] = stored.lastModified;
  }
  const urls = [l.url, ...(l.mirror ? [l.mirror] : [])];
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers, cache: 'no-store', credentials: 'omit' });
      if (res.status === 304 && stored) {
        stored.checkedAt = Date.now();
        await idbSet(`list:${l.id}`, stored);
        Object.assign(st, { checkedAt: stored.checkedAt, error: undefined });
        listStatus.set(l.id, st);
        return { text: stored.text, changed: false };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length < 32 || /^\s*<(!doctype|html)/i.test(text)) throw new Error('not a filter list');
      const rec: StoredList = {
        text,
        etag: res.headers.get('etag') || undefined,
        lastModified: res.headers.get('last-modified') || undefined,
        fetchedAt: Date.now(),
        checkedAt: Date.now(),
      };
      await idbSet(`list:${l.id}`, rec);
      Object.assign(st, { fetchedAt: rec.fetchedAt, checkedAt: rec.checkedAt, size: text.length, error: undefined });
      listStatus.set(l.id, st);
      return { text, changed: !stored || stored.text !== text };
    } catch (err) {
      st.error = String((err as Error).message || err);
    }
  }
  listStatus.set(l.id, st);
  // Network failed: keep using the last good copy rather than dropping the list.
  return stored ? { text: stored.text, changed: false } : null;
}

let worker: Worker | null = null;
function compileInWorker(sources: ListSource[], resourcesJson: string): Promise<{ bytes: Uint8Array; attr: CompileResult['attribution']; counts: CompileResult['counts']; popup: string; ms: number }> {
  if (!worker) worker = new Worker(browser.runtime.getURL('compiler.js'));
  const w = worker;
  return new Promise((resolve, reject) => {
    const id = Math.random().toString(36).slice(2);
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.id !== id) return;
      w.removeEventListener('message', onMsg);
      if (ev.data.error) reject(new Error(ev.data.error)); else resolve(ev.data.result);
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, sources, resourcesJson });
  });
}

/** The stored copy of a list, without touching the network (fetches only if there is none). */
async function storedList(l: ListInfo): Promise<{ text: string; changed: boolean } | null> {
  const stored = await idbGet<StoredList>(`list:${l.id}`);
  return stored ? { text: stored.text, changed: false } : fetchList(l, false);
}

let rebuilding: Promise<void> | null = null;
/** Re-check enabled lists (all, or just `only`); rebuild if any changed (or `force`). */
export function rebuild({ force = false, refetch = false, only }: { force?: boolean; refetch?: boolean; only?: Set<string> } = {}): Promise<void> {
  if (rebuilding) return rebuilding;
  rebuilding = (async () => {
    engineInfo.updating = true;
    engineInfo.lastError = '';
    try {
      const s = settings();
      const lists = enabledLists(s);
      const results = await Promise.all(lists.map((l) => (only && !only.has(l.id) ? storedList(l) : fetchList(l, refetch))));
      const anyChanged = results.some((r) => r?.changed);
      engineInfo.lastUpdate = Date.now();
      await browser.storage.local.set({ lastListCheck: engineInfo.lastUpdate });
      if (!anyChanged && !force) return;
      const sources: ListSource[] = [];
      lists.forEach((l, i) => {
        const r = results[i];
        if (r) sources.push({ id: l.id, text: r.text, trusted: l.trusted, format: l.format });
      });
      if (sources.length === 0) throw new Error('no filter lists could be downloaded');
      const resourcesJson = await fetch(browser.runtime.getURL('resources.json')).then((r) => r.text());
      const out = await compileInWorker(sources, resourcesJson);
      const e = FiltersEngine.deserialize(out.bytes);
      install(e, out.attr, 'rebuilt', Date.now(), out.counts, out.popup || '');
      await idbSet('engine', { compiler: COMPILER_VERSION, key: listKey(s), bytes: out.bytes, attr: encodeAttribution(out.attr), builtAt: Date.now(), counts: out.counts, popup: out.popup || '' } satisfies CachedEngine);
      await idbSet('engine-meta', { listIds: out.attr.listIds });
    } catch (err) {
      engineInfo.lastError = String((err as Error).message || err);
      console.error('list update failed', err);
    } finally {
      engineInfo.updating = false;
      rebuilding = null;
      for (const fn of changeListeners) fn();
    }
  })();
  return rebuilding;
}

/** How often a list is re-checked: quick-fix lists every 12 h, the rest per the setting. */
export function listEveryMs(l: ListInfo, s: Settings): number {
  return Math.min(l.everyHours ?? s.updateEveryHours, s.updateEveryHours) * 3600_000;
}

/** Runs hourly: re-checks only the lists whose own interval is up. */
export async function maybeScheduledUpdate(): Promise<void> {
  const s = settings();
  const now = Date.now();
  const due = enabledLists(s).filter((l) => now - (listStatus.get(l.id)?.checkedAt || 0) >= listEveryMs(l, s));
  if (due.length) await rebuild({ only: new Set(due.map((l) => l.id)) });
}
