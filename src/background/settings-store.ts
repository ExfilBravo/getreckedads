// Settings live in storage.local; this keeps an in-memory copy for the
// synchronous webRequest path and tells subscribers what changed.
import { normalizeSettings, type Settings, type SiteMode } from '../shared/settings';
import { getDomain } from 'tldts-experimental';

let current: Settings = normalizeSettings(undefined);
const listeners = new Set<(s: Settings, prev: Settings) => void>();

export function settings(): Settings {
  return current;
}

export async function loadSettings(): Promise<Settings> {
  const { settings: stored } = await browser.storage.local.get('settings');
  current = normalizeSettings(stored);
  return current;
}

export async function saveSettings(patch: (s: Settings) => void): Promise<Settings> {
  const prev = current;
  const next = normalizeSettings(JSON.parse(JSON.stringify(current)));
  patch(next);
  current = next;
  await browser.storage.local.set({ settings: next });
  for (const l of listeners) l(next, prev);
  return next;
}

export function onSettings(fn: (s: Settings, prev: Settings) => void): void {
  listeners.add(fn);
}

/** Site rules are keyed by registrable domain, so www. and m. share one switch. */
export function siteKey(hostname: string): string {
  return getDomain(hostname, { allowPrivateDomains: true }) || hostname;
}

export function siteMode(hostname: string): SiteMode {
  if (!current.enabled) return 'off';
  if (!hostname) return 'on';
  const rule = current.sites[siteKey(hostname)] || current.sites[hostname];
  if (!rule) return 'on';
  if (rule.until && rule.until < Date.now()) return 'on';
  return rule.mode;
}
