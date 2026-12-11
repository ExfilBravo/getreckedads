// Dashboard: overview, filter lists, features, per-site rules, My filters,
// the plain-English log, and backup.
import { downloadJson, esc, fmtAgo, fmtDuration, fmtNum, stamp } from './fmt';
import { SB_CATEGORIES, type ListInfo, type Settings, type SiteMode } from '../shared/settings';
import { NAME } from '../shared/brand';
import { findCode } from '../shared/transfer';
import qrcode from 'qrcode-generator';

interface ListStatus { id: string; fetchedAt?: number; checkedAt?: number; size?: number; error?: string; network?: number; cosmetic?: number }
interface Dash {
  settings: Settings; catalog: ListInfo[]; lists: ListStatus[];
  engine: { source: string; builtAt: number; loadMs: number; updating: boolean; lastUpdate: number; lastError: string };
  stats: { blocked: number; cleaned: number; sponsorSeconds: number; consent: number; ytPruned: number; ai?: number; since: number };
  version: string;
  sbConsent?: boolean;
}
interface LogEntry { t: number; kind: string; type?: string; url?: string; filter?: string; list?: string; detail?: string; tabId: number; page?: string }

const content = document.getElementById('content')!;
let d: Dash;
let tab = 'overview';
let logTab: number | 'all' = 'all';
let logPort: browser.runtime.Port | null = null;

const send = <T = unknown>(m: Record<string, unknown>) => browser.runtime.sendMessage(m) as Promise<T>;

function toast(msg: string): void {
  const t = document.getElementById('toast')!;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout((t as unknown as { _t?: number })._t);
  (t as unknown as { _t?: number })._t = window.setTimeout(() => { t.hidden = true; }, 2200);
}

async function refresh(): Promise<void> { d = await send<Dash>({ type: 'dash:get' }); }

async function save(mut: (s: Settings) => void, msg = 'Saved'): Promise<void> {
  mut(d.settings);
  await send({ type: 'dash:save', settings: d.settings });
  toast(msg);
}

function sw(id: string, checked: boolean): string {
  return `<label class="switch"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''}><span></span></label>`;
}

function settingRow(id: string, title: string, desc: string, checked: boolean): string {
  return `<div class="row"><div class="grow"><div class="t">${title}</div><div class="d">${desc}</div></div>${sw(id, checked)}</div>`;
}

// ---------------------------------------------------------------------------
interface WeekCounters { blocked: number; cleaned: number; consent: number; sponsorSeconds: number; ytPruned: number; ai: number }
interface WeekSummary { from: string; to: string; totals: WeekCounters; previous: WeekCounters | null; daily: { d: string; blocked: number }[]; topHosts: [string, number][]; topSites: [string, number][] }

/** "What got wrecked this week": the 7-day total, a bar per day, worst trackers and sites. */
function weekCard(w: WeekSummary): string {
  const t = w.totals;
  const dayName = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' });
  const max = Math.max(1, ...w.daily.map((x) => x.blocked));
  let trend = '';
  if (w.previous && w.previous.blocked > 0) {
    const pct = Math.round(((t.blocked - w.previous.blocked) / w.previous.blocked) * 100);
    trend = pct === 0 ? 'same as the week before' : `${pct > 0 ? '↑' : '↓'} ${Math.abs(pct)}% vs the week before`;
  }
  const bars = w.daily.map((x, i) => {
    const h = x.blocked ? Math.max(3, Math.round((x.blocked / max) * 100)) : 0;
    const label = `${dayName(x.d)}: ${fmtNum(x.blocked)} blocked`;
    return `<div class="wbar" data-read="${esc(label)}" title="${esc(label)}"><div class="wfill${i === 6 ? ' today' : ''}" style="height:${h}%"></div><div class="wday">${i === 6 ? 'Today' : dayName(x.d)}</div></div>`;
  }).join('');
  const list = (rows: [string, number][], empty: string) => rows.length
    ? `<ol class="wlist">${rows.map(([h, n]) => `<li><span class="wh">${esc(h)}</span><span class="wn">${fmtNum(n)}</span></li>`).join('')}</ol>`
    : `<div class="d">${empty}</div>`;
  const also = [
    t.sponsorSeconds ? `${fmtDuration(t.sponsorSeconds)} of sponsor reads skipped` : '',
    t.consent ? `${fmtNum(t.consent)} cookie banner${t.consent === 1 ? '' : 's'} rejected` : '',
    t.cleaned ? `${fmtNum(t.cleaned)} link${t.cleaned === 1 ? '' : 's'} cleaned` : '',
    t.ytPruned ? `${fmtNum(t.ytPruned)} YouTube ad payload${t.ytPruned === 1 ? '' : 's'} removed` : '',
    t.ai ? `${fmtNum(t.ai)} ad${t.ai === 1 ? '' : 's'} caught by the AI` : '',
  ].filter(Boolean);
  return `<h2>This week</h2>
  <div class="card week" id="weekCard">
    <div class="whead"><div class="stat"><div class="n">${fmtNum(t.blocked)}</div><div class="l">ads, trackers and junk requests wrecked in the last 7 days${trend ? ` · <span class="wtrend">${trend}</span>` : ''}</div></div></div>
    <div class="wbars" role="img" aria-label="Blocked per day: ${esc(w.daily.map((x) => `${dayName(x.d)} ${x.blocked}`).join(', '))}">${bars}</div>
    <div class="wread d" id="wread">Point at a day to see its count.</div>
    <div class="wcols">
      <div><div class="t">Most-blocked hosts</div>${list(w.topHosts, 'Nothing yet this week.')}</div>
      <div><div class="t">Sites with the most junk</div>${list(w.topSites, 'Nothing yet this week.')}</div>
    </div>
    ${also.length ? `<div class="d wmore">Also: ${also.join(' · ')}.</div>` : ''}
  </div>`;
}

