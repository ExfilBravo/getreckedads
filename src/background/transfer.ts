// "Copy to another device": makes a code/link of your setup, and imports one
// only after you've seen exactly what it changes (dashboard #import).
import { decodeTransfer, diffFrom, encodeTransfer, incomingSettings, mergeMarks, mergeSettings, transferLink, TRANSFER_PAGE, type Marks, type TransferPayload } from '../shared/transfer';
import { CATALOG, defaultSettings, type Settings } from '../shared/settings';
import { settings, saveSettings } from './settings-store';
import { importMarks, listLocalSegments } from './youtube';
import { addLog } from './tabs';

let pending: TransferPayload | null = null;

async function deviceName(): Promise<string> {
  const os = (await browser.runtime.getPlatformInfo().catch(() => ({ os: '' }))).os;
  return os === 'android' ? 'your phone' : os === 'win' ? 'your Windows PC' : os === 'mac' ? 'your Mac' : 'your computer';
}

export async function makeTransfer(): Promise<{ code: string; link: string }> {
  const marks = (await listLocalSegments()) as Marks;
  const code = await encodeTransfer({ v: 1, at: Date.now(), from: await deviceName(), settings: diffFrom(settings(), defaultSettings()) ?? {}, marks });
  return { code, link: transferLink(code) };
}

/** A code arrived (opened link or pasted). Holds it until you say Import. */
export async function offerTransfer(code: string, opener?: browser.runtime.MessageSender): Promise<boolean> {
  if (opener && !(opener.url || '').startsWith(TRANSFER_PAGE)) return false;
  const p = await decodeTransfer(code);
  if (!p) return false;
  pending = p;
  if (opener) await browser.tabs.create({ url: browser.runtime.getURL('dashboard.html#import'), active: true });
  return true;
}

const LABELS: Record<string, string> = {
  enabled: 'Blocking everywhere', cosmetic: 'Hide ad boxes and leftovers', scriptlets: 'Page fixes', badgeCount: 'Count on the toolbar icon',
  updateEveryHours: 'How often lists are checked',
  'youtube.prune': 'Remove ads from YouTube’s data', 'youtube.autoSkip': 'Auto-skip ads that get through', 'youtube.sponsorBlock': 'SponsorBlock',
  'youtube.sbCategories': 'SponsorBlock: what to skip', 'youtube.sbMarkers': 'Skippable parts on the progress bar',
  'youtube.hideShorts': 'Hide Shorts', 'youtube.hideEndCards': 'Hide end-screen cards', 'youtube.quality': 'Preferred video quality',
  'youtube.promoHints': 'Spot unmarked promos from captions',
  'cookies.autoReject': 'Reject cookie banners', 'annoyances.wallBreaker': 'Break anti-adblock walls', 'annoyances.stickyVideo': 'Close floating video players',
  'privacy.cleanUrls': 'Strip tracking tags from links', 'privacy.unwrapRedirects': 'Skip redirect wrappers', 'privacy.uncloak': 'Unmask disguised trackers',
  'privacy.trimReferrer': 'Trim referrers', 'ai.enabled': 'AI ad hunter', 'ai.strength': 'AI: how sure it must be',
};
const show = (v: unknown): string => (v === true ? 'on' : v === false ? 'off' : Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v));

function flatten(o: unknown, pre = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) flatten(v, pre ? `${pre}.${k}` : k, out);
  else out[pre] = o;
  return out;
}

export async function transferPreview(): Promise<null | { from: string; at: number; changes: string[]; notes: string[] }> {
  if (!pending) return null;
  const mine = settings();
  const next = mergeSettings(mine, incomingSettings(pending.settings));
  const a = flatten({ ...mine, sites: 0, myFilters: 0, customLists: 0, ai: { ...mine.ai, offSites: 0 } });
  const b = flatten({ ...next, sites: 0, myFilters: 0, customLists: 0, ai: { ...next.ai, offSites: 0 } });
  const changes: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
    const label = k.startsWith('lists.') ? `Filter list “${CATALOG.find((l) => l.id === k.slice(6))?.title || k.slice(6)}”` : LABELS[k] || k;
    changes.push(`${label}: ${show(a[k] ?? '—')} → ${show(b[k])}`);
  }
  const notes: string[] = [];
  const newSites = Object.keys(next.sites).filter((k) => JSON.stringify(next.sites[k]) !== JSON.stringify(mine.sites[k]));
  if (newSites.length) notes.push(`Site switches for ${newSites.slice(0, 6).join(', ')}${newSites.length > 6 ? ` and ${newSites.length - 6} more` : ''}`);
  const newLines = next.myFilters.split('\n').filter((l) => l.trim()).length - mine.myFilters.split('\n').filter((l) => l.trim()).length;
  if (newLines > 0) notes.push(`${newLines} new line${newLines === 1 ? '' : 's'} in My filters`);
  const newLists = next.customLists.length - mine.customLists.length;
  if (newLists > 0) notes.push(`${newLists} of your own filter list${newLists === 1 ? '' : 's'}: ${next.customLists.slice(0, newLists).map((c) => c.url).join(', ')}`);
  const newOff = next.ai.offSites.length - mine.ai.offSites.length;
  if (newOff > 0) notes.push(`AI ad hunter off on ${newOff} more site${newOff === 1 ? '' : 's'}`);
  const { added } = mergeMarks((await listLocalSegments()) as Marks, pending.marks);
  if (added) notes.push(`${added} YouTube part${added === 1 ? '' : 's'} you marked`);
  return { from: pending.from, at: pending.at, changes, notes };
}

export async function applyTransfer(): Promise<{ ok: boolean; message: string }> {
  if (!pending) return { ok: false, message: 'Nothing to import.' };
  const p = pending;
  pending = null;
  const theirs = incomingSettings(p.settings);
  await saveSettings((s) => { Object.assign(s, mergeSettings(s as Settings, theirs)); });
  const added = await importMarks(p.marks);
  addLog({ kind: 'note', tabId: -1, detail: `imported settings from ${p.from}${added ? ` and ${added} marked YouTube part(s)` : ''}` });
  return { ok: true, message: `Imported from ${p.from}.` };
}

export function cancelTransfer(): void { pending = null; }
