// Background entry: wires everything together and routes messages.
import { initNet, setLoggerActive, allowOnce, topUrlOf, syncReferrerListener } from './net';
import { initEngine, engineInfo, getListStatus, rebuild, maybeScheduledUpdate, getEngine } from './engine';
import { initScriptlets } from './scriptlets';
import { initCosmetics, onContentStart, onContentDom, hideNow, cosmeticsAllowed } from './cosmetics';
import { onConsentMessage, consentWanted, consentFrameWanted, injectConsent } from './consent';
import { sponsorSegments, noteSponsorSkip, markSegment, deleteLocalSegment, listLocalSegments, shareSegment, onCaptions, onVideoInfo, type Segment } from './youtube';
import { loadSettings, settings, saveSettings, siteKey, siteMode, onSettings } from './settings-store';
import { log, onLog, onBlocked, peekTab, dropTab, stats, setTabIcon, scheduleBadge, setBadgeEnabled, addLog, type LogEntry } from './tabs';
import { CATALOG, normalizeSettings, type Settings, type SiteMode } from '../shared/settings';
import { idbGet, idbSet } from './store';
import { initHistory, noteBlocked, rollHistory, weekSummary } from './history';
import { initPopups, noteUserLink, matchPopup } from './popups';
import { initSbConsent, sbConsent, setTestSbConsent, welcomeOnInstall } from './sbconsent';
import { makeTransfer, offerTransfer, transferPreview, applyTransfer, cancelTransfer } from './transfer';

void topUrlOf;
type Msg = { type: string; [k: string]: unknown };

// Listeners first, synchronously, so requests made while we start up
// (session restore) wait for the engine instead of slipping through.
initNet();
initCosmetics();

const YT_MATCHES = ['*://www.youtube.com/*', '*://m.youtube.com/*', '*://music.youtube.com/*', '*://youtube.com/*'];
async function syncYouTubeMain(): Promise<void> {
  const want = settings().enabled && settings().youtube.prune;
  const existing = await browser.scripting.getRegisteredContentScripts({ ids: ['yt-main'] }).catch(() => []);
  if (want && existing.length === 0) {
    await browser.scripting.registerContentScripts([{
      id: 'yt-main', matches: YT_MATCHES, js: ['youtube-main.js'], runAt: 'document_start', world: 'MAIN', allFrames: false, persistAcrossSessions: true,
    } as browser.scripting.RegisteredContentScript]).catch((e) => console.warn('yt-main', e));
  } else if (!want && existing.length) {
    await browser.scripting.unregisterContentScripts({ ids: ['yt-main'] }).catch(() => {});
  }
}

async function refreshIcon(tabId: number, url?: string): Promise<void> {
  let host = '';
  try { host = url ? new URL(url).hostname : ''; } catch { /* ignore */ }
  await setTabIcon(tabId, siteMode(host) === 'on');
}

async function start(): Promise<void> {
  await loadSettings();
  syncReferrerListener();
  const { stats: saved } = await browser.storage.local.get('stats');
  if (saved && typeof saved === 'object') Object.assign(stats, saved, { dirty: false });
  await initHistory();
  await initSbConsent();
  initPopups();
  onBlocked(noteBlocked);
  setBadgeEnabled(settings().badgeCount);
  await initScriptlets();
  await initEngine();
  await syncYouTubeMain();
  onSettings((s, prev) => {
    setBadgeEnabled(s.badgeCount);
    syncReferrerListener();
    if (s.youtube.prune !== prev.youtube.prune || s.enabled !== prev.enabled) void syncYouTubeMain();
    browser.tabs.query({}).then((tabs) => tabs.forEach((t) => { if (t.id !== undefined) { void refreshIcon(t.id, t.url); scheduleBadge(t.id); } }));
  });
  browser.alarms.create('lists', { delayInMinutes: 1, periodInMinutes: 60 });
  setInterval(() => {
    void rollHistory();
    if (!stats.dirty) return;
    stats.dirty = false;
    const { dirty: _d, ...rest } = stats;
    void browser.storage.local.set({ stats: rest });
  }, 30_000);
}

