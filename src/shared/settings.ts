import LISTS from './lists.json';

export type ListGroup = 'ads' | 'privacy' | 'malware' | 'annoyances' | 'custom';
export interface ListInfo {
  id: string;
  title: string;
  group: ListGroup;
  url: string;
  mirror?: string;
  trusted: boolean;
  default: boolean;
  format?: 'abp' | 'domains';
  /** Check this list more often than the global setting (quick fixes). */
  everyHours?: number;
}
export const CATALOG = LISTS as ListInfo[];

/** 'on' = everything; 'relaxed' = network blocking only; 'off' = nothing. */
export type SiteMode = 'on' | 'relaxed' | 'off';
export interface SiteRule { mode: SiteMode; until?: number; note?: string }

export const SB_CATEGORIES = [
  ['sponsor', 'Sponsor reads'],
  ['selfpromo', 'Self-promotion and merch'],
  ['interaction', 'Like / subscribe reminders'],
  ['intro', 'Intro animations'],
  ['outro', 'End cards and credits'],
  ['preview', 'Previews and recaps'],
  ['filler', 'Filler and tangents'],
  ['music_offtopic', 'Non-music parts of music videos'],
] as const;
export type SbCategory = (typeof SB_CATEGORIES)[number][0];

export type AiStrength = 'careful' | 'balanced' | 'aggressive';

export interface Settings {
  enabled: boolean;
  lists: Record<string, boolean>;
  customLists: { id: string; url: string; title: string; enabled: boolean }[];
  myFilters: string;
  updateEveryHours: number;
  cosmetic: boolean;
  scriptlets: boolean;
  /** Page fixes to never run, by name (escape hatch; not shown in the UI). */
  scriptletSkip?: string[];
  youtube: {
    prune: boolean;
    autoSkip: boolean;
    sponsorBlock: boolean;
    sbCategories: SbCategory[];
    sbMarkers: boolean;
    /** Offer to skip promo-sounding parts found in the captions (never automatic). */
    promoHints: boolean;
    hideShorts: boolean;
    hideEndCards: boolean;
    /** Preferred playback quality: 'auto' or a YouTube level (hd1080, hd720, large…). */
    quality: string;
  };
  cookies: { autoReject: boolean };
  annoyances: { wallBreaker: boolean; stickyVideo: boolean };
  privacy: { cleanUrls: boolean; unwrapRedirects: boolean; uncloak: boolean; trimReferrer: boolean };
  ai: { enabled: boolean; strength: AiStrength; offSites: string[] };
  sites: Record<string, SiteRule>;
  badgeCount: boolean;
}

export function defaultSettings(): Settings {
  return {
    enabled: true,
    lists: Object.fromEntries(CATALOG.map((l) => [l.id, l.default])),
    customLists: [],
    myFilters: '',
    updateEveryHours: 96,
    cosmetic: true,
    scriptlets: true,
    youtube: {
      prune: true,
      autoSkip: true,
      sponsorBlock: true,
      // music_offtopic is off on purpose: on music videos it cuts real content.
      sbCategories: ['sponsor', 'selfpromo', 'interaction'],
      sbMarkers: true,
      promoHints: true,
      hideShorts: false,
      hideEndCards: false,
      quality: 'auto',
    },
    cookies: { autoReject: true },
    annoyances: { wallBreaker: true, stickyVideo: true },
    privacy: { cleanUrls: true, unwrapRedirects: true, uncloak: true, trimReferrer: true },
    ai: { enabled: true, strength: 'balanced', offSites: [] },
    sites: {},
    badgeCount: true,
  };
}

/** Deep-merge stored settings over defaults so new keys appear after updates. */
export function normalizeSettings(stored: unknown): Settings {
  const d = defaultSettings();
  if (!stored || typeof stored !== 'object') return d;
  const s = stored as Partial<Settings>;
  return {
    ...d,
    ...s,
    lists: { ...d.lists, ...(s.lists || {}) },
    youtube: { ...d.youtube, ...(s.youtube || {}) },
    cookies: { ...d.cookies, ...(s.cookies || {}) },
    annoyances: { ...d.annoyances, ...(s.annoyances || {}) },
    privacy: { ...d.privacy, ...(s.privacy || {}) },
    ai: { ...d.ai, ...(s.ai || {}), offSites: Array.isArray(s.ai?.offSites) ? s.ai.offSites : [] },
    sites: { ...(s.sites || {}) },
    customLists: Array.isArray(s.customLists) ? s.customLists : [],
  };
}
