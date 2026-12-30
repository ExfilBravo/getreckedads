// webRequest: blocking, redirects to neutered resources, tracking-parameter
// removal, CNAME uncloaking, CSP/HTML filtering and referrer trimming.
import { Request } from '@ghostery/adblocker';
import { filterRequestHTML, updateResponseHeadersWithCSP } from '@ghostery/adblocker-webextension';
import { getDomain } from 'tldts-experimental';
import { mayBlockPage } from '../shared/pagerule';
import { engineReady, getEngine, filterSource } from './engine';
import { settings, siteMode } from './settings-store';
import { addLog, countBlocked, resetTab, tabState, stats } from './tabs';
import { cleanUrl, unwrapUrl, trimmedReferer, resolveCname, cachedCname, isIp } from './privacy';
import { ensureScriptlets } from './scriptlets';
import { maybePruneYouTube, maybeCaptureCaptions } from './youtube';
import { checkPopup } from './popups';

type Details = browser.webRequest._OnBeforeRequestDetails;
type BlockingResponse = browser.webRequest.BlockingResponse;

export let loggerActive = false;
export function setLoggerActive(on: boolean): void { loggerActive = on; }

// Navigations the user explicitly let through from the "blocked page" screen.
const strictBypass = new Map<string, number>();
export function allowOnce(url: string): void { strictBypass.set(url, Date.now() + 60_000); }

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ''; }
}

export function topUrlOf(d: { type: string; url: string; frameAncestors?: { url: string }[]; documentUrl?: string; originUrl?: string }): string {
  if (d.type === 'main_frame') return d.url;
  const fa = d.frameAncestors;
  if (fa && fa.length) return fa[fa.length - 1].url;
  return d.documentUrl || d.originUrl || '';
}

function describe(f: { toString(): string; getId(): number } | undefined): { filter?: string; list?: string } {
  if (!f) return {};
  return { filter: f.toString(), list: filterSource(f.getId()) };
}

function toRequest(d: Details, url = d.url): Request {
  const sourceUrl = d.type === 'main_frame' ? undefined : (d.documentUrl || d.originUrl);
  return Request.fromRawDetails({
    requestId: d.requestId,
    tabId: d.tabId,
    type: d.type as never,
    url,
    ...(sourceUrl ? { sourceUrl } : {}),
    _originalRequestDetails: d,
  });
}

function onBeforeRequest(d: Details): BlockingResponse | Promise<BlockingResponse> {
  if (!getEngine()) return engineReady.then(() => handle(d));
  return handle(d);
}

function handle(d: Details): BlockingResponse | Promise<BlockingResponse> {
  const engine = getEngine();
  if (!engine) return {};
  const s = settings();
  const isMain = d.type === 'main_frame';
  const isFrame = isMain || d.type === 'sub_frame';
  // Ad pop-ups and page-driven ad redirects (before the tab's state resets).
  if (isMain && d.originUrl) {
    const popup = checkPopup(d, engine);
    if (popup) return popup;
  }
  if (isMain && d.tabId >= 0) { resetTab(d.tabId, d.url); if (__TEST__) addLog({ kind: "note", tabId: d.tabId, detail: `reset for ${d.url}` }); }

  const topUrl = topUrlOf(d);
  const topHost = hostOf(topUrl);
  const mode = siteMode(topHost);
  if (mode === 'off') return {};

  const full = mode === 'on';
  if (isMain && full && s.privacy.unwrapRedirects) {
    const target = unwrapUrl(d.url);
    if (target) {
      addLog({ kind: 'unwrap', tabId: d.tabId, type: d.type, url: d.url, detail: target });
      stats.cleaned++;
      return { redirectUrl: target };
    }
  }

  const host = hostOf(d.url);
  const req = toRequest(d);
  if (!req.isSupported) return {};
  const res = engine.match(req);

  const pageRule = isMain && res.match ? [...engine.matchAll(req)].find(mayBlockPage) : undefined;
  if (isMain ? pageRule : res.match) {
    if (isMain) {
      const bypass = strictBypass.get(d.url);
      if (bypass && bypass > Date.now()) return {};
      addLog({ kind: 'strict', tabId: d.tabId, type: d.type, url: d.url, ...describe(pageRule) });
      countBlocked(d.tabId, d.url);
      const page = browser.runtime.getURL(`blocked.html#${encodeURIComponent(JSON.stringify({ url: d.url, ...describe(pageRule) }))}`);
      // Firefox refuses to redirect a page to an extension page that websites can't
      // open themselves (the tab stays blank), so stop the load and send the tab
      // there. No `loadReplace`: with it, Firefox for Android loads the site anyway.
      if (d.tabId >= 0) void browser.tabs.update(d.tabId, { url: page }).catch((e) => console.warn('blocked page', e));
      return { cancel: true };
    }
    if (res.redirect) {
      addLog({ kind: 'redirect', tabId: d.tabId, type: d.type, url: d.url, detail: res.redirect.filename, ...describe(res.filter) });
      countBlocked(d.tabId, d.url);
      const r = res.redirect;
      return { redirectUrl: r.contentType.includes('javascript') ? browser.runtime.getURL(`redirects/${r.filename}`) : r.dataUrl };
    }
    addLog({ kind: 'block', tabId: d.tabId, type: d.type, url: d.url, ...describe(res.filter) });
    countBlocked(d.tabId, d.url);
    return { cancel: true };
  }

  if (full && res.rewrite?.url && res.rewrite.url !== d.url) {
    addLog({ kind: 'clean', tabId: d.tabId, type: d.type, url: d.url, detail: res.rewrite.url, ...describe(res.filter) });
    if (d.tabId >= 0) tabState(d.tabId).cleaned++;
    stats.cleaned++;
    return { redirectUrl: res.rewrite.url };
  }

  if (isMain && full && s.privacy.cleanUrls) {
    const cleaned = cleanUrl(d.url);
    if (cleaned) {
      addLog({ kind: 'clean', tabId: d.tabId, type: d.type, url: d.url, detail: cleaned, filter: 'built-in tracking-parameter rules' });
      if (d.tabId >= 0) tabState(d.tabId).cleaned++;
      stats.cleaned++;
      return { redirectUrl: cleaned };
    }
  }

  if (res.exception && loggerActive) addLog({ kind: 'exception', tabId: d.tabId, type: d.type, url: d.url, ...describe(res.exception) });

  const pending: Promise<unknown>[] = [];
  if (isFrame && host) pending.push(ensureScriptlets(host, getDomain(host) || host, topHost, d.tabId));
  if (full && s.youtube.prune) maybePruneYouTube(d);
  if (full && s.youtube.promoHints) maybeCaptureCaptions(d);

  // CNAME uncloaking: only first-party subresources can be disguised this way.
  if (full && s.privacy.uncloak && !isFrame && !res.exception && host && !isIp(host) && !(d as { proxyInfo?: unknown }).proxyInfo) {
    const td = getDomain(topHost) || topHost;
    const rd = getDomain(host) || host;
    if (td === rd && host !== td) {
      const check = (cname: string | null): BlockingResponse => {
        if (!cname) return {};
        const alt = new URL(d.url);
        alt.hostname = cname;
        const r2 = engine.match(toRequest(d, alt.toString()));
        if (r2.match && !r2.exception) {
          addLog({ kind: 'uncloak', tabId: d.tabId, type: d.type, url: d.url, detail: cname, ...describe(r2.filter) });
          countBlocked(d.tabId, d.url);
          if (d.tabId >= 0) tabState(d.tabId).uncloaked++;
          return { cancel: true };
        }
        return {};
      };
      const hit = cachedCname(host);
      if (hit !== undefined) {
        const r = check(hit);
        if (r.cancel) return r;
      } else {
        return Promise.all([resolveCname(host), ...pending]).then(([cname]) => check(cname as string | null));
      }
    }
  }

  if (loggerActive) addLog({ kind: 'allow', tabId: d.tabId, type: d.type, url: d.url });
  if (d.tabId >= 0) tabState(d.tabId).allowed++;
  if (pending.length) return Promise.all(pending).then(() => ({}));
  return {};
}