browser.runtime.onInstalled.addListener((d) => { void loadSettings().then(() => welcomeOnInstall(d)); });
browser.alarms.onAlarm.addListener((a) => { if (a.name === 'lists') void maybeScheduledUpdate(); });
browser.tabs.onRemoved.addListener((id) => dropTab(id));
browser.tabs.onUpdated.addListener((id, info, tab) => { if (info.url || info.status === 'loading') void refreshIcon(id, tab.url); });
browser.tabs.onActivated.addListener(async ({ tabId }) => {
  const t = await browser.tabs.get(tabId).catch(() => undefined);
  void refreshIcon(tabId, t?.url);
});

// ---------------------------------------------------------------------------
// Element picker: toolbar popup, keyboard shortcut or right-click menu.
// ---------------------------------------------------------------------------
async function startPicker(tabId: number, targetElementId?: number): Promise<void> {
  await browser.tabs.executeScript(tabId, { file: '/picker.js', frameId: 0 }).catch(() => {});
  await browser.tabs.sendMessage(tabId, { type: 'picker:go', targetElementId }, { frameId: 0 }).catch(() => {});
}
// Keyboard shortcuts and right-click menus don't exist on Firefox for Android.
if (browser.commands?.onCommand) {
  browser.commands.onCommand.addListener(async (cmd) => {
    if (cmd !== 'pick-element') return;
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) void startPicker(tab.id);
  });
}
if (browser.menus?.create) {
  browser.menus.create({ id: 'pick', title: 'Hide this element…', contexts: ['all'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
  browser.menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'pick' && tab?.id !== undefined) void startPicker(tab.id, info.targetElementId);
  });
}

// ---------------------------------------------------------------------------
// Logger stream for the dashboard.
// ---------------------------------------------------------------------------
browser.runtime.onConnect.addListener((port) => {
  if (port.name !== 'logger') return;
  setLoggerActive(true);
  const off = onLog((e: LogEntry) => { try { port.postMessage(e); } catch { /* closed */ } });
  port.onDisconnect.addListener(() => { off(); setLoggerActive(false); });
});

function popupState(tabId: number, url: string) {
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { /* ignore */ }
  const s = settings();
  const t = peekTab(tabId);
  const key = hostname ? siteKey(hostname) : '';
  const rule = key ? s.sites[key] : undefined;
  return {
    hostname,
    site: key,
    web: /^https?:/.test(url),
    mode: siteMode(hostname),
    rule,
    enabled: s.enabled,
    blocked: t?.blocked || 0,
    allowed: t?.allowed || 0,
    cleaned: t?.cleaned || 0,
    uncloaked: t?.uncloaked || 0,
    sponsor: t?.sponsor || 0,
    ytPruned: t?.ytPruned || 0,
    ai: t?.ai || 0,
    aiOn: s.ai.enabled && !s.ai.offSites.includes(key),
    consent: t?.consent,
    topHosts: t ? [...t.blockedHosts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6) : [],
    stats: { ...stats },
    engine: { ...engineInfo },
  };
}

async function setSite(site: string, mode: SiteMode, untilMinutes?: number): Promise<void> {
  await saveSettings((s) => {
    if (mode === 'on') delete s.sites[site];
    else s.sites[site] = { mode, ...(untilMinutes ? { until: Date.now() + untilMinutes * 60_000 } : {}) };
  });
}

