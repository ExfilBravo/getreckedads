// Content script, every frame, document_start. Reports DOM features for
// generic hiding, applies procedural filters, breaks anti-adblock walls,
// closes floating video ads and cleans links before you click or copy them.
import { DOMMonitor } from '@ghostery/adblocker-content';
import { querySelectorAll, handlePseudoDirective, type AST } from '@ghostery/adblocker-extended-selectors';
import { cleanUrl, unwrapUrl } from '../shared/links';
import { startAiHunter } from './aihunter';

interface Extended { id: number; ast: AST; attribute?: string; directive?: AST }
interface StartResp {
  active: boolean;
  cosmetic: boolean;
  extended: Extended[];
  features: { wallBreaker: boolean; stickyVideo: boolean; cleanLinks: boolean; unwrapLinks: boolean; consent: boolean; ai: 'careful' | 'balanced' | 'aggressive' | null };
}

const w = window as unknown as { __grAdsCS?: boolean };
if (!w.__grAdsCS && /^https?:/.test(location.protocol)) {
  w.__grAdsCS = true;
  void boot();
}

async function boot(): Promise<void> {
  let resp: StartResp | undefined;
  try {
    resp = await browser.runtime.sendMessage({ type: 'cs:start', url: location.href });
  } catch { return; }
  if (!resp || !resp.active) return;
  watchLinkPresses();
  if (resp.cosmetic) startCosmetics(resp.extended || []);
  if (resp.features.cleanLinks || resp.features.unwrapLinks) startLinkCleaning(resp.features.cleanLinks, resp.features.unwrapLinks);
  if (window === window.top) {
    if (resp.features.consent) watchForConsentBanner();
    if (resp.features.wallBreaker) startWallBreaker();
    if (resp.features.stickyVideo) startStickyVideo();
    if (resp.features.ai) startAiHunter(resp.features.ai);
  }
}

// ---------------------------------------------------------------------------
// Cosmetic filtering
// ---------------------------------------------------------------------------
function startCosmetics(extended: Extended[]): void {
  let pendingFeatures: { classes: string[]; ids: string[]; hrefs: string[] } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    if (!pendingFeatures) return;
    const f = pendingFeatures;
    pendingFeatures = null;
    browser.runtime.sendMessage({ type: 'cs:dom', url: location.href, ...f }).catch(() => {});
  };
  const applyExtended = (roots: Element[]) => {
    if (!extended.length) return;
    for (const root of roots) {
      for (const f of extended) {
        let els: Element[];
        try { els = querySelectorAll(root, f.ast); } catch { continue; }
        for (const el of els) {
          if (f.directive) { try { handlePseudoDirective(el, f.directive); } catch { /* bad directive */ } } else if (f.attribute) el.setAttribute(f.attribute, '');
        }
      }
    }
  };
  const monitor = new DOMMonitor((u) => {
    if (u.type === 'features') {
      if (!pendingFeatures) pendingFeatures = { classes: [], ids: [], hrefs: [] };
      pendingFeatures.classes.push(...u.classes);
      pendingFeatures.ids.push(...u.ids);
      pendingFeatures.hrefs.push(...u.hrefs);
      if (!timer) timer = setTimeout(flush, 30);
    } else if (u.type === 'elements' && extended.length) {
      // Procedural selectors are evaluated against the document root:
      // :has-text and :upward need context beyond the changed node.
      scheduleExtended();
    }
  });
  let extPending = false;
  let lastRun = 0;
  const scheduleExtended = () => {
    if (extPending) return;
    extPending = true;
    // At most once a second: procedural filters scan the whole document.
    const wait = Math.max(0, 1000 - (Date.now() - lastRun));
    setTimeout(() => idle(() => { extPending = false; lastRun = Date.now(); applyExtended([document.documentElement]); }), wait);
  };
  // Our own observer instead of DOMMonitor.start(). Two kinds of change:
  //  - an element's class / id / href changed: read THAT element's names only.
  //    (The library would re-read its whole subtree; on YouTube every
  //    play/pause flips classes on the player and the page root, which made
  //    clicks wait up to a second.)
  //  - new elements were added: read their subtrees, in small slices during
  //    idle time, so a click is never queued behind a big walk.
  const added = new Set<Element>();
  const changed = new Set<Element>();
  let scheduled = false;
  const mon = monitor as unknown as {
    handleUpdatedNodes(e: Element[]): boolean;
    handleNewFeatures(f: { ids: string[]; classes: string[]; hrefs: string[] }): boolean;
  };
  const process = (deadline?: IdleDeadline) => {
    scheduled = false;
    if (changed.size) {
      const ids: string[] = [], classes: string[] = [], hrefs: string[] = [];
      for (const el of changed) {
        if (el.id) ids.push(el.id);
        for (const c of el.classList) classes.push(c);
        const h = el.getAttribute('href');
        if (h) hrefs.push(h);
      }
      changed.clear();
      mon.handleNewFeatures({ ids, classes, hrefs });
    }
    const slice: Element[] = [];
    for (const el of added) {
      added.delete(el);
      if (el.isConnected) slice.push(el);
      if (slice.length >= 60) break;
    }
    if (slice.length) mon.handleUpdatedNodes(slice);
    if (added.size && (!deadline || deadline.timeRemaining() < 2 || slice.length >= 60)) { scheduled = true; idle(process); } else if (added.size) process(deadline);
  };
  const observer = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'attributes') { if (m.target.nodeType === 1) changed.add(m.target as Element); continue; }
      for (const n of m.addedNodes) if (n.nodeType === 1) added.add(n as Element);
    }
    if (!scheduled && (added.size || changed.size)) { scheduled = true; idle(process); }
  });
  const go = () => {
    monitor.queryAll(window);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id', 'href'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true }); else go();
}

