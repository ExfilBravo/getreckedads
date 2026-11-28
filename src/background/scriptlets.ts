// Scriptlet injection that page CSP cannot block, and that is in place before
// the page's first script runs.
//
// For each hostname a page or frame navigates to, the background registers:
//  1. the static scriptlet files it needs, in the page's MAIN world
//     (scripting.registerContentScripts, files only, run at document_start);
//  2. a tiny isolated-world script carrying the arguments
//     (contentScripts.register, which accepts code).
// The two meet through a queue object on the page window (see build.mjs).
// Registration happens in onBeforeRequest, which waits for it, so the
// scripts are always registered before the document commits.
import { getEngine, onEngineChange } from './engine';
import { settings, siteMode, onSettings } from './settings-store';
import { addLog } from './tabs';

interface ScriptletIndex { [name: string]: { world: 'MAIN' | 'ISOLATED'; aliases: string[]; fn?: string } }
interface Reg { key: string; used: number; mainId?: string; dyn?: browser.contentScripts.RegisteredContentScript }

const MAX_REGS = 400;
const regs = new Map<string, Reg>();
let index: ScriptletIndex = {};
const aliasToName = new Map<string, string>();

export async function initScriptlets(): Promise<void> {
  index = await fetch(browser.runtime.getURL('scriptlets/index.json')).then((r) => r.json());
  for (const [name, info] of Object.entries(index)) {
    aliasToName.set(name, name);
    aliasToName.set(name.replace(/\.js$/, ''), name);
    for (const a of info.aliases) { aliasToName.set(a, name); aliasToName.set(a.replace(/\.js$/, ''), name); }
  }
  // Leftovers from a previous session would carry stale arguments.
  try {
    const old = await browser.scripting.getRegisteredContentScripts();
    const ids = old.map((o) => o.id).filter((id) => id.startsWith('sl-'));
    if (ids.length) await browser.scripting.unregisterContentScripts({ ids });
  } catch { /* nothing registered */ }
  onEngineChange(() => { void clearAll(); });
  onSettings((s, prev) => {
    if (s.scriptlets !== prev.scriptlets || s.enabled !== prev.enabled || JSON.stringify(s.sites) !== JSON.stringify(prev.sites) || JSON.stringify(s.scriptletSkip) !== JSON.stringify(prev.scriptletSkip)) void clearAll();
  });
}

async function unregister(host: string, r: Reg): Promise<void> {
  regs.delete(host);
  if (r.mainId) await browser.scripting.unregisterContentScripts({ ids: [r.mainId] }).catch(() => {});
  if (r.dyn) await r.dyn.unregister().catch(() => {});
}

async function clearAll(): Promise<void> {
  const all = [...regs.entries()];
  await Promise.all(all.map(([h, r]) => unregister(h, r)));
}

export interface ScriptletCall { name: string; args: string[] }

/**
 * Page fixes we deliberately don't run on a site.
 *
 * YouTube: uBO's quick-fixes pair an `rpnt` rule (trusted-replace-node-text)
 * that injects code into YouTube's startup script with seven
 * trusted-edit-inbound-object rules that complete it. The injected code wraps
 * Array.prototype.push, Promise.prototype.then (calling toString() on every
 * callback) and Map.prototype.has, re-queries the player's stats on every DOM
 * mutation, and disguises the client as "channel/inline". Here that made every
 * play/pause wait 300-450 ms, worst case seconds (tests/e2e/yt-lag-ab.mjs).
 * Skipping only the edits broke playback (the disguise is half-done), so both
 * go. Ads are still removed by our data-layer pruning (net + page) and the
 * remaining uBO fixes (tests/e2e/youtube.mjs).
 */
const YT_SKIP = ['trusted-edit-inbound-object.js', 'trusted-replace-node-text.js'];
const SITE_SKIP: Record<string, string[]> = {
  'www.youtube.com': YT_SKIP,
  'm.youtube.com': YT_SKIP,
};