// ---------------------------------------------------------------------------
// AI corrections and the exportable log. Corrections are a box's signals (58
// numbers) plus a label; they stay in this browser until you save the log.
// ---------------------------------------------------------------------------
interface FeedbackRow { t: number; site: string; label: 0 | 1; source: string; f: number[] }
const MAX_FEEDBACK = 5000;
let feedbackChain: Promise<unknown> = Promise.resolve();
function recordFeedback(m: Msg, sender: browser.runtime.MessageSender): Promise<unknown> {
  const f = Array.isArray(m.f) ? (m.f as number[]).filter((v) => typeof v === 'number' && Number.isFinite(v)) : [];
  if (!f.length || (m.label !== 0 && m.label !== 1)) return Promise.resolve(false);
  const row: FeedbackRow = { t: Date.now(), site: String(m.site || ''), label: m.label as 0 | 1, source: String(m.source || ''), f };
  // Serialised so two corrections at once can't overwrite each other.
  feedbackChain = feedbackChain.then(async () => {
    const rows = (await idbGet<FeedbackRow[]>('ai-feedback')) || [];
    rows.push(row);
    if (rows.length > MAX_FEEDBACK) rows.splice(0, rows.length - MAX_FEEDBACK);
    await idbSet('ai-feedback', rows);
  }).catch((e) => console.warn('feedback', e));
  addLog({ kind: 'note', tabId: sender.tab?.id ?? -1, url: sender.url, detail: row.label ? 'saved an "ad the AI missed" example for the next AI update' : 'saved a "not an ad" example for the next AI update' });
  return feedbackChain.then(() => true);
}

async function exportLog(tabId?: number): Promise<unknown> {
  const s = settings();
  const entries = tabId === undefined ? log.slice() : log.filter((e) => e.tabId === tabId);
  return {
    format: 'getreckedads-log-1',
    app: { name: browser.runtime.getManifest().name, version: browser.runtime.getManifest().version },
    exportedAt: new Date().toISOString(),
    browser: navigator.userAgent,
    scope: tabId === undefined ? 'all tabs' : 'one tab',
    page: tabId === undefined ? undefined : peekTab(tabId)?.url,
    engine: { ...engineInfo },
    lists: getListStatus(),
    stats: { ...stats },
    settings: {
      enabled: s.enabled, lists: s.lists, customLists: s.customLists.map((c) => ({ title: c.title, enabled: c.enabled })),
      cosmetic: s.cosmetic, scriptlets: s.scriptlets, youtube: s.youtube, cookies: s.cookies, annoyances: s.annoyances,
      privacy: s.privacy, ai: s.ai, sites: s.sites, myFiltersCount: s.myFilters.split('\n').filter((l) => l.trim() && !l.trim().startsWith('!')).length,
    },
    log: entries,
    aiFeedback: (await idbGet<FeedbackRow[]>('ai-feedback')) || [],
  };
}

// The AI hunter stays off where it can only cost time: YouTube has its own
// dedicated ad handling, and web apps (mail, docs) carry no display ads.
const AI_SKIP = /(^|\.)(youtube\.com|youtube-nocookie\.com|music\.youtube\.com)$|^(mail|docs|drive|calendar|meet|keep|sheets|slides)\.google\.com$|(^|\.)(github\.com|gitlab\.com|figma\.com|notion\.so|slack\.com|discord\.com|zoom\.us|outlook\.live\.com|outlook\.office\.com|teams\.microsoft\.com)$/;