/** Run when the page is idle, but within 800 ms at the latest. */
/** Links you press are yours: the pop-up blocker leaves them alone. */
function watchLinkPresses(): void {
  const note = (e: Event) => {
    const t = e.target as Element | null;
    const a = t && typeof t.closest === 'function' ? (t.closest('a[href], area[href]') as HTMLAnchorElement | null) : null;
    if (a && /^https?:/.test(a.href)) browser.runtime.sendMessage({ type: 'cs:link', url: a.href }).catch(() => {});
  };
  addEventListener('pointerdown', note, true);
  addEventListener('keydown', (e) => { if (e.key === 'Enter') note(e); }, true);
}

function idle(fn: (deadline?: IdleDeadline) => void): void {
  // Call it ON window: a detached reference throws in Firefox content scripts.
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout: 800 }); else setTimeout(() => fn(), 50);
}

// ---------------------------------------------------------------------------
// Cookie banners: the rule engine (consent.js) is big and tests ~600 rules per
// pass, so it is only loaded once a page actually shows signs of a banner.
// ---------------------------------------------------------------------------
const CONSENT_HINT = [
  '#onetrust-banner-sdk', '#onetrust-consent-sdk', '#CybotCookiebotDialog', '#didomi-host', '.didomi-popup', '[id^=sp_message_container]',
  '#usercentrics-root', '#uc-banner', '#truste-consent-track', '#consent_blackbar', '.qc-cmp2-container', '#qc-cmp2-container', '.fc-consent-root',
  '#cmpbox', '#cmpwrapper', '.cc-window', '.cc-banner', '#iubenda-cs-banner', '.osano-cm-window', '#axeptio_overlay', '#termly-code-snippet-support',
  '#cookiebanner', '#cookie-banner', '#cookieConsent', '#cookie-consent', '.cookie-consent', '.cookie-banner', '.cookiebanner', '#gdpr-banner', '.gdpr-banner',
  '[role=dialog][aria-label*=cookie i]', '[role=dialog][aria-label*=consent i]', '[role=dialog][aria-label*=privacy i]',
  '[id*=cookie i][class*=banner i]', '[class*=cookie i][class*=banner i]', '[class*=consent i][class*=banner i]', '[class*=cookie i][class*=notice i]',
  '[id*=consent i][role=dialog]', '[id*=cookie i][role=dialog]', 'iframe[src*=consent i]', 'iframe[src*=privacy-mgmt i]',
].join(',');

