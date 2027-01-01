// Per-tab bookkeeping: counters, the toolbar badge and the request log.
import { NAME } from '../shared/brand';

// The pop-up is knocked out while ads are blocked, and grey and wide awake where blocking is off.
const iconSet = (name: string) => Object.fromEntries([16, 32, 64, 128].map((n) => [n, `icons/${name}-${n}.png`]));
const ICON_ON = iconSet('icon');
const ICON_OFF = iconSet('icon-off');

export type LogKind =
  | 'block' | 'redirect' | 'clean' | 'unwrap' | 'uncloak' | 'strict'
  | 'allow' | 'exception' | 'csp' | 'html' | 'consent' | 'sponsor' | 'ytprune' | 'ai' | 'popup' | 'note';

export interface LogEntry {
  t: number;
  kind: LogKind;
  type?: string;
  url?: string;
  filter?: string;
  list?: string;
  detail?: string;
  tabId: number;
  page?: string;
}

export interface TabState {
  url: string;
  hostname: string;
  blocked: number;
  allowed: number;
  cleaned: number;
  uncloaked: number;
  sponsor: number;
  ytPruned: number;
  ai: number;
  consent?: { cmp: string; status: string };
  blockedHosts: Map<string, number>;
}

const MAX_LOG = 2000;
const tabs = new Map<number, TabState>();
export const log: LogEntry[] = [];
const logListeners = new Set<(e: LogEntry) => void>();

export const stats = {
  blocked: 0,
  cleaned: 0,
  sponsorSeconds: 0,
  consent: 0,
  ytPruned: 0,
  ai: 0,
  since: Date.now(),
  dirty: false,
};

export function tabState(tabId: number): TabState {
  let s = tabs.get(tabId);
  if (!s) {
    s = { url: '', hostname: '', blocked: 0, allowed: 0, cleaned: 0, uncloaked: 0, sponsor: 0, ytPruned: 0, ai: 0, blockedHosts: new Map() };
    tabs.set(tabId, s);
  }
  return s;
}

export function peekTab(tabId: number): TabState | undefined {
  return tabs.get(tabId);
}

export function resetTab(tabId: number, url: string): void {
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { /* ignore */ }
  // Consent managers often reload the page after answering; keep the result.
  const prev = tabs.get(tabId);
  const consent = prev && prev.hostname === hostname ? prev.consent : undefined;
  tabs.set(tabId, { url, hostname, blocked: 0, allowed: 0, cleaned: 0, uncloaked: 0, sponsor: 0, ytPruned: 0, ai: 0, consent, blockedHosts: new Map() });
  scheduleBadge(tabId);
}

export function dropTab(tabId: number): void {
  tabs.delete(tabId);
}

export function addLog(e: Omit<LogEntry, 't'>): void {
  const entry: LogEntry = { t: Date.now(), ...e };
  if (entry.tabId >= 0 && !entry.page) entry.page = tabs.get(entry.tabId)?.url;
  log.push(entry);
  if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  for (const l of logListeners) l(entry);
}

export function onLog(fn: (e: LogEntry) => void): () => void {
  logListeners.add(fn);
  return () => logListeners.delete(fn);
}

let blockedListener: ((requestHost: string, pageHost: string) => void) | null = null;
/** One listener (the weekly history) hears about every blocked request. */
export function onBlocked(fn: (requestHost: string, pageHost: string) => void): void { blockedListener = fn; }

export function countBlocked(tabId: number, url: string): void {
  stats.blocked++;
  stats.dirty = true;
  let h = '';
  try { h = new URL(url).hostname; } catch { /* ignore */ }
  if (tabId < 0) { if (h) blockedListener?.(h, ''); return; }
  const s = tabState(tabId);
  s.blocked++;
  if (h) {
    s.blockedHosts.set(h, (s.blockedHosts.get(h) || 0) + 1);
    blockedListener?.(h, s.hostname);
  }
  scheduleBadge(tabId);
}

// Badge updates are coalesced: a busy page can block hundreds of requests.
let badgeEnabled = true;
const pending = new Set<number>();
let timer: ReturnType<typeof setTimeout> | undefined;
export function setBadgeEnabled(on: boolean): void { badgeEnabled = on; }

export function scheduleBadge(tabId: number): void {
  pending.add(tabId);
  if (timer) return;
  timer = setTimeout(flushBadges, 250);
}

function flushBadges(): void {
  timer = undefined;
  for (const tabId of pending) {
    const s = tabs.get(tabId);
    const n = s?.blocked || 0;
    const text = badgeEnabled && n > 0 ? (n > 999 ? '999+' : String(n)) : '';
    // Firefox for Android has no toolbar badge.
    if (browser.browserAction.setBadgeText) browser.browserAction.setBadgeText({ tabId, text }).catch(() => {});
  }
  pending.clear();
}

export async function setTabIcon(tabId: number, active: boolean): Promise<void> {
  if (browser.browserAction.setIcon) await browser.browserAction.setIcon({ tabId, path: active ? ICON_ON : ICON_OFF }).catch(() => {});
  if (browser.browserAction.setTitle) await browser.browserAction.setTitle({ tabId, title: active ? NAME : `${NAME} (off on this site)` }).catch(() => {});
}