browser.runtime.onMessage.addListener((m: Msg, sender) => {
  switch (m.type) {
    case 'cs:start': {
      const tabId = sender.tab?.id;
      const url = String(m.url || sender.url || '');
      const topUrl = sender.tab?.url || url;
      let top = '';
      let host = '';
      try { top = new URL(topUrl).hostname; host = new URL(url).hostname; } catch { /* ignore */ }
      const s = settings();
      const full = siteMode(top) === 'on';
      // Consent-platform iframes get the cookie handler at once. The top page
      // only gets it once its own cheap check spots a banner (cs:consent).
      const consentOn = tabId !== undefined && consentWanted(topUrl);
      if (consentOn && (sender.frameId || 0) !== 0 && consentFrameWanted(sender.frameId || 0, url)) void injectConsent(tabId!, sender.frameId || 0);
      return onContentStart(sender, url).then((extended) => ({
        active: full,
        cosmetic: cosmeticsAllowed(top, host),
        extended,
        features: {
          wallBreaker: full && s.annoyances.wallBreaker,
          stickyVideo: full && s.annoyances.stickyVideo,
          cleanLinks: full && s.privacy.cleanUrls,
          unwrapLinks: full && s.privacy.unwrapRedirects,
          consent: consentOn && (sender.frameId || 0) === 0,
          ai: full && s.ai.enabled && !s.ai.offSites.includes(siteKey(top)) && !AI_SKIP.test(top) ? s.ai.strength : null,
        },
      }));
    }
    case 'cs:consent': {
      const tabId = sender.tab?.id;
      if (tabId !== undefined && consentWanted(sender.tab?.url)) return injectConsent(tabId, sender.frameId || 0);
      return;
    }
    case 'cs:dom':
      return onContentDom(sender, String(m.url || sender.url || ''), m as never);
    case 'ac':
      return onConsentMessage(m.msg as Msg, sender);
    case 'yt:config': {
      const s = settings();
      let top = '';
      try { top = new URL(sender.tab?.url || '').hostname; } catch { /* ignore */ }
      const on = siteMode(top) === 'on';
      return Promise.resolve({
        autoSkip: on && s.youtube.autoSkip, sponsorBlock: on && s.youtube.sponsorBlock, markers: s.youtube.sbMarkers,
        promoHints: on && s.youtube.promoHints, hideShorts: on && s.youtube.hideShorts, hideEndCards: on && s.youtube.hideEndCards,
        quality: on ? s.youtube.quality : 'auto',
        sbConsent: sbConsent(),
      });
    }
    case 'yt:segments':
      return sponsorSegments(String(m.videoId));
    case 'yt:info':
      if (sender.tab?.id !== undefined && settings().youtube.promoHints) onVideoInfo(sender.tab.id, String(m.videoId), String(m.description || ''), Number(m.length) || 0);
      return;
    case 'cs:link':
      noteUserLink(sender.tab?.id ?? -1, String(m.url || ''));
      return;
    case 'cs:note':
      addLog({ kind: 'note', tabId: sender.tab?.id ?? -1, url: sender.url, detail: String(m.detail || '') });
      return;
    case 'ai:hit': {
      const tabId = sender.tab?.id ?? -1;
      if (tabId >= 0) { const t = peekTab(tabId); if (t) t.ai++; scheduleBadge(tabId); }
      stats.ai++;
      stats.dirty = true;
      addLog({ kind: 'ai', tabId, url: sender.url, detail: String(m.detail || '') });
      return;
    }
    case 'ai:feedback':
      return recordFeedback(m, sender);
    case 'log:export':
      return exportLog(m.tabId === undefined ? undefined : Number(m.tabId));
    case 'ai:feedbackCount':
      return idbGet<FeedbackRow[]>('ai-feedback').then((rows) => rows?.length || 0);
    case 'ai:undo': {
      const tabId = Number(m.tabId);
      const site = String(m.site || '');
      return saveSettings((s) => { if (site && !s.ai.offSites.includes(site)) s.ai.offSites.push(site); })
        .then(() => browser.tabs.sendMessage(tabId, { type: 'ai:undo' }, { frameId: 0 }).catch(() => 0));
    }
    case 'yt:mark':
      return markSegment(String(m.videoId), Number(m.start), Number(m.end), String(m.category));
    case 'yt:unmark':
      return deleteLocalSegment(String(m.videoId), String(m.uuid));
    case 'yt:share':
      return shareSegment(String(m.videoId), String(m.uuid));
    case 'yt:local':
      return listLocalSegments();
    case 'sync:make':
      return makeTransfer();
    case 'sync:offer':
      return offerTransfer(String(m.code || ''), sender);
    case 'sync:paste':
      return offerTransfer(String(m.code || ''));
    case 'sync:pending':
      return transferPreview();
    case 'sync:apply':
      return applyTransfer();
    case 'sync:cancel':
      cancelTransfer();
      return Promise.resolve(true);
    case 'yt:skipped':
      noteSponsorSkip(sender.tab?.id ?? -1, m.seg as Segment, String(m.videoId), m.source ? String(m.source) : undefined);
      return;
    case 'popup:state':
      return Promise.resolve(popupState(Number(m.tabId), String(m.url || '')));
    case 'site:set':
      return setSite(String(m.site), m.mode as SiteMode, m.untilMinutes as number | undefined);
    case 'picker:start':
      return startPicker(Number(m.tabId));
    case 'picker:add': {
      const filter = String(m.filter || '').trim();
      if (!filter) return;
      if (sender.tab?.id !== undefined && typeof m.selector === 'string') void hideNow(sender.tab.id, m.selector);
      return saveSettings((s) => {
        const lines = s.myFilters.split('\n').map((l) => l.trim()).filter(Boolean);
        if (!lines.includes(filter)) lines.push(filter);
        s.myFilters = lines.join('\n') + '\n';
      }).then(() => true);
    }
    case 'dash:get':
      return Promise.resolve({ settings: settings(), sbConsent: sbConsent(), catalog: CATALOG, lists: getListStatus(), engine: { ...engineInfo }, stats: { ...stats }, version: browser.runtime.getManifest().version });
    case 'dash:save':
      return saveSettings((s) => { Object.assign(s, normalizeSettings(m.settings) as Settings); }).then(() => true);
    case 'lists:update':
      return rebuild({ force: true, refetch: Boolean(m.refetch) }).then(() => ({ engine: { ...engineInfo }, lists: getListStatus() }));
    case 'log:get':
      return Promise.resolve(m.tabId === undefined ? log.slice(-1000) : log.filter((e) => e.tabId === m.tabId).slice(-1000));
    case 'blocked:allow': {
      const url = String(m.url);
      if (m.scope === 'site') {
        let host = '';
        try { host = new URL(url).hostname; } catch { /* ignore */ }
        return setSite(siteKey(host), 'off');
      }
      allowOnce(url);
      return Promise.resolve(true);
    }
    case 'sb:consent':
      return Promise.resolve(sbConsent());
    case 'sb:welcome':
      return browser.tabs.create({ url: browser.runtime.getURL('dashboard.html#welcome') }).then(() => true);
    case 'stats:week':
      return Promise.resolve(weekSummary());
    case 'stats:reset':
      Object.assign(stats, { blocked: 0, cleaned: 0, sponsorSeconds: 0, consent: 0, ytPruned: 0, ai: 0, since: Date.now(), dirty: true });
      return Promise.resolve(true);
    case 'engine:ready':
      return Promise.resolve(Boolean(getEngine()));
    default:
      if (__TEST__) return testMessage(m);
      return undefined;
  }
});