async function viewOverview(): Promise<string> {
  const s = d.stats;
  const e = d.engine;
  const totalRules = d.lists.reduce((a, l) => a + (l.network || 0) + (l.cosmetic || 0), 0);
  const week = await send<WeekSummary>({ type: 'stats:week' }).catch(() => null);
  return `<h1>Overview</h1>
  <p class="lead">${NAME} is ${d.settings.enabled ? 'on' : '<b>off everywhere</b>'}. Counting since ${new Date(s.since).toLocaleDateString()}.</p>
  ${week ? weekCard(week) : ''}
  <h2>All time</h2>
  <div class="cards">
    <div class="card stat"><div class="n">${fmtNum(s.blocked)}</div><div class="l">ads, trackers and junk requests blocked</div></div>
    <div class="card stat"><div class="n">${fmtNum(s.cleaned)}</div><div class="l">links stripped of tracking tags</div></div>
    <div class="card stat"><div class="n">${fmtNum(s.consent)}</div><div class="l">cookie banners answered “reject”</div></div>
    <div class="card stat"><div class="n">${fmtDuration(s.sponsorSeconds)}</div><div class="l">of sponsor reads skipped</div></div>
    <div class="card stat"><div class="n">${fmtNum(s.ytPruned)}</div><div class="l">YouTube ad payloads removed</div></div>
    <div class="card stat"><div class="n">${fmtNum(s.ai || 0)}</div><div class="l">ads the lists missed, caught by AI</div></div>
  </div>
  <h2>Filter engine</h2>
  <div class="box">
    ${settingRow('g-enabled', 'Blocking everywhere', 'The master switch. Per-site switches are in the toolbar popup.', d.settings.enabled)}
    <div class="row"><div class="grow"><div class="t">${fmtNum(totalRules)} rules from ${Object.values(d.settings.lists).filter(Boolean).length + d.settings.customLists.filter((c) => c.enabled).length} lists</div>
      <div class="d">${e.updating ? 'Updating now…' : `Built ${fmtAgo(e.builtAt)} (${e.source === 'bundled' ? 'bundled snapshot' : e.source === 'cache' ? 'last download' : 'fresh download'}), loaded in ${e.loadMs} ms. ${e.lastUpdate ? `Last checked for updates ${fmtAgo(e.lastUpdate)}.` : 'First update check runs a minute after the browser starts.'}`}
      ${e.lastError ? `<div class="err">${esc(e.lastError)}</div>` : ''}</div></div>
      <button class="primary" id="upd" ${e.updating ? 'disabled' : ''}>Update lists now</button></div>
  </div>
  <div class="bar" style="margin-top:14px"><button class="ghost" id="resetStats">Reset counters</button></div>`;
}

function viewLists(): string {
  const groups: [string, string][] = [['ads', 'Ads'], ['privacy', 'Privacy and tracking'], ['malware', 'Malware and scams'], ['annoyances', 'Annoyances: cookie notices, popups, social widgets']];
  const st = new Map(d.lists.map((l) => [l.id, l]));
  const row = (l: { id: string; title: string; url: string }, enabled: boolean, custom = false) => {
    const s = st.get(l.id);
    const rules = s?.network !== undefined ? `${fmtNum((s.network || 0) + (s.cosmetic || 0))} rules` : 'not loaded';
    const when = s?.fetchedAt ? `downloaded ${fmtAgo(s.fetchedAt)}` : 'from the bundled snapshot';
    return `<div class="row"><div class="grow"><div class="t">${esc(l.title)}</div>
      <div class="d">${enabled ? `${rules} · ${when}` : 'off'} · <a href="${esc(l.url)}" target="_blank" rel="noreferrer">source</a>${s?.error ? ` · <span class="err">${esc(s.error)}</span>` : ''}</div></div>
      ${custom ? `<button class="ghost danger" data-del="${esc(l.id)}">Remove</button>` : ''}
      ${sw(`list-${l.id}`, enabled)}</div>`;
  };
  return `<h1>Filter lists</h1>
  <p class="lead">The same community lists uBlock Origin uses, plus a few extras. Changes rebuild the engine in the background; pages keep being protected meanwhile.</p>
  <div class="bar"><button class="primary" id="updAll" ${d.engine.updating ? 'disabled' : ''}>${d.engine.updating ? 'Updating…' : 'Download fresh copies now'}</button>
    <span class="muted">Checked automatically every ${d.settings.updateEveryHours / 24} days; quick fixes every 12 hours.</span></div>
  ${groups.map(([g, title]) => `<h2>${title}</h2><div class="box">${d.catalog.filter((l) => l.group === g).map((l) => row(l, !!d.settings.lists[l.id])).join('')}</div>`).join('')}
  <h2>Your own lists</h2>
  <div class="box">${d.settings.customLists.map((c) => row(c, c.enabled, true)).join('') || '<div class="empty">None yet.</div>'}
    <div class="row"><input type="url" id="newList" class="grow" placeholder="https://example.com/filters.txt"><button id="addList">Add list</button></div></div>`;
}