function watchForConsentBanner(): void {
  let sent = false;
  const check = () => {
    if (sent || !document.documentElement) return;
    if (document.querySelector(CONSENT_HINT)) {
      sent = true;
      browser.runtime.sendMessage({ type: 'cs:consent' }).catch(() => {});
    }
  };
  // Banners show up early or a few seconds in; three looks cover both.
  const go = () => { check(); setTimeout(check, 1500); setTimeout(check, 4500); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true }); else go();
}

// ---------------------------------------------------------------------------
// Link cleaning: rewrite the href the moment a link is about to be used, so
// clicks, middle-clicks and "Copy link" all get the clean URL.
// ---------------------------------------------------------------------------
function startLinkCleaning(clean: boolean, unwrap: boolean): void {
  const fix = (ev: Event) => {
    const a = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a) return;
    let href = a.href;
    if (unwrap) href = unwrapUrl(href) || href;
    if (clean) href = cleanUrl(href) || href;
    if (href !== a.href) a.href = href;
    if (a.hasAttribute('ping')) a.removeAttribute('ping');
  };
  for (const t of ['mousedown', 'auxclick', 'contextmenu', 'keydown', 'touchstart']) {
    document.addEventListener(t, fix, { capture: true, passive: true });
  }
}

// ---------------------------------------------------------------------------
// Anti-adblock walls: a full-screen overlay that talks about ad blockers,
// usually with the page scroll locked underneath. Remove both.
// ---------------------------------------------------------------------------
const WALL_TEXT = /\b(ad[\s-]?block(er|ers|ing)?|ad blocker|adblocker|content blocker|ads? (are|is) blocked|disable your (ad|blocker)|turn off your (ad|blocker)|whitelist (us|this site)|allowlist (us|this site))\b/i;

function coversViewport(el: Element, frac: number): boolean {
  const r = el.getBoundingClientRect();
  const vw = innerWidth, vh = innerHeight;
  const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
  const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
  return (ix * iy) / (vw * vh) >= frac;
}

function startWallBreaker(): void {
  let removed = 0;
  const scan = () => {
    if (removed > 6 || !document.body) return;
    const candidates: Element[] = [];
    // Walls are attached near the top of the tree; checking shallow elements keeps this cheap.
    for (const el of document.body.querySelectorAll('body > *, body > * > *, body > * > * > *, dialog')) {
      // Cheapest checks first: style (no layout), then text, then geometry.
      const cs = getComputedStyle(el);
      if ((cs.position !== 'fixed' && cs.position !== 'absolute' && el.tagName !== 'DIALOG') || cs.display === 'none' || cs.visibility === 'hidden') continue;
      const text = el.textContent || '';
      if (text.length > 4000 || !WALL_TEXT.test(text)) continue;
      if (!coversViewport(el, 0.3)) continue;
      candidates.push(el);
    }
    // Remove the outermost matching element of each wall.
    for (const el of candidates) {
      if (candidates.some((o) => o !== el && o.contains(el))) continue;
      el.remove();
      removed++;
      browser.runtime.sendMessage({ type: 'cs:note', detail: 'removed an anti-adblock overlay' }).catch(() => {});
    }
    if (removed) {
      // Drop the dimmed backdrops that came with it, and unlock scrolling.
      for (const el of document.body.querySelectorAll('body > div, body > * > div')) {
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' && coversViewport(el, 0.9) && !(el as HTMLElement).innerText?.trim() && !el.querySelector('video,img,iframe')) el.remove();
      }
      for (const el of [document.documentElement, document.body]) {
        const cs = getComputedStyle(el);
        if (cs.overflow === 'hidden' || cs.overflowY === 'hidden') el.style.setProperty('overflow', 'auto', 'important');
        if (cs.position === 'fixed') el.style.setProperty('position', 'static', 'important');
      }
      for (const el of document.body.children) {
        const cs = getComputedStyle(el);
        if (cs.filter && cs.filter.includes('blur')) (el as HTMLElement).style.setProperty('filter', 'none', 'important');
        if (cs.pointerEvents === 'none') (el as HTMLElement).style.setProperty('pointer-events', 'auto', 'important');
      }
    }
  };
  // Walls tend to appear a few seconds after load. For 30 s, re-check only when
  // something is added near the top of the page or <html>/<body> get restyled
  // (scroll lock) — not on every change deep inside the page.
  let dirty = true;
  const shallow = (n: Node): boolean => {
    let d = 0;
    for (let p = n.parentNode; p && p !== document.body; p = p.parentNode) if (++d > 3) return false;
    return true;
  };
  const deep = new MutationObserver((muts) => {
    if (dirty) return;
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && shallow(n)) { dirty = true; return; }
  });
  const top = new MutationObserver(() => { dirty = true; });
  const watch = () => {
    deep.observe(document.body || document.documentElement, { childList: true, subtree: true });
    top.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    if (document.body) top.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
  };
  let ticks = 0;
  const iv = setInterval(() => {
    if (dirty) { dirty = false; idle(scan); }
    if (++ticks > 30) { clearInterval(iv); deep.disconnect(); top.disconnect(); }
  }, 1000);
  if (document.readyState !== 'loading') { watch(); scan(); } else document.addEventListener('DOMContentLoaded', () => { watch(); scan(); }, { once: true });
}