// Test builds only (dead code in release builds): hooks for the e2e harness.
async function testMessage(m: Msg): Promise<unknown> {
  switch (m.type) {
    case 'test:tabs':
      return (await browser.tabs.query({})).map((t) => ({ id: t.id, url: t.url, title: t.title, active: t.active }));
    case 'test:open': {
      const t = await browser.tabs.create({ url: browser.runtime.getURL(String(m.path)), active: true });
      return t.id;
    }
    case 'test:close':
      await browser.tabs.remove(Number(m.tabId));
      return true;
    case 'test:popupFor': {
      const t = await browser.tabs.get(Number(m.tabId));
      return popupState(Number(m.tabId), t.url || '');
    }
    case 'test:popupMatch': {
      const f = matchPopup(getEngine(), String(m.url), String(m.opener));
      return f ? f.toString() : null;
    }
    case 'test:sbConsent':
      setTestSbConsent(m.on === null ? null : Boolean(m.on));
      return true;
    case 'test:captions': {
      // Feeds a caption file through the same path as one captured from the player
      // (hidden test browsers get empty captions from YouTube).
      const [t] = await browser.tabs.query({ url: String(m.urlMatch) });
      if (!t?.id) return false;
      onCaptions(t.id, String(m.videoId), String(m.body));
      return true;
    }
    case 'test:info': {
      // A description with chapters near the start (hidden test browsers can't seek far into a video).
      const [t] = await browser.tabs.query({ url: String(m.urlMatch) });
      if (!t?.id) return false;
      onVideoInfo(t.id, String(m.videoId), String(m.description), Number(m.length) || 0);
      return true;
    }
    default:
      return undefined;
  }
}

start().catch((e) => console.error('startup failed', e));
