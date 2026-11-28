// Element hiding. Hostname-specific and base styles are pushed as soon as a
// frame commits; class/id-based generic rules follow the content script's
// reports about what is actually in the DOM. All CSS goes in as a *user*
// stylesheet, which outranks even `!important` rules the page sets inline.
import { getDomain } from 'tldts-experimental';
import { getEngine } from './engine';
import { settings, siteMode } from './settings-store';

function parts(url: string): { hostname: string; domain: string } | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return { hostname: u.hostname, domain: getDomain(u.hostname) || u.hostname };
  } catch { return null; }
}

async function insert(tabId: number, frameId: number, code: string): Promise<void> {
  if (!code) return;
  await browser.tabs.insertCSS(tabId, { code, cssOrigin: 'user', frameId, runAt: 'document_start', matchAboutBlank: true }).catch(() => {});
}

export function cosmeticsAllowed(topHost: string, frameHost: string): boolean {
  return settings().cosmetic && siteMode(topHost) === 'on' && siteMode(frameHost) === 'on';
}

async function topHostOf(tabId: number, frameId: number, url: string): Promise<string> {
  if (frameId === 0) return parts(url)?.hostname || '';
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  return tab?.url ? parts(tab.url)?.hostname || '' : '';
}

export function initCosmetics(): void {
  browser.webNavigation.onCommitted.addListener(async (d) => {
    const engine = getEngine();
    const p = parts(d.url);
    if (!engine || !p) return;
    const top = await topHostOf(d.tabId, d.frameId, d.url);
    if (!cosmeticsAllowed(top, p.hostname)) return;
    const { styles } = engine.getCosmeticsFilters({
      url: d.url, hostname: p.hostname, domain: p.domain,
      getBaseRules: true, getInjectionRules: false, getExtendedRules: false,
      getRulesFromHostname: true, getRulesFromDOM: false,
    });
    await insert(d.tabId, d.frameId, styles);
  });
}

/** content script: lifecycle start. Returns procedural (extended) selectors. */
export async function onContentStart(sender: browser.runtime.MessageSender, url: string): Promise<unknown[]> {
  const engine = getEngine();
  const p = parts(url);
  if (!engine || !p || sender.tab?.id === undefined) return [];
  const top = await topHostOf(sender.tab.id, sender.frameId || 0, sender.tab.url || url);
  if (!cosmeticsAllowed(top, p.hostname)) return [];
  const { extended, styles } = engine.getCosmeticsFilters({
    url, hostname: p.hostname, domain: p.domain,
    getBaseRules: false, getInjectionRules: false, getExtendedRules: true,
    getRulesFromHostname: true, getRulesFromDOM: false,
  });
  // Extended rules hide by tagging elements with an attribute; the matching
  // [attr] { display: none } rules ride along in `styles`.
  if (extended.length) await insert(sender.tab.id, sender.frameId || 0, styles);
  return extended;
}

/** content script: new classes / ids / hrefs seen in the DOM. */
export async function onContentDom(sender: browser.runtime.MessageSender, url: string, f: { classes: string[]; ids: string[]; hrefs: string[] }): Promise<void> {
  const engine = getEngine();
  const p = parts(url);
  if (!engine || !p || sender.tab?.id === undefined) return;
  const top = await topHostOf(sender.tab.id, sender.frameId || 0, sender.tab.url || url);
  if (!cosmeticsAllowed(top, p.hostname)) return;
  const { styles } = engine.getCosmeticsFilters({
    url, hostname: p.hostname, domain: p.domain,
    classes: f.classes, ids: f.ids, hrefs: f.hrefs,
    getBaseRules: false, getInjectionRules: false, getExtendedRules: false,
    getRulesFromHostname: false, getRulesFromDOM: true,
  });
  await insert(sender.tab.id, sender.frameId || 0, styles);
}

/** Immediately hide something the user just picked, without a reload. */
export async function hideNow(tabId: number, selector: string): Promise<void> {
  await browser.tabs.insertCSS(tabId, { code: `${selector} { display: none !important; }`, cssOrigin: 'user', allFrames: false }).catch(() => {});
}