// ---------------------------------------------------------------------------
// Floating autoplay video boxes ("sticky players") parked in a corner.
// ---------------------------------------------------------------------------
const VIDEO_SITES = /(^|\.)(youtube\.com|youtu\.be|twitch\.tv|vimeo\.com|netflix\.com|hulu\.com|disneyplus\.com|primevideo\.com|max\.com|tiktok\.com|dailymotion\.com|kick\.com|rumble\.com|crunchyroll\.com|plex\.tv|jellyfin\.org|meet\.google\.com|zoom\.us|teams\.microsoft\.com|discord\.com)$/;

function startStickyVideo(): void {
  if (VIDEO_SITES.test(location.hostname)) return;
  const closed = new WeakSet<Element>();
  const scan = () => {
    if (!document.body) return;
    const vids = document.querySelectorAll('video, iframe[src*="player"], iframe[src*="video"], iframe[src*="jwplayer"], iframe[src*="connatix"], iframe[src*="primis"], iframe[src*="aniview"], iframe[src*="ex.co"]');
    for (const v of vids) {
      // Walk up to the fixed-position box that holds the player.
      let box: Element | null = v;
      while (box && box !== document.body) {
        const cs = getComputedStyle(box);
        if (cs.position === 'fixed' || cs.position === 'sticky') break;
        box = box.parentElement;
      }
      if (!box || box === document.body || closed.has(box)) continue;
      const r = box.getBoundingClientRect();
      if (r.width < 120 || r.height < 70) continue;
      const area = (r.width * r.height) / (innerWidth * innerHeight);
      if (area > 0.45) continue; // a full-size player is content, not a floater
      const nearEdge = r.bottom > innerHeight * 0.55 || r.top < innerHeight * 0.2;
      const nearSide = r.left < innerWidth * 0.1 || r.right > innerWidth * 0.9;
      if (!(nearEdge && nearSide)) continue;
      closed.add(box);
      (box as HTMLElement).style.setProperty('display', 'none', 'important');
      box.querySelectorAll('video').forEach((vv) => { try { vv.pause(); vv.muted = true; } catch { /* ignore */ } });
      browser.runtime.sendMessage({ type: 'cs:note', detail: 'closed a floating video player' }).catch(() => {});
    }
  };
  let t: ReturnType<typeof setTimeout> | undefined;
  const later = () => { if (!t) t = setTimeout(() => { t = undefined; scan(); }, 400); };
  addEventListener('scroll', later, { passive: true });
  // No polling: re-check only when a video or player iframe is added.
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        const el = n as Element;
        if (el.tagName === 'VIDEO' || el.tagName === 'IFRAME' || el.querySelector('video,iframe')) { later(); return; }
      }
    }
  });
  const start = () => { mo.observe(document.body || document.documentElement, { childList: true, subtree: true }); later(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
}