function viewFeatures(): string {
  const s = d.settings;
  return `<h1>Features</h1>
  <p class="lead">Everything beyond plain blocking. All of it turns off on a site in Relaxed mode, and everything turns off on a site you switch off.</p>
  <h2>Blocking</h2><div class="box">
    ${settingRow('f-cosmetic', 'Hide ad boxes and leftovers', 'Removes the empty frames and placeholders that blocked ads leave behind.', s.cosmetic)}
    ${settingRow('f-scriptlets', 'Page fixes', 'Small patches from the filter lists that defuse ad and anti-adblock scripts, run before the page’s own code, even on strict sites.', s.scriptlets)}
    ${settingRow('f-badge', 'Show the count on the toolbar icon', '', s.badgeCount)}
  </div>
  <h2>AI ad hunter</h2><div class="box">
    ${settingRow('f-ai', 'Catch ads the filter lists miss', 'A small neural network runs on this computer, checks the boxes on each page for ad signs (an "Ad" or "Sponsored" label, standard ad sizes, ad-network frames and links), and hides the ones it is sure about. Nothing is sent anywhere. Undo is in the toolbar popup.', s.ai.enabled)}
    <div class="row"><div class="grow"><div class="t">Teaching it</div><div class="d">Every <b>undo</b> of an AI hide saves a "not an ad" example, and every element you hide with the picker saves an "ad it missed" example: just that box's signals, never page text, kept in this browser. <span id="fbCount">…</span> To use them, save the log (Log tab) and hand the file over for the next AI update.</div></div></div>
    <div class="row"><div class="grow"><div class="t">How sure it must be</div><div class="d">Careful hides less but almost never touches real content. Aggressive catches more.</div></div>
      <select id="f-aistrength"><option value="careful" ${s.ai.strength === 'careful' ? 'selected' : ''}>Careful</option><option value="balanced" ${s.ai.strength === 'balanced' ? 'selected' : ''}>Balanced</option><option value="aggressive" ${s.ai.strength === 'aggressive' ? 'selected' : ''}>Aggressive</option></select></div>
    ${s.ai.offSites.length ? `<div class="row"><div class="grow"><div class="t">Off on these sites</div><div class="d">${s.ai.offSites.map((x) => `${esc(x)} <button class="ghost" data-aion="${esc(x)}">turn back on</button>`).join(' ')}</div></div></div>` : ''}
  </div>
  <h2>YouTube</h2><div class="box">
    ${settingRow('f-ytprune', 'Remove ads from YouTube’s data', 'Deletes ad slots from the video and feed data before the player sees them.', s.youtube.prune)}
    ${settingRow('f-ytskip', 'Auto-skip any ad that gets through', 'Mutes it, clicks Skip, or jumps to its end.', s.youtube.autoSkip)}
    ${settingRow('f-sb', 'SponsorBlock', 'Skips in-video sponsor reads and the like, using community data from sponsor.ajay.app. Only the first 4 characters of a hash of the video ID are sent, so the server can’t tell what you’re watching.', s.youtube.sponsorBlock)}
    ${s.youtube.sponsorBlock && !d.sbConsent ? '<div class="row"><div class="grow"><div class="t">SponsorBlock lookups are waiting for your OK</div><div class="d">Firefox asks once before ${NAME} sends those 4 characters. Your own ✂ marks and promos found in captions work either way.</div></div><button class="primary" id="sbOn">Turn on</button></div>' : ''}
    <div class="cats">${SB_CATEGORIES.map(([id, label]) => `<label><input type="checkbox" data-sb="${id}" ${s.youtube.sbCategories.includes(id) ? 'checked' : ''}><span class="sw" style="background:${SBC[id]}"></span>${label}</label>`).join('')}</div>
    ${settingRow('f-sbmarkers', 'Show skippable parts on the progress bar', '', s.youtube.sbMarkers)}
    ${settingRow('f-promo', 'Skip promos SponsorBlock missed', 'Reads the video’s captions (loading them out of sight if CC is off, then putting CC back as it was) and skips parts that clearly sound like a sponsor read or self-promo. They show dashed on the progress bar. If it gets one wrong, Undo jumps back and it won’t skip that part again. Nothing is sent anywhere.', s.youtube.promoHints)}
    ${settingRow('f-shorts', 'Hide Shorts', 'Removes Shorts shelves, Shorts in search and feeds, and the Shorts tab.', s.youtube.hideShorts)}
    ${settingRow('f-endcards', 'Hide end-screen cards', 'The video thumbnails and channel buttons that cover the last seconds of a video.', s.youtube.hideEndCards)}
    <div class="row"><div class="grow"><div class="t">Preferred video quality</div><div class="d">Picks this (or the best below it) for every video. Auto lets YouTube decide.</div></div>
      <select id="f-quality">${[['auto', 'Auto'], ['hd2160', '2160p (4K)'], ['hd1440', '1440p'], ['hd1080', '1080p'], ['hd720', '720p'], ['large', '480p'], ['medium', '360p']].map(([v, l]) => `<option value="${v}" ${s.youtube.quality === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="row"><div class="grow"><div class="t">Parts you marked</div><div class="d">Use the ✂ button in the YouTube player: press it where a sponsor read or self-promo starts, again where it ends, and pick what it was. It's skipped for you from then on. <b>Share</b> sends it to SponsorBlock so it's skipped for everyone.</div><div id="sbLocal" class="d" style="margin-top:8px">…</div></div></div>
  </div>
  <h2>Annoyances</h2><div class="box">
    ${settingRow('f-cookies', 'Reject cookie banners automatically', 'Finds the consent popup and answers “reject all” for you, then hides what’s left.', s.cookies.autoReject)}
    ${settingRow('f-wall', 'Break “turn off your ad blocker” walls', 'Removes the overlay and unlocks scrolling when a site covers itself up.', s.annoyances.wallBreaker)}
    ${settingRow('f-sticky', 'Close floating video players', 'Hides the little autoplay video boxes that follow you down news articles.', s.annoyances.stickyVideo)}
  </div>
  <h2>Privacy</h2><div class="box">
    ${settingRow('f-clean', 'Strip tracking tags from links', 'Removes utm_, fbclid, gclid and friends, both when you navigate and when you copy a link.', s.privacy.cleanUrls)}
    ${settingRow('f-unwrap', 'Skip redirect wrappers', 'Google, Facebook, Reddit, LinkedIn, Steam and other “you are leaving” hops go straight to the destination. Work email security scanners are left alone.', s.privacy.unwrapRedirects)}
    ${settingRow('f-uncloak', 'Unmask disguised trackers', 'Looks up the real host behind a site’s own subdomains, and blocks trackers hiding there.', s.privacy.uncloak)}
    ${settingRow('f-ref', 'Trim referrers', 'Other sites only see which site you came from, never the exact page.', s.privacy.trimReferrer)}
  </div>`;
}

const SBC: Record<string, string> = { sponsor: '#00d400', selfpromo: '#ffff00', interaction: '#cc00ff', intro: '#00ffff', outro: '#0202ed', preview: '#008fd6', filler: '#7300ff', music_offtopic: '#ff9900' };

function viewSites(): string {
  const entries = Object.entries(d.settings.sites).sort((a, b) => a[0].localeCompare(b[0]));
  const label = (m: SiteMode) => (m === 'off' ? 'Off' : m === 'relaxed' ? 'Relaxed' : 'On');
  return `<h1>Sites</h1>
  <p class="lead">Sites where you turned blocking down. <b>Relaxed</b> keeps ads and trackers blocked but skips page fixes, hiding and cookie handling. <b>Off</b> does nothing at all.</p>
  <div class="box">${entries.map(([site, r]) => `<div class="row"><div class="grow"><div class="t">${esc(site)}</div><div class="d">${label(r.mode)}${r.until ? ` until ${new Date(r.until).toLocaleString()}` : ''}</div></div>
    <select data-site="${esc(site)}"><option value="relaxed" ${r.mode === 'relaxed' ? 'selected' : ''}>Relaxed</option><option value="off" ${r.mode === 'off' ? 'selected' : ''}>Off</option></select>
    <button class="ghost danger" data-unsite="${esc(site)}">Remove</button></div>`).join('') || '<div class="empty">No exceptions. Every site gets full blocking.</div>'}
  <div class="row"><input type="text" id="newSite" class="grow" placeholder="example.com"><select id="newSiteMode"><option value="off">Off</option><option value="relaxed">Relaxed</option></select><button id="addSite">Add</button></div></div>`;
}

function viewFilters(): string {
  return `<h1>My filters</h1>
  <p class="lead">Your own rules, in the same syntax as uBlock Origin. Rules you make with the element picker land here. They take effect as soon as you save, no reload of the lists needed.</p>
  <textarea class="filters" id="myf" spellcheck="false" placeholder="! Examples&#10;||ads.example.com^&#10;example.com##.sidebar-promo&#10;@@||cdn.example.com/needed.js$script">${esc(d.settings.myFilters)}</textarea>
  <div class="bar" style="margin-top:12px"><button class="primary" id="saveF">Save</button><span class="muted" id="fcount"></span></div>`;
}

// ---------------------------------------------------------------------------
// Log: every entry becomes one plain sentence plus the rule that caused it.
// ---------------------------------------------------------------------------
const NOUN: Record<string, string> = {
  script: 'script', image: 'image', imageset: 'image', xmlhttprequest: 'data request', sub_frame: 'embedded frame',
  stylesheet: 'stylesheet', font: 'font', media: 'video or audio', ping: 'tracking ping', beacon: 'tracking beacon',
  main_frame: 'page', websocket: 'live connection', object: 'plugin', csp_report: 'report', other: 'request',
  speculative: 'preload', web_manifest: 'app manifest', xslt: 'stylesheet',
};
const aOrAn = (w: string) => (/^[aeiou]/i.test(w) ? `an ${w}` : `a ${w}`);
function hostOf(u?: string): string { try { return u ? new URL(u).hostname : ''; } catch { return ''; } }
function listName(id?: string): string {
  if (!id) return '';
  if (id === 'my-filters') return 'My filters';
  return d.catalog.find((l) => l.id === id)?.title || d.settings.customLists.find((c) => c.id === id)?.title || id;
}

function sentence(e: LogEntry): string {
  const host = esc(hostOf(e.url));
  const what = aOrAn(NOUN[e.type || 'other'] || 'request');
  switch (e.kind) {
    case 'block': return `Blocked ${what} from <b>${host}</b>`;
    case 'redirect': return `Swapped ${what} from <b>${host}</b> for a harmless stand-in`;
    case 'strict': return `Stopped a visit to <b>${host}</b>`;
    case 'clean': return `Stripped tracking tags from a link to <b>${host}</b>`;
    case 'unwrap': return `Skipped a tracking redirect through <b>${host}</b>`;
    case 'uncloak': return `Blocked <b>${host}</b>, a tracker disguised as part of the site (really ${esc(e.detail || '')})`;
    case 'csp': return `Restricted what <b>${host}</b> is allowed to load`;
    case 'html': return `Removed ad code from the page HTML of <b>${host}</b>`;
    case 'allow': return `Allowed ${what} from <b>${host}</b>`;
    case 'exception': return `Allowed ${what} from <b>${host}</b> because an exception rule says it’s needed`;
    case 'ai': return `AI hid a likely ad that no filter list caught: ${esc(e.detail || '')}`;
    case 'popup': return e.type === 'popup' ? `Closed a pop-up ad to <b>${host}</b>` : `Stopped the page being sent to an ad at <b>${host}</b>`;
    case 'consent': case 'sponsor': case 'ytprune': case 'note': {
      const t = esc(e.detail || '');
      return t.charAt(0).toUpperCase() + t.slice(1);
    }
    default: return esc(e.kind);
  }
}

function why(e: LogEntry): string {
  const parts: string[] = [];
  if (e.filter) parts.push(`Rule <code>${esc(e.filter)}</code>${e.list ? ` from ${esc(listName(e.list))}` : ''}`);
  if ((e.kind === 'clean' || e.kind === 'unwrap') && e.detail) parts.push(`now ${esc(e.detail)}`);
  if (e.kind === 'redirect' && e.detail) parts.push(`stand-in: ${esc(e.detail)}`);
  if (e.url && e.kind !== 'note') parts.push(`<span title="${esc(e.url)}">${esc(e.url.length > 140 ? `${e.url.slice(0, 140)}…` : e.url)}</span>`);
  return parts.join(' · ');
}

function logRow(e: LogEntry): string {
  const time = new Date(e.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `<div class="row" data-kind="${e.kind}"><span class="when">${time}</span><span class="k ${e.kind}"></span><div class="grow"><div>${sentence(e)}</div><div class="why">${why(e)}</div></div></div>`;
}

let logFilter = 'blocked';
let logSearch = '';
const BLOCKED_KINDS = new Set(['block', 'redirect', 'strict', 'uncloak', 'csp', 'html']);
const DONE_KINDS = new Set(['clean', 'unwrap', 'consent', 'sponsor', 'ytprune', 'ai', 'note']);
function keep(e: LogEntry): boolean {
  if (logTab !== 'all' && e.tabId !== logTab) return false;
  if (logFilter === 'blocked' && !BLOCKED_KINDS.has(e.kind)) return false;
  if (logFilter === 'done' && !DONE_KINDS.has(e.kind)) return false;
  if (logFilter === 'allowed' && e.kind !== 'allow' && e.kind !== 'exception') return false;
  if (logSearch && !`${e.url} ${e.filter} ${e.detail}`.toLowerCase().includes(logSearch)) return false;
  return true;
}

async function viewLog(): Promise<string> {
  const tabs = await browser.tabs.query({});
  const opts = tabs.filter((t) => /^https?:/.test(t.url || '')).map((t) => `<option value="${t.id}" ${logTab === t.id ? 'selected' : ''}>${esc((t.title || t.url || '').slice(0, 60))}</option>`).join('');
  return `<h1>Log</h1>
  <p class="lead">What happened, in plain words, and which rule did it. Allowed requests are only recorded while this page is open.</p>
  <div class="bar">
    <select id="logTab"><option value="all">All tabs</option>${opts}</select>
    <select id="logKind"><option value="blocked" ${logFilter === 'blocked' ? 'selected' : ''}>Blocked</option><option value="done" ${logFilter === 'done' ? 'selected' : ''}>Cleaned, skipped, rejected</option><option value="allowed" ${logFilter === 'allowed' ? 'selected' : ''}>Allowed</option><option value="all" ${logFilter === 'all' ? 'selected' : ''}>Everything</option></select>
    <input type="search" id="logQ" placeholder="Search" value="${esc(logSearch)}">
    <button class="ghost" id="logClear">Clear view</button>
    <button class="primary" id="logSave" title="Saves a file you can hand over to diagnose a problem. It lists recent page and request addresses, plus your AI corrections.">Save log</button>
  </div>
  <div class="box log" id="logBox"><div class="empty">Loading…</div></div>`;
}

async function fillLog(): Promise<void> {
  const box = document.getElementById('logBox');
  if (!box) return;
  const entries = await send<LogEntry[]>({ type: 'log:get' });
  const shown = entries.filter(keep).reverse().slice(0, 600);
  box.innerHTML = shown.map(logRow).join('') || '<div class="empty">Nothing yet. Browse a little and it’ll show up here.</div>';
  if (!logPort) {
    logPort = browser.runtime.connect({ name: 'logger' });
    logPort.onMessage.addListener((e) => {
      const entry = e as LogEntry;
      const b = document.getElementById('logBox');
      if (!b || !keep(entry)) return;
      b.querySelector('.empty')?.remove();
      b.insertAdjacentHTML('afterbegin', logRow(entry));
      while (b.children.length > 600) b.lastElementChild?.remove();
    });
  }
}

function viewAbout(): string {
  return `<h1>Backup &amp; about</h1>
  <h2>Copy to your other device</h2>
  <div class="box"><div class="row"><div class="grow"><div class="t">Phone ↔ computer, no account</div>
    <div class="d">Makes a link holding your settings, site switches, My filters and the YouTube parts you marked. Scan the code with your phone’s camera (open it in Firefox), or send the link to yourself any way you like. The other device shows exactly what would change before it imports anything. Your settings ride in the part after “#”, which browsers never send to any server.</div></div>
    <button id="xferMake">Make link</button></div>
    <div id="xferOut" hidden style="padding:4px 0 12px">
      <div id="xferQr" style="background:#fff;padding:10px;border-radius:10px;display:inline-block;max-width:100%"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button id="xferCopy">Copy link</button><button id="xferShare" class="ghost" hidden>Share…</button></div>
    </div>
    <div class="row"><div class="grow"><div class="t">Got a link or code from your other device?</div><div class="d">Paste it here.</div>
      <input id="xferPaste" type="text" placeholder="https://…/sync.html#gr1.…" style="width:100%;margin-top:6px" spellcheck="false" autocomplete="off"></div>
      <button id="xferGo">Continue</button></div>
  </div>
  <h2>Backup</h2>
  <div class="box"><div class="row"><div class="grow"><div class="t">Export settings</div><div class="d">Lists, features, site rules and My filters, as one JSON file.</div></div><button id="exp">Export</button></div>
  <div class="row"><div class="grow"><div class="t">Import settings</div><div class="d">Replaces your current settings.</div></div><input type="file" id="imp" accept="application/json,.json" hidden><button id="impBtn">Import…</button></div></div>
  <h2>About</h2>
  <div class="box"><div class="row"><div class="grow"><div class="t">${NAME} ${esc(d.version)}</div>
  <div class="d">Built on Ghostery’s open-source filter engine (MPL-2.0) and DuckDuckGo’s autoconsent (MPL-2.0). Page fixes come from uBlock Origin’s scriptlets (GPLv3). Filter lists belong to their authors: uBlock Origin, EasyList, AdGuard, Peter Lowe, malware-filter. SponsorBlock data by sponsor.ajay.app (CC BY-NC-SA 4.0).</div></div></div></div>`;
}

/** Firefox's own data-consent prompt for SponsorBlock lookups. Must run from a click. */
async function askSbConsent(): Promise<void> {
  let ok = false;
  try { ok = await browser.permissions.request({ data_collection: ['browsingActivity'] } as unknown as browser.permissions.Permissions); } catch { ok = false; }
  toast(ok ? 'SponsorBlock skipping is on' : 'Left off. You can turn it on any time in Features.');
  await render();
}

function viewWelcome(): string {
  const on = !!d.sbConsent;
  return `<h1>You’re set</h1>
  <p class="lead">${NAME} is already blocking ads and trackers, rejecting cookie banners, cleaning tracking tags off links, and skipping promos it finds in YouTube captions. There’s nothing to set up.</p>
  <div class="card welcome">
    <h2 style="margin-top:0">Skip sponsor reads on YouTube</h2>
    <p>SponsorBlock is a community-made list of sponsor reads, intros and “like and subscribe” bits in millions of videos. To look a video up, ${NAME} sends SponsorBlock the first 4 characters of a scrambled (hashed) version of the video’s ID. Thousands of videos share those 4 characters, so SponsorBlock can’t tell what you’re watching, and nothing else about you is sent. Firefox counts this as browsing activity, so it asks you first.</p>
    ${on
      ? '<p class="ok"><b>SponsorBlock skipping is on.</b></p>'
      : '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button class="primary" id="sbOn">Turn on SponsorBlock skipping</button><a href="#overview">Not now</a></div>'}
    <p class="d" style="margin-top:12px">You can change this any time under Features.</p>
  </div>
  <h2>Good to know</h2>
  <div class="cards">
    <div class="card"><div class="t"><b>Site broken?</b></div><div class="d">Click the toolbar button and press “Site broken? Fix it”. It relaxes blocking for that site only.</div></div>
    <div class="card"><div class="t"><b>Hide anything</b></div><div class="d">“Hide an element” in the toolbar button: click the thing you want gone, then “Hide it for good”.</div></div>
    <div class="card"><div class="t"><b>Phone and computer</b></div><div class="d">Backup &amp; about makes a link or QR code that copies your setup to your other device. No account.</div></div>
  </div>`;
}

interface XferPreview { from: string; at: number; changes: string[]; notes: string[] }
async function viewImport(): Promise<string> {
  const p = await send<XferPreview | null>({ type: 'sync:pending' });
  if (!p) return `<h1>Import from your other device</h1><p class="lead">Nothing waiting to import. Open a “copy to another device” link, or paste one under Backup &amp; about.</p>`;
  const items = [...p.changes, ...p.notes];
  return `<h1>Import from ${esc(p.from)}</h1>
  <p class="lead">Made ${new Date(p.at).toLocaleString()}. Here’s what importing would change on this device. Things you already have here (site switches, filters, marked parts) are kept; theirs are added.</p>
  <div class="box">${items.length ? items.map((x) => `<div class="row"><div class="grow"><div class="d">${esc(x)}</div></div></div>`).join('') : '<div class="row"><div class="grow"><div class="d">Nothing would change: both devices already match.</div></div></div>'}</div>
  <div style="display:flex;gap:10px;margin-top:16px"><button id="xferApply" class="primary">Import</button><button id="xferCancel" class="ghost">Cancel</button></div>`;
}

async function wireTransfer(): Promise<void> {
  let link = '';
  on('xferMake', 'click', async () => {
    const r = await send<{ code: string; link: string }>({ type: 'sync:make' });
    link = r.link;
    const box = document.getElementById('xferQr')!;
    // A phone camera reads up to roughly 2,900 characters; past that, the link still works.
    if (link.length <= 2900) {
      const qr = qrcode(0, 'L');
      qr.addData(link, 'Byte');
      qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
      const svg = box.querySelector('svg');
      if (svg) { svg.setAttribute('width', String(Math.min(320, qr.getModuleCount() * 4 + 16))); svg.removeAttribute('height'); svg.style.display = 'block'; svg.style.maxWidth = '100%'; svg.style.height = 'auto'; }
      box.hidden = false;
    } else {
      box.textContent = 'Too much to fit in a scannable code. Use Copy link instead.';
      box.style.background = 'transparent';
    }
    document.getElementById('xferOut')!.hidden = false;
    const share = document.getElementById('xferShare') as HTMLButtonElement;
    share.hidden = typeof navigator.share !== 'function';
  });
  on('xferCopy', 'click', async () => {
    try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { toast('Couldn’t copy; long-press the code instead'); }
  });
  on('xferShare', 'click', () => { void navigator.share?.({ title: `${NAME} settings`, url: link }).catch(() => {}); });
  on('xferGo', 'click', async () => {
    const code = findCode((document.getElementById('xferPaste') as HTMLInputElement).value);
    if (!code || !(await send<boolean>({ type: 'sync:paste', code }))) { toast('That isn’t a GetReckedAds link or code'); return; }
    location.hash = 'import';
  });
  on('xferApply', 'click', async () => {
    const r = await send<{ ok: boolean; message: string }>({ type: 'sync:apply' });
    toast(r.message);
    location.hash = 'overview';
  });
  on('xferCancel', 'click', async () => { await send({ type: 'sync:cancel' }); location.hash = 'overview'; });
}

// ---------------------------------------------------------------------------
async function render(): Promise<void> {
  const [name, arg] = (location.hash.slice(1) || 'overview').split(':');
  tab = name;
  if (tab === 'log' && arg) logTab = Number(arg);
  document.querySelectorAll('.side a').forEach((a) => a.classList.toggle('active', (a as HTMLElement).dataset.tab === tab));
  await refresh();
  const views: Record<string, () => string | Promise<string>> = {
    overview: viewOverview, lists: viewLists, features: viewFeatures, sites: viewSites, filters: viewFilters, log: viewLog, about: viewAbout, import: viewImport, welcome: viewWelcome,
  };
  content.innerHTML = await (views[tab] || viewOverview)();
  document.getElementById('ver')!.textContent = `v${d.version}`;
  wire();
  void wireTransfer();
  on('sbOn', 'click', () => { void askSbConsent(); });
  if (tab === 'log') await fillLog();
  else if (logPort) { logPort.disconnect(); logPort = null; }
}

interface LocalSeg { start: number; end: number; category: string; uuid: string; shared?: boolean }
async function fillLocalSegments(): Promise<void> {
  const box = document.getElementById('sbLocal');
  if (!box) return;
  const store = await send<Record<string, LocalSeg[]>>({ type: 'yt:local' });
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const label = Object.fromEntries(SB_CATEGORIES) as Record<string, string>;
  const rows = Object.entries(store).flatMap(([vid, segs]) => segs.map((g) => ({ vid, g })));
  if (!rows.length) { box.textContent = 'None yet.'; return; }
  box.innerHTML = rows.map(({ vid, g }) => `<div style="display:flex;gap:10px;align-items:center;padding:4px 0">
    <a href="https://www.youtube.com/watch?v=${esc(vid)}&t=${Math.floor(g.start)}s" target="_blank" rel="noreferrer">${esc(vid)}</a>
    <span>${esc(label[g.category] || g.category)} ${mmss(g.start)}–${mmss(g.end)}</span>
    ${g.shared ? '<span class="muted">shared</span>' : `<button class="ghost" data-share="${esc(vid)}|${esc(g.uuid)}">Share</button>`}
    <button class="ghost danger" data-unmark="${esc(vid)}|${esc(g.uuid)}">Remove</button></div>`).join('');
  box.querySelectorAll<HTMLButtonElement>('[data-share]').forEach((b) => b.addEventListener('click', async () => {
    const [videoId, uuid] = b.dataset.share!.split('|');
    b.disabled = true;
    const r = await send<{ ok: boolean; message: string }>({ type: 'yt:share', videoId, uuid });
    toast(r.message);
    void fillLocalSegments();
  }));
  box.querySelectorAll<HTMLButtonElement>('[data-unmark]').forEach((b) => b.addEventListener('click', async () => {
    const [videoId, uuid] = b.dataset.unmark!.split('|');
    await send({ type: 'yt:unmark', videoId, uuid });
    toast('Removed');
    void fillLocalSegments();
  }));
}

function on(id: string, ev: string, fn: (e: Event) => void): void {
  document.getElementById(id)?.addEventListener(ev, fn);
}
function bindSwitch(id: string, mut: (s: Settings, v: boolean) => void): void {
  on(id, 'change', (e) => { void save((s) => mut(s, (e.target as HTMLInputElement).checked)); });
}

function wire(): void {
  bindSwitch('g-enabled', (s, v) => { s.enabled = v; });
  const read = document.getElementById('wread');
  content.querySelectorAll<HTMLElement>('.wbar').forEach((b) => {
    const show = () => { if (read) read.textContent = b.dataset.read || ''; };
    b.addEventListener('mouseenter', show);
    b.addEventListener('click', show);
  });
  on('upd', 'click', async () => { toast('Checking lists…'); await send({ type: 'lists:update', refetch: false }); await render(); toast('Lists are up to date'); });
  on('updAll', 'click', async () => { toast('Downloading lists…'); const b = document.getElementById('updAll') as HTMLButtonElement; b.disabled = true; await send({ type: 'lists:update', refetch: true }); await render(); toast('Lists downloaded and rebuilt'); });
  on('resetStats', 'click', async () => { await send({ type: 'stats:reset' }); await render(); });
  content.querySelectorAll<HTMLInputElement>('input[id^="list-"]').forEach((i) => i.addEventListener('change', () => {
    const id = i.id.slice(5);
    void save((s) => {
      if (id in s.lists) s.lists[id] = i.checked;
      const c = s.customLists.find((x) => x.id === id);
      if (c) c.enabled = i.checked;
    }, 'Saved. Rebuilding in the background…');
  }));
  on('addList', 'click', () => {
    const v = (document.getElementById('newList') as HTMLInputElement).value.trim();
    if (!/^https:\/\//.test(v)) { toast('Use an https:// address'); return; }
    void save((s) => { s.customLists.push({ id: `custom-${Date.now().toString(36)}`, url: v, title: new URL(v).hostname + new URL(v).pathname, enabled: true }); }, 'Added. Downloading…').then(render);
  });
  content.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => b.addEventListener('click', () => {
    void save((s) => { s.customLists = s.customLists.filter((c) => c.id !== b.dataset.del); }, 'Removed').then(render);
  }));
  bindSwitch('f-cosmetic', (s, v) => { s.cosmetic = v; });
  bindSwitch('f-scriptlets', (s, v) => { s.scriptlets = v; });
  bindSwitch('f-badge', (s, v) => { s.badgeCount = v; });
  bindSwitch('f-ai', (s, v) => { s.ai.enabled = v; });
  const fb = document.getElementById('fbCount');
  if (fb) void send<number>({ type: 'ai:feedbackCount' }).then((n) => { fb.textContent = n ? `${n} saved so far.` : 'None saved yet.'; });
  on('f-aistrength', 'change', (e) => { void save((s) => { s.ai.strength = (e.target as HTMLSelectElement).value as Settings['ai']['strength']; }); });
  content.querySelectorAll<HTMLButtonElement>('[data-aion]').forEach((b) => b.addEventListener('click', () => {
    void save((s) => { s.ai.offSites = s.ai.offSites.filter((x) => x !== b.dataset.aion); }, 'AI is back on there').then(render);
  }));
  bindSwitch('f-ytprune', (s, v) => { s.youtube.prune = v; });
  bindSwitch('f-ytskip', (s, v) => { s.youtube.autoSkip = v; });
  bindSwitch('f-sb', (s, v) => { s.youtube.sponsorBlock = v; });
  bindSwitch('f-sbmarkers', (s, v) => { s.youtube.sbMarkers = v; });
  bindSwitch('f-promo', (s, v) => { s.youtube.promoHints = v; });
  bindSwitch('f-shorts', (s, v) => { s.youtube.hideShorts = v; });
  bindSwitch('f-endcards', (s, v) => { s.youtube.hideEndCards = v; });
  on('f-quality', 'change', (e) => { void save((s) => { s.youtube.quality = (e.target as HTMLSelectElement).value; }); });
  void fillLocalSegments();
  bindSwitch('f-cookies', (s, v) => { s.cookies.autoReject = v; });
  bindSwitch('f-wall', (s, v) => { s.annoyances.wallBreaker = v; });
  bindSwitch('f-sticky', (s, v) => { s.annoyances.stickyVideo = v; });
  bindSwitch('f-clean', (s, v) => { s.privacy.cleanUrls = v; });
  bindSwitch('f-unwrap', (s, v) => { s.privacy.unwrapRedirects = v; });
  bindSwitch('f-uncloak', (s, v) => { s.privacy.uncloak = v; });
  bindSwitch('f-ref', (s, v) => { s.privacy.trimReferrer = v; });
  content.querySelectorAll<HTMLInputElement>('[data-sb]').forEach((i) => i.addEventListener('change', () => {
    void save((s) => {
      const set = new Set(s.youtube.sbCategories);
      if (i.checked) set.add(i.dataset.sb as never); else set.delete(i.dataset.sb as never);
      s.youtube.sbCategories = [...set];
    });
  }));
  content.querySelectorAll<HTMLSelectElement>('[data-site]').forEach((sel) => sel.addEventListener('change', () => {
    void save((s) => { s.sites[sel.dataset.site!] = { mode: sel.value as SiteMode }; });
  }));
  content.querySelectorAll<HTMLButtonElement>('[data-unsite]').forEach((b) => b.addEventListener('click', () => {
    void save((s) => { delete s.sites[b.dataset.unsite!]; }, 'Full blocking restored there').then(render);
  }));
  on('addSite', 'click', () => {
    const v = (document.getElementById('newSite') as HTMLInputElement).value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
    const m = (document.getElementById('newSiteMode') as HTMLSelectElement).value as SiteMode;
    if (!v) return;
    void save((s) => { s.sites[v] = { mode: m }; }).then(render);
  });
  const myf = document.getElementById('myf') as HTMLTextAreaElement | null;
  const countRules = () => {
    if (!myf) return;
    const n = myf.value.split('\n').filter((l) => l.trim() && !l.trim().startsWith('!')).length;
    document.getElementById('fcount')!.textContent = `${n} rule${n === 1 ? '' : 's'}`;
  };
  countRules();
  myf?.addEventListener('input', countRules);
  on('saveF', 'click', () => { void save((s) => { s.myFilters = myf!.value; }, 'Saved and applied'); });
  on('logTab', 'change', (e) => { const v = (e.target as HTMLSelectElement).value; logTab = v === 'all' ? 'all' : Number(v); void fillLog(); });
  on('logKind', 'change', (e) => { logFilter = (e.target as HTMLSelectElement).value; void fillLog(); });
  on('logQ', 'input', (e) => { logSearch = (e.target as HTMLInputElement).value.toLowerCase(); void fillLog(); });
  on('logSave', 'click', async () => {
    const data = await send({ type: 'log:export' });
    downloadJson(data, `getreckedads-log-${stamp()}.json`);
    toast('Log saved to your Downloads');
  });
  on('logClear', 'click', () => { const b = document.getElementById('logBox'); if (b) b.innerHTML = '<div class="empty">Cleared. New entries will appear here.</div>'; });
  on('exp', 'click', () => {
    const blob = new Blob([JSON.stringify(d.settings, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `getreckedads-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  on('impBtn', 'click', () => document.getElementById('imp')?.click());
  on('imp', 'change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      await send({ type: 'dash:save', settings: parsed });
      toast('Settings imported');
      await render();
    } catch { toast('That file isn’t a settings backup'); }
  });
}

addEventListener('hashchange', () => { void render(); });
void render();
setInterval(async () => {
  if (tab !== 'overview' && tab !== 'lists') return;
  if (document.activeElement && document.activeElement !== document.body) return;
  const wasUpdating = d?.engine.updating;
  await refresh();
  if (wasUpdating || d.engine.updating) await render();
}, 2000);
