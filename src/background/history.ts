// Daily totals for the "this week" summary: what was blocked, which tracker
// hosts and which sites were the worst. Kept for five weeks, in this browser
// only. Totals come from the running counters, so nothing else has to report in.
import { getDomain } from 'tldts-experimental';
import { stats } from './tabs';

const KEYS = ['blocked', 'cleaned', 'consent', 'sponsorSeconds', 'ytPruned', 'ai'] as const;
type Key = (typeof KEYS)[number];
export type Counters = Record<Key, number>;
interface Day { d: string; c: Counters; hosts: Record<string, number>; sites: Record<string, number> }
interface Stored { days: Day[]; last: Counters }

const KEEP_DAYS = 35;
const TOP_PER_DAY = 40;
let days: Day[] = [];
let last: Counters = zero(); // set from storage (or the live counters) in initHistory
// Hosts and sites blocked since the last roll-up (counted in tabs.countBlocked).
const pendingHosts = new Map<string, number>();
const pendingSites = new Map<string, number>();

function snapshot(): Counters {
  return Object.fromEntries(KEYS.map((k) => [k, Number(stats[k]) || 0])) as Counters;
}
function zero(): Counters { return Object.fromEntries(KEYS.map((k) => [k, 0])) as Counters; }
export function dayKey(t = Date.now()): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function initHistory(): Promise<void> {
  const { history } = await browser.storage.local.get('history');
  const h = history as Stored | undefined;
  if (h && Array.isArray(h.days)) days = h.days;
  last = h?.last && typeof h.last === 'object' ? { ...zero(), ...h.last } : snapshot();
}

/** Called for every blocked request: the tracker's site and the page it was on. */
export function noteBlocked(requestHost: string, pageHost: string): void {
  const rd = getDomain(requestHost) || requestHost;
  if (rd) pendingHosts.set(rd, (pendingHosts.get(rd) || 0) + 1);
  const pd = pageHost ? getDomain(pageHost) || pageHost : '';
  if (pd) pendingSites.set(pd, (pendingSites.get(pd) || 0) + 1);
}

function today(): Day {
  const d = dayKey();
  let day = days[days.length - 1];
  if (!day || day.d !== d) {
    day = { d, c: zero(), hosts: {}, sites: {} };
    days.push(day);
    if (days.length > KEEP_DAYS) days = days.slice(-KEEP_DAYS);
  }
  return day;
}

function trim(o: Record<string, number>): Record<string, number> {
  const e = Object.entries(o);
  return e.length <= TOP_PER_DAY ? o : Object.fromEntries(e.sort((a, b) => b[1] - a[1]).slice(0, TOP_PER_DAY));
}

/** Folds what happened since last time into today's totals. */
function fold(): boolean {
  const now = snapshot();
  const day = today();
  let changed = false;
  for (const k of KEYS) {
    const delta = now[k] - last[k];
    if (delta > 0) { day.c[k] += delta; changed = true; }
  }
  last = now; // a stats reset (counters go down) just starts counting from there
  for (const [h, n] of pendingHosts) { day.hosts[h] = (day.hosts[h] || 0) + n; changed = true; }
  for (const [s, n] of pendingSites) { day.sites[s] = (day.sites[s] || 0) + n; changed = true; }
  pendingHosts.clear();
  pendingSites.clear();
  day.hosts = trim(day.hosts);
  day.sites = trim(day.sites);
  return changed;
}

/** Runs every 30 s with the stats save. */
export async function rollHistory(): Promise<void> {
  if (fold()) await browser.storage.local.set({ history: { days, last } satisfies Stored });
}

export interface WeekSummary {
  from: string; to: string;
  totals: Counters; previous: Counters | null;
  daily: { d: string; blocked: number }[];
  topHosts: [string, number][]; topSites: [string, number][];
}

/** The last 7 days (today included), and the 7 before them for comparison. */
export function weekSummary(now = Date.now()): WeekSummary {
  fold();
  const keys = Array.from({ length: 7 }, (_, i) => dayKey(now - (6 - i) * 86400_000));
  const prevKeys = Array.from({ length: 7 }, (_, i) => dayKey(now - (13 - i) * 86400_000));
  const byDay = new Map(days.map((d) => [d.d, d]));
  const sum = (ks: string[]) => {
    const t = zero();
    for (const k of ks) { const d = byDay.get(k); if (d) for (const c of KEYS) t[c] += d.c[c]; }
    return t;
  };
  const merge = (ks: string[], field: 'hosts' | 'sites') => {
    const m = new Map<string, number>();
    for (const k of ks) for (const [h, n] of Object.entries(byDay.get(k)?.[field] || {})) m.set(h, (m.get(h) || 0) + n);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  };
  const hadPrevious = prevKeys.some((k) => byDay.has(k));
  return {
    from: keys[0], to: keys[6],
    totals: sum(keys), previous: hadPrevious ? sum(prevKeys) : null,
    daily: keys.map((k) => ({ d: k, blocked: byDay.get(k)?.c.blocked || 0 })),
    topHosts: merge(keys, 'hosts'), topSites: merge(keys, 'sites'),
  };
}
