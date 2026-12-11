// Pop-up and redirect blocking, the layer uBlock Origin has and Ghostery's
// engine lacks. Sites like torrent indexes hide an ad script that, on your
// first click anywhere, opens an ad tab (a "pop-under") or sends the page you're
// on to an ad. Filter lists name those ad destinations with `$popup` rules.
//
// - A tab a page opens is watched for a few seconds; if it heads to an ad (any
//   hop of its redirect chain), it is closed.
// - A page script moving the current tab to an ad on another site is stopped,
//   and you stay where you were.
// - Links you clicked yourself are never touched, and nothing happens on sites
//   you've switched off.
import { FiltersEngine, Request, type NetworkFilter } from '@ghostery/adblocker';
import { getDomain } from 'tldts-experimental';
import { ENGINE_CONFIG } from './compile';
import { isPureHostnameRule } from '../shared/popups';
import { addLog, countBlocked, peekTab } from './tabs';
import { settings, siteMode } from './settings-store';

type Details = browser.webRequest._OnBeforeRequestDetails;

let listRules = '';
let myRules = '';
let popupEngine: FiltersEngine | null = null;
let ruleCount = 0;

function rebuild(): void {
  const text = [listRules, myRules].filter(Boolean).join('\n');
  try {
    popupEngine = text ? FiltersEngine.parse(text, { ...ENGINE_CONFIG, loadCosmeticFilters: false, loadCSPFilters: false } as never) : null;
    ruleCount = text ? text.split('\n').length : 0;
  } catch (e) {
    console.error('pop-up rules failed to load', e);
    popupEngine = null;
  }
}
export function setListPopupRules(text: string): void { if (text !== listRules || !popupEngine) { listRules = text; rebuild(); } }
export function setMyPopupRules(text: string): void { if (text !== myRules) { myRules = text; rebuild(); } }
export function popupRuleCount(): number { return ruleCount; }

/**
 * Would this pop-up / redirect be an ad? Matches `$popup` rules, then (like
 * uBlock) rules that name a whole ad site, as if `openerUrl` had loaded `url`.
 */
export function matchPopup(main: FiltersEngine | null, url: string, openerUrl: string): NetworkFilter | null {
  let req: Request;
  try { req = Request.fromRawDetails({ url, sourceUrl: openerUrl, type: 'sub_frame' as never }); } catch { return null; }
  if (!req.isSupported) return null;
  if (popupEngine) {
    const r = popupEngine.match(req);
    if (r.exception) return null;
    if (r.match && r.filter) return r.filter;
  }
  if (main) {
    const r = main.match(req);
    if (r.match && !r.redirect && r.filter && isPureHostnameRule(r.filter.toString())) return r.filter;
  }
  return null;
}

// Tabs opened by a page, watched briefly.
interface PopupTab { opener: number; openerUrl: string; at: number }
const WATCH_MS = 10_000;
const popupTabs = new Map<number, PopupTab>();
// The link you last pressed in each tab: opening or following it is your choice.
const userLinks = new Map<number, { url: string; at: number }>();

const noHash = (u: string) => u.split('#')[0];
function site(u: string): string {
  try { const h = new URL(u).hostname; return getDomain(h) || h; } catch { return ''; }
}
function host(u: string): string {
  try { return new URL(u).hostname; } catch { return ''; }
}

export function noteUserLink(tabId: number, url: string): void {
  if (tabId >= 0 && /^https?:/.test(url)) userLinks.set(tabId, { url: noHash(url), at: Date.now() });
}
function userChose(tabId: number, url: string): boolean {
  const l = userLinks.get(tabId);
  return !!l && Date.now() - l.at < 5000 && l.url === noHash(url);
}

function notePopupTab(tabId: number | undefined, openerTabId: number | undefined): void {
  if (tabId === undefined || openerTabId === undefined || tabId < 0 || openerTabId < 0 || tabId === openerTabId) return;
  const openerUrl = peekTab(openerTabId)?.url || '';
  if (!/^https?:/.test(openerUrl)) return;
  popupTabs.set(tabId, { opener: openerTabId, openerUrl, at: Date.now() });
}

export function initPopups(): void {
  browser.tabs.onCreated.addListener((t) => notePopupTab(t.id, t.openerTabId));
  browser.webNavigation?.onCreatedNavigationTarget?.addListener((d) => notePopupTab(d.tabId, d.sourceTabId));
  browser.tabs.onRemoved.addListener((id) => { popupTabs.delete(id); userLinks.delete(id); });
}

/**
 * For a top-level navigation a page started (details.originUrl set): block it
 * if it's an ad pop-up or an ad redirect. Returns the blocking response, or
 * null to carry on as normal.
 */
export function checkPopup(d: Details, main: FiltersEngine | null): browser.webRequest.BlockingResponse | null {
  if (!d.originUrl || d.tabId < 0 || !settings().enabled) return null;
  let pop = popupTabs.get(d.tabId);
  if (pop && Date.now() - pop.at > WATCH_MS) { popupTabs.delete(d.tabId); pop = undefined; }
  const openerTab = pop ? pop.opener : d.tabId;
  const openerUrl = pop ? pop.openerUrl : peekTab(d.tabId)?.url || '';
  if (!/^https?:/.test(openerUrl)) return null;
  if (siteMode(host(openerUrl)) === 'off') return null; // your call on that site
  // Same tab: only a move to another site counts (a site's own pages are its business).
  if (!pop && site(d.url) === site(openerUrl)) return null;
  if (userChose(openerTab, d.url)) return null;
  const f = matchPopup(main, d.url, openerUrl);
  if (!f) return null;
  const rule = f.toString();
  countBlocked(openerTab, d.url);
  if (pop) {
    popupTabs.delete(d.tabId);
    void browser.tabs.remove(d.tabId).catch(() => {});
    addLog({ kind: 'popup', tabId: openerTab, type: 'popup', url: d.url, filter: rule, detail: `closed a pop-up ad to ${host(d.url)} opened by ${host(openerUrl)}` });
  } else {
    addLog({ kind: 'popup', tabId: openerTab, type: 'redirect', url: d.url, filter: rule, detail: `stopped ${host(openerUrl)} from sending the page to an ad at ${host(d.url)}` });
  }
  return { cancel: true };
}