function onHeadersReceived(d: browser.webRequest._OnHeadersReceivedDetails): BlockingResponse {
  const engine = getEngine();
  if (!engine) return {};
  if (d.type !== 'main_frame' && d.type !== 'sub_frame') return {};
  const topHost = hostOf(topUrlOf(d));
  if (siteMode(topHost) !== 'on') return {};
  const req = toRequest(d as unknown as Details);
  if (!req.isSupported) return {};
  try {
    const html = engine.getHtmlFilters(req);
    if (html.length) {
      filterRequestHTML(browser.webRequest.filterResponseData as never, req as never, html);
      addLog({ kind: 'html', tabId: d.tabId, type: d.type, url: d.url, detail: `${html.length} HTML filter(s)` });
    }
  } catch (e) { console.warn('html filtering', e); }
  const csp = engine.getCSPDirectives(req);
  if (csp) {
    addLog({ kind: 'csp', tabId: d.tabId, type: d.type, url: d.url, detail: csp });
    return updateResponseHeadersWithCSP(d as never, csp) as BlockingResponse;
  }
  return {};
}

function onBeforeSendHeaders(d: browser.webRequest._OnBeforeSendHeadersDetails): BlockingResponse {
  const s = settings();
  if (!s.privacy.trimReferrer || !d.requestHeaders) return {};
  if (siteMode(hostOf(topUrlOf(d))) !== 'on') return {};
  const ref = d.requestHeaders.find((h) => h.name.toLowerCase() === 'referer');
  if (!ref?.value) return {};
  const trimmed = trimmedReferer(ref.value, d.url);
  if (!trimmed) return {};
  ref.value = trimmed;
  return { requestHeaders: d.requestHeaders };
}

export function initNet(): void {
  const filter = { urls: ['http://*/*', 'https://*/*'] };
  browser.webRequest.onBeforeRequest.addListener(onBeforeRequest as never, filter, ['blocking']);
  // Every blocking listener makes each matching request wait for a round trip
  // to this extension. CSP and HTML filtering only ever apply to documents.
  browser.webRequest.onHeadersReceived.addListener(onHeadersReceived as never, { ...filter, types: ['main_frame', 'sub_frame'] }, ['blocking', 'responseHeaders']);
  syncReferrerListener();
}

/** The referrer listener sees every request, so it is only attached while the feature is on. */
export function syncReferrerListener(): void {
  const s = settings();
  const want = s.enabled && s.privacy.trimReferrer;
  const has = browser.webRequest.onBeforeSendHeaders.hasListener(onBeforeSendHeaders as never);
  if (want && !has) browser.webRequest.onBeforeSendHeaders.addListener(onBeforeSendHeaders as never, { urls: ['http://*/*', 'https://*/*'] }, ['blocking', 'requestHeaders']);
  else if (!want && has) browser.webRequest.onBeforeSendHeaders.removeListener(onBeforeSendHeaders as never);
}