export function scriptletsFor(hostname: string, domain: string): ScriptletCall[] {
  const engine = getEngine();
  if (!engine) return [];
  const { matches } = engine.matchCosmeticFilters({
    url: `https://${hostname}/`,
    hostname,
    domain,
    getRulesFromDOM: false,
    getRulesFromHostname: true,
    getInjectionRules: true,
    getExtendedRules: false,
  });
  const out: ScriptletCall[] = [];
  const seen = new Set<string>();
  const skip = new Set([...(settings().scriptletSkip || []), ...(SITE_SKIP[hostname] || [])]);
  for (const m of matches) {
    const f = m.filter;
    if (!f || m.exception || !f.isScriptInject()) continue;
    const parsed = f.parseScript();
    if (!parsed) continue;
    const name = aliasToName.get(parsed.name) || aliasToName.get(`${parsed.name}.js`);
    if (!name) continue;
    if (skip.has(name) || skip.has(name.replace(/[.]js$/, ''))) continue;
    const key = `${name}|${JSON.stringify(parsed.args)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, args: parsed.args });
  }
  return out;
}

function isolatedCode(calls: ScriptletCall[]): string {
  const main = calls.filter((c) => index[c.name]?.world === 'MAIN').map((c) => ({ n: c.name, a: c.args }));
  const iso = calls.filter((c) => index[c.name]?.world === 'ISOLATED');
  const parts: string[] = ['(function(){'];
  if (main.length) {
    parts.push(`try{var E=${JSON.stringify(main)};var w=window.wrappedJSObject,K='__grAdsQ',q=w[K];` +
      `if(q&&q.c){for(var i=0;i<E.length;i++)q.c.push(cloneInto(E[i],window));if(q.r)q.r();}` +
      `else{w[K]=cloneInto({f:{},c:E},window);}}catch(e){}`);
  }
  for (const c of iso) parts.push(`try{(${index[c.name].fn})(${JSON.stringify(c.args)});}catch(e){}`);
  parts.push('})();');
  return parts.join('\n');
}

/**
 * Make sure the right scriptlets are registered for `hostname`. Resolves
 * once registration is live; callers in onBeforeRequest wait on it.
 */
const inflight = new Map<string, Promise<void>>();
export function ensureScriptlets(hostname: string, domain: string, topHostname: string, tabId: number): Promise<void> {
  const prev = inflight.get(hostname) || Promise.resolve();
  const next = prev.then(() => ensureOnce(hostname, domain, topHostname, tabId)).finally(() => {
    if (inflight.get(hostname) === next) inflight.delete(hostname);
  });
  inflight.set(hostname, next);
  return next;
}

async function ensureOnce(hostname: string, domain: string, topHostname: string, tabId: number): Promise<void> {
  if (!hostname) return;
  const s = settings();
  const wanted = s.scriptlets && siteMode(topHostname) === 'on' && siteMode(hostname) === 'on';
  const calls = wanted ? scriptletsFor(hostname, domain) : [];
  const key = JSON.stringify(calls);
  const existing = regs.get(hostname);
  if (existing && existing.key === key) {
    existing.used = Date.now();
    return;
  }
  if (existing) await unregister(hostname, existing);
  if (calls.length === 0) return;

  const matches = [`*://${hostname}/*`];
  const reg: Reg = { key, used: Date.now() };
  const mainFiles = [...new Set(calls.filter((c) => index[c.name]?.world === 'MAIN').map((c) => `scriptlets/${c.name}`))];
  try {
    if (mainFiles.length) {
      reg.mainId = `sl-${hostname}`;
      await browser.scripting.registerContentScripts([{
        id: reg.mainId,
        matches,
        js: mainFiles,
        runAt: 'document_start',
        allFrames: true,
        world: 'MAIN',
        persistAcrossSessions: false,
      } as browser.scripting.RegisteredContentScript]);
    }
    reg.dyn = await browser.contentScripts.register({
      matches,
      js: [{ code: isolatedCode(calls) }],
      runAt: 'document_start',
      allFrames: true,
    });
    regs.set(hostname, reg);
    addLog({ kind: 'note', tabId, detail: `page fixes ready for ${hostname}: ${calls.map((c) => c.name.replace(/\.js$/, '')).join(', ')}` });
  } catch (err) {
    console.warn('scriptlet registration failed', hostname, err);
    await unregister(hostname, reg);
  }
  if (regs.size > MAX_REGS) {
    const oldest = [...regs.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, regs.size - MAX_REGS);
    for (const [h, r] of oldest) void unregister(h, r);
  }
}
