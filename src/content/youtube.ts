// YouTube, isolated world: last-resort ad skipping, SponsorBlock skipping
// with an undo toast, and segment markers on the progress bar.
interface Segment { start: number; end: number; category: string; action: string; uuid: string }
interface Config { autoSkip: boolean; sponsorBlock: boolean; markers: boolean; promoHints?: boolean; hideShorts?: boolean; hideEndCards?: boolean; quality?: string }
interface Promo { start: number; end: number; category: string; why: string[] }

const COLORS: Record<string, string> = {
  sponsor: '#00d400', selfpromo: '#ffff00', interaction: '#cc00ff', intro: '#00ffff',
  outro: '#0202ed', preview: '#008fd6', filler: '#7300ff', music_offtopic: '#ff9900',
};
const LABELS: Record<string, string> = {
  sponsor: 'sponsor', selfpromo: 'self-promotion', interaction: 'subscribe reminder', intro: 'intro',
  outro: 'outro', preview: 'preview', filler: 'filler', music_offtopic: 'non-music section',
};

let cfg: Config = { autoSkip: true, sponsorBlock: true, markers: true };
// Promo-sounding parts found in the captions, per video (they can arrive before navigation settles).
const promosByVideo = new Map<string, Promo[]>();
/** Videos whose captions have been read (so they aren't loaded again). */
const captionsRead = new Set<string>();
const lastPromoSkip = new Map<number, number>();
let promoNo: Record<string, number[]> = {};
let videoId = '';
let segments: Segment[] = [];
const holdUntilLeft = new Set<string>();
const lastSkip = new Map<string, number>();
const ignored = new Set<string>();
let mutedBySegment = false;
/** m.youtube.com (Firefox for Android): its controls live outside #movie_player. */
const MOBILE = location.hostname === 'm.youtube.com';

/** Where our toast and picker go: over the video, above YouTube's own touch layer, along into fullscreen. */
function playerHost(): HTMLElement | null {
  return (MOBILE ? document.querySelector('#player-container-id') : document.querySelector('#movie_player')) as HTMLElement | null;
}

/** Keep taps on our controls from also reaching YouTube's (which would toggle its controls or pause). */
function swallow(el: HTMLElement): void {
  for (const ev of ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'mousedown', 'mouseup']) el.addEventListener(ev, (e) => e.stopPropagation());
}

function currentVideoId(): string {
  const u = new URL(location.href);
  if (u.pathname === '/watch') return u.searchParams.get('v') || '';
  const m = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{11})/);
  return m ? m[2] : '';
}

function mainVideo(): HTMLVideoElement | null {
  return (document.querySelector('#movie_player video.html5-main-video') ||
    document.querySelector('.html5-video-player video') ||
    document.querySelector('ytd-reel-video-renderer[is-active] video') ||
    document.querySelector('video')) as HTMLVideoElement | null;
}

function adShowing(): boolean {
  return !!document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting');
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
let toastEl: HTMLDivElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, undo?: () => void, actions: [string, () => void][] = [], ms = 4500): void {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.setAttribute('style', [
      'position:fixed', 'left:50%', 'bottom:96px', 'transform:translateX(-50%)', 'z-index:2147483647',
      'background:rgba(20,20,24,.92)', 'color:#fff', 'font:500 14px/1.3 system-ui,sans-serif',
      'padding:10px 14px', 'border-radius:10px', 'display:flex', 'gap:12px', 'align-items:center',
      'box-shadow:0 6px 24px rgba(0,0,0,.35)', 'pointer-events:auto',
    ].join(';'));
  }
  toastEl.textContent = '';
  const span = document.createElement('span');
  span.textContent = text;
  toastEl.append(span);
  if (undo) {
    const b = document.createElement('button');
    b.textContent = 'Undo';
    b.setAttribute('style', `all:unset;cursor:pointer;color:#ff5a36;font-weight:700;${MOBILE ? 'padding:8px 6px' : ''}`);
    b.addEventListener('click', () => { undo(); hideToast(); });
    toastEl.append(b);
  }
  for (const [label, fn] of actions) {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('style', `all:unset;cursor:pointer;color:#ff8a6b;font-weight:700;${MOBILE ? 'padding:8px 6px' : ''}`);
    b.addEventListener('click', (e) => { e.stopPropagation(); hideToast(); fn(); });
    toastEl.append(b);
  }
  // Inside the player, so it sits over the video and comes along into fullscreen.
  const player = playerHost();
  if (player) {
    toastEl.style.position = 'absolute';
    toastEl.style.left = MOBILE ? '8px' : '16px';
    toastEl.style.right = MOBILE ? '8px' : '';
    toastEl.style.bottom = MOBILE ? '44px' : '64px';
    toastEl.style.flexWrap = 'wrap';
    toastEl.style.transform = 'none';
    if (MOBILE && getComputedStyle(player).position === 'static') player.style.position = 'relative';
    swallow(toastEl);
    player.append(toastEl);
  } else {
    (document.fullscreenElement || document.body).append(toastEl);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast(): void { toastEl?.remove(); }

// ---------------------------------------------------------------------------
// Mark it yourself: a ✂ button in the player controls. Press at the start of
// a sponsor read / self-promo, press again at its end, pick what it was.
// Saved in this browser and skipped from then on; "Share" sends it to
// SponsorBlock so it's skipped for everyone (only when you press it).
// ---------------------------------------------------------------------------
const MARK_CATS: [string, string][] = [
  ['selfpromo', 'Self-promotion'], ['sponsor', 'Sponsor'], ['interaction', 'Subscribe reminder'],
  ['intro', 'Intro'], ['outro', 'Outro'], ['filler', 'Filler'], ['preview', 'Preview / recap'],
];
let markStart: number | null = null;
let markBtn: HTMLButtonElement | null = null;
let picker: HTMLDivElement | null = null;
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

function scissorsIcon(color: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', color);
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  for (const [tag, attrs] of [
    ['circle', { cx: '6', cy: '6', r: '3' }], ['circle', { cx: '6', cy: '18', r: '3' }],
    ['line', { x1: '20', y1: '4', x2: '8.12', y2: '15.88' }], ['line', { x1: '14.47', y1: '14.48', x2: '20', y2: '20' }],
    ['line', { x1: '8.12', y1: '8.12', x2: '12', y2: '12' }],
  ] as [string, Record<string, string>][]) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

function paintMarkButton(): void {
  if (!markBtn) return;
  markBtn.textContent = '';
  markBtn.append(scissorsIcon(markStart === null ? '#fff' : '#ff5a36'));
  markBtn.title = markStart === null ? `Mark a part to skip (GetWreckedAds)${MOBILE ? '' : ', or press ;'}` : `Marking from ${mmss(markStart)}: press again at the end`;
}

function ensureMarkButton(): void {
  if (!cfg.sponsorBlock || !videoId) return;
  // Desktop: in the player's right-hand controls. Phone: next to CC / settings
  // at the top right, so it shows and hides with YouTube's own controls.
  const controls = MOBILE
    ? document.querySelector('#player-control-overlay .player-controls-top-right')
    : document.querySelector('#movie_player .ytp-right-controls');
  if (!controls || controls.querySelector('.gr-mark-btn')) return;
  markBtn = document.createElement('button');
  markBtn.className = MOBILE ? 'icon-button gr-mark-btn' : 'ytp-button gr-mark-btn';
  markBtn.setAttribute('aria-label', 'Mark a part of this video to skip');
  markBtn.setAttribute('style', MOBILE
    ? 'all:unset;display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;cursor:pointer'
    : 'display:inline-flex;align-items:center;justify-content:center;vertical-align:top');
  markBtn.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); onMarkClick(); });
  swallow(markBtn);
  paintMarkButton();
  controls.prepend(markBtn);
}

/** Desktop shortcut: ";" marks the start, then the end (ignored while typing). */
function onKey(e: KeyboardEvent): void {
  if (e.key !== ';' || e.ctrlKey || e.metaKey || e.altKey || !cfg.sponsorBlock || !videoId) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName) || t.closest('[contenteditable=""], [contenteditable="true"]'))) return;
  e.preventDefault();
  e.stopPropagation();
  onMarkClick();
}

function closePicker(): void { picker?.remove(); picker = null; }

function onMarkClick(): void {
  const v = mainVideo();
  if (!v) return;
  if (markStart === null) {
    markStart = v.currentTime;
    paintMarkButton();
    toast(`Start marked at ${mmss(markStart)}. Press ✂ again where it ends.`, undefined, [['Cancel', () => { markStart = null; paintMarkButton(); }]], 6000);
    return;
  }
  let start = markStart;
  let end = v.currentTime;
  if (end < start) [start, end] = [end, start];
  if (end - start < 1) { toast('That part is under a second. Play to where it ends, then press ✂.'); return; }
  showPicker(start, end);
}

function showPicker(start: number, end: number): void {
  closePicker();
  hideToast();
  // Phone: a bottom sheet over the page (the player is too short for it).
  const player = MOBILE ? (document.fullscreenElement as HTMLElement | null) || document.body : playerHost();
  if (!player) return;
  picker = document.createElement('div');
  picker.setAttribute('style', [
    'z-index:2147483647', 'background:rgba(20,20,24,.97)', 'color:#fff',
    'box-shadow:0 8px 30px rgba(0,0,0,.45)', 'display:grid', 'grid-template-columns:1fr 1fr',
    ...(MOBILE
      ? ['position:fixed', 'left:0', 'right:0', 'bottom:0', 'border-radius:16px 16px 0 0', 'font:500 16px/1.3 system-ui,sans-serif', 'padding:16px 12px calc(12px + env(safe-area-inset-bottom))', 'gap:10px']
      : ['position:absolute', 'right:12px', 'bottom:64px', 'border-radius:12px', 'font:500 13px/1.3 system-ui,sans-serif', 'padding:12px', 'gap:6px', 'min-width:260px']),
  ].join(';'));
  swallow(picker);
  const title = document.createElement('div');
  title.textContent = `What was ${mmss(start)}–${mmss(end)}?`;
  title.setAttribute('style', 'grid-column:1 / -1;font-weight:700;margin-bottom:4px');
  picker.append(title);
  for (const [cat, label] of MARK_CATS) {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('style', `all:unset;cursor:pointer;padding:${MOBILE ? '12px 8px' : '7px 9px'};border-radius:8px;background:rgba(255,255,255,.08);text-align:center`);
    b.addEventListener('click', (e) => { e.stopPropagation(); void saveMark(start, end, cat, label); });
    picker.append(b);
  }
  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel';
  cancel.setAttribute('style', `all:unset;cursor:pointer;grid-column:1 / -1;text-align:center;color:#aaa;padding:${MOBILE ? '10px' : '4px'}`);
  cancel.addEventListener('click', (e) => { e.stopPropagation(); closePicker(); markStart = null; paintMarkButton(); });
  picker.append(cancel);
  picker.addEventListener('click', (e) => e.stopPropagation());
  player.append(picker);
}

async function saveMark(start: number, end: number, category: string, label: string): Promise<void> {
  closePicker();
  markStart = null;
  paintMarkButton();
  const id = videoId;
  const seg = (await browser.runtime.sendMessage({ type: 'yt:mark', videoId: id, start, end, category })) as Segment | null;
  if (!seg) { toast("Couldn't save that part."); return; }
  await loadSegments(id);
  holdUntilLeft.add(seg.uuid); // don't jump while you're still inside it; next time through, it's skipped
  toast(`Saved: ${label} ${mmss(seg.start)}–${mmss(seg.end)}. It'll be skipped from now on.`, undefined, [
    ['Share with SponsorBlock', async () => {
      const r = (await browser.runtime.sendMessage({ type: 'yt:share', videoId: id, uuid: seg.uuid })) as { ok: boolean; message: string };
      toast(r.message, undefined, [], 6000);
    }],
    ['Undo', async () => {
      await browser.runtime.sendMessage({ type: 'yt:unmark', videoId: id, uuid: seg.uuid });
      await loadSegments(id);
      toast('Removed.');
    }],
  ], 12000);
}

// ---------------------------------------------------------------------------
// Progress-bar markers
// ---------------------------------------------------------------------------
function drawMarkers(): void {
  document.querySelectorAll('.gr-sb-marker').forEach((e) => e.remove());
  const promos = livePromos();
  if (!cfg.markers || (!segments.length && !promos.length)) return;
  const bar = (document.querySelector('.ytp-progress-bar') || document.querySelector('yt-progress-bar .ytProgressBarLineProgressBarLine')) as HTMLElement | null;
  const v = mainVideo();
  if (!bar || !v || !isFinite(v.duration) || v.duration <= 0 || adShowing()) return;
  for (const s of segments) {
    const m = document.createElement('div');
    m.className = 'gr-sb-marker';
    const left = (s.start / v.duration) * 100;
    const width = Math.max(0.3, ((s.end - s.start) / v.duration) * 100);
    m.setAttribute('style', `position:absolute;top:0;height:100%;left:${left}%;width:${width}%;background:${COLORS[s.category] || '#0f0'};opacity:.85;z-index:40;pointer-events:none`);
    m.title = LABELS[s.category] || s.category;
    bar.append(m);
  }
  for (const w of promos) {
    const m = document.createElement('div');
    m.className = 'gr-sb-marker gr-promo-marker';
    const c = COLORS[w.category] || '#ff0';
    m.setAttribute('style', `position:absolute;top:0;height:100%;left:${(w.start / v.duration) * 100}%;width:${Math.max(0.3, ((w.end - w.start) / v.duration) * 100)}%;background:repeating-linear-gradient(90deg,${c} 0 4px,transparent 4px 8px);opacity:.9;z-index:40;pointer-events:none`);
    m.title = `${LABELS[w.category] || w.category} (found in the captions)`;
    bar.append(m);
  }
  if (getComputedStyle(bar).position === 'static') bar.style.position = 'relative';
}

// ---------------------------------------------------------------------------
// Skipping
// ---------------------------------------------------------------------------
function onTime(): void {
  const v = mainVideo();
  if (!v || adShowing()) return;
  if (!cfg.sponsorBlock) { if (cfg.promoHints) onPromoTime(v); return; }
  const t = v.currentTime;
  let inMute = false;
  for (const s of segments) {
    if (ignored.has(s.uuid)) continue;
    const inside = t >= s.start - 0.05 && t < s.end - 0.25;
    if (s.action === 'mute') {
      if (inside) inMute = true;
      continue;
    }
    // Skip every time playback enters a segment (rewinds included), except:
    // a part you just marked waits until playback has left it once, and a
    // part is skipped at most once every 2 s so a seek that doesn't land
    // can't loop.
    if (!inside) { holdUntilLeft.delete(s.uuid); continue; }
    if (holdUntilLeft.has(s.uuid)) continue;
    if (Date.now() - (lastSkip.get(s.uuid) || 0) < 2000) continue;
    lastSkip.set(s.uuid, Date.now());
    const from = t;
    v.currentTime = Math.min(s.end, isFinite(v.duration) ? v.duration - 0.05 : s.end);
    browser.runtime.sendMessage({ type: 'yt:skipped', seg: s, videoId }).catch(() => {});
    toast(`Skipped ${LABELS[s.category] || s.category} (${Math.round(s.end - s.start)}s)`, () => {
      ignored.add(s.uuid);
      v.currentTime = from;
    });
  }
  if (inMute && !v.muted) { v.muted = true; mutedBySegment = true; } else if (!inMute && mutedBySegment) { v.muted = false; mutedBySegment = false; }
  if (cfg.promoHints) onPromoTime(v);
}

// ---------------------------------------------------------------------------
// Promos found in the captions: skipped automatically, like SponsorBlock
// parts. Undo jumps back and remembers it isn't a promo (for that video).
// ---------------------------------------------------------------------------
function livePromos(): Promo[] {
  if (!cfg.promoHints) return [];
  const no = promoNo[videoId] || [];
  return (promosByVideo.get(videoId) || []).filter((w) =>
    !no.some((x) => Math.abs(x - w.start) < 2) &&
    !segments.some((sg) => sg.start < w.end - 2 && w.start < sg.end - 2));
}

function onPromoTime(v: HTMLVideoElement): void {
  const t = v.currentTime;
  for (const w of livePromos()) {
    const key = Math.round(w.start * 10);
    if (!(t >= w.start - 0.05 && t < w.end - 1)) continue;
    // At most once every 2 s, so a seek that doesn't land can't loop.
    if (Date.now() - (lastPromoSkip.get(key) || 0) < 2000) continue;
    lastPromoSkip.set(key, Date.now());
    const from = t;
    const id = videoId;
    v.currentTime = Math.min(w.end, isFinite(v.duration) ? v.duration - 0.05 : w.end);
    const seg = { start: w.start, end: w.end, category: w.category, action: 'skip', uuid: `promo-${key}` };
    browser.runtime.sendMessage({ type: 'yt:skipped', seg, videoId: id, source: 'captions' }).catch(() => {});
    const what = w.category === 'selfpromo' ? 'self-promo' : 'sponsor read';
    toast(`Skipped a ${what} (${Math.round(w.end - w.start)}s)`, () => {
      (promoNo[id] ||= []).push(w.start);
      void browser.storage.local.set({ promoNo });
      v.currentTime = from;
      drawMarkers();
    });
  }
}

// ---------------------------------------------------------------------------
// Captions are how promos get found. When CC is off, the player is asked to
// load them out of sight (its own normal caption download), and CC is put
// back exactly as it was as soon as they've arrived.
// ---------------------------------------------------------------------------
type PlayerApi = Record<string, (...a: unknown[]) => unknown>;
interface Track { languageCode: string; kind?: string }
let captionsTriedFor = '';
let quietOn = false;
let quietTimer: ReturnType<typeof setTimeout> | undefined;
let quietSaved: Record<string, string | null> = {};

function playerApi(): PlayerApi | null {
  const el = document.querySelector('#movie_player') as (HTMLElement & { wrappedJSObject?: PlayerApi }) | null;
  return el?.wrappedJSObject || null;
}

/** Caption preferences YouTube keeps in this site's storage, so they can be put back untouched. */
function captionPrefs(): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && /caption|subtitle/i.test(k)) out[k] = localStorage.getItem(k);
    }
  } catch { /* storage blocked */ }
  return out;
}
function restorePrefs(before: Record<string, string | null>): void {
  try {
    const now = captionPrefs();
    for (const k of Object.keys(now)) if (!(k in before)) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(before)) if (v !== null && now[k] !== v) localStorage.setItem(k, v);
  } catch { /* storage blocked */ }
}

function hideCaptions(on: boolean): void {
  let el = document.getElementById('gr-yt-quietcc');
  if (!on) { el?.remove(); return; }
  if (el) return;
  el = document.createElement('style');
  el.id = 'gr-yt-quietcc';
  el.textContent = '.ytp-caption-window-container, .caption-window, .ytp-caption-segment, .captions-text { visibility: hidden !important; }';
  (document.head || document.documentElement).append(el);
}

function quietlyLoadCaptions(): void {
  if (!cfg.promoHints || !videoId || captionsTriedFor === videoId || quietOn || adShowing()) return;
  const v = mainVideo();
  if (!v || v.readyState < 2 || v.currentTime < 0.5) return;
  const api = playerApi();
  if (!api || typeof api.getPlayerResponse !== 'function' || typeof api.setOption !== 'function') return;
  captionsTriedFor = videoId;
  if (captionsRead.has(videoId)) return; // already read them (CC is on)
  let tracks: Track[] = [];
  try {
    const pr = api.getPlayerResponse() as { captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: ArrayLike<{ languageCode?: string; kind?: string }> } } } | null;
    const list = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (list) tracks = Array.from(list).map((t) => ({ languageCode: String(t.languageCode || ''), kind: t.kind ? String(t.kind) : undefined }));
  } catch { return; }
  // The promo phrases are English: prefer real English captions, then auto-generated ones.
  const pick = tracks.find((t) => t.languageCode.startsWith('en') && t.kind !== 'asr') || tracks.find((t) => t.languageCode.startsWith('en'));
  if (!pick) return;
  try {
    const cur = api.getOption?.('captions', 'track') as { languageCode?: string } | undefined;
    if (cur?.languageCode) return; // CC is on: the player fetches them itself
  } catch { /* module not loaded = CC off */ }
  quietSaved = captionPrefs();
  quietOn = true;
  hideCaptions(true);
  try {
    if (typeof api.loadModule === 'function') api.loadModule('captions');
    api.setOption('captions', 'track', cloneInto({ languageCode: pick.languageCode, ...(pick.kind ? { kind: pick.kind } : {}) }, window));
  } catch { finishQuiet(); return; }
  clearTimeout(quietTimer);
  quietTimer = setTimeout(finishQuiet, 8000);
}

/** Hands the description to the background once per video: its chapters give promo parts exact edges. */
let infoSentFor = '';
function sendVideoInfo(): void {
  if (!cfg.promoHints || !videoId || infoSentFor === videoId) return;
  const api = playerApi();
  if (!api || typeof api.getPlayerResponse !== 'function') return;
  let details: { videoId?: string; shortDescription?: string; lengthSeconds?: string } | undefined;
  try { details = (api.getPlayerResponse() as { videoDetails?: typeof details } | null)?.videoDetails; } catch { return; }
  if (!details || details.videoId !== videoId) return; // the player still holds the previous video
  infoSentFor = videoId;
  browser.runtime.sendMessage({
    type: 'yt:info', videoId,
    description: String(details.shortDescription || '').slice(0, 20000),
    length: Number(details.lengthSeconds) || 0,
  }).catch(() => {});
}

function finishQuiet(): void {
  clearTimeout(quietTimer);
  if (!quietOn) return;
  quietOn = false;
  const api = playerApi();
  try { api?.setOption?.('captions', 'track', cloneInto({}, window)); } catch { /* ignore */ }
  try { api?.unloadModule?.('captions'); } catch { /* ignore */ }
  restorePrefs(quietSaved);
  setTimeout(() => { if (!quietOn) hideCaptions(false); }, 800);
}

async function loadSegments(id: string): Promise<void> {
  segments = [];
  holdUntilLeft.clear();
  lastSkip.clear();
  ignored.clear();
  lastPromoSkip.clear();
  drawMarkers();
  if (!cfg.sponsorBlock || !id) return;
  try {
    const segs = (await browser.runtime.sendMessage({ type: 'yt:segments', videoId: id })) as Segment[];
    if (id !== videoId) return;
    segments = segs || [];
    drawMarkers();
  } catch { /* background unavailable */ }
}

// Ads that slip past the data-layer pruning: click skip, otherwise mute and
// jump to the end of the ad.
let adWasMuted: boolean | null = null;
let adsSkipped = 0;
function handleAds(): void {
  if (!cfg.autoSkip) return;
  const v = mainVideo();
  const skip = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, button[id^="skip-button"]') as HTMLElement | null;
  if (adShowing()) {
    if (v && adWasMuted === null) { adWasMuted = v.muted; v.muted = true; }
    if (skip) skip.click();
    if (v && isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.2) {
      v.currentTime = v.duration - 0.1;
      adsSkipped++;
    }
    document.querySelectorAll('.ytp-ad-overlay-close-button').forEach((b) => (b as HTMLElement).click());
  } else if (adWasMuted !== null) {
    if (v) v.muted = adWasMuted;
    adWasMuted = null;
  }
}

function watchNavigation(): void {
  const check = () => {
    const id = currentVideoId();
    if (id !== videoId) {
      videoId = id;
      markStart = null;
      closePicker();
      paintMarkButton();
      void loadSegments(id);
    }
  };
  document.addEventListener('yt-navigate-finish', check);
  addEventListener('popstate', check);
  setInterval(check, 1000);
  check();
}

// ---------------------------------------------------------------------------
// Tidy-ups (each off unless you turn it on): hide Shorts, hide end-screen
// cards, and a preferred video quality.
// ---------------------------------------------------------------------------
const SHORTS_CSS = [
  // Desktop: shelves, Shorts in results/feeds/channel tabs, the sidebar entry.
  'ytd-reel-shelf-renderer', 'ytd-rich-shelf-renderer[is-shorts]', 'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
  'grid-shelf-view-model:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2)',
  'ytd-rich-section-renderer:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2)',
  'ytd-video-renderer:has(a[href^="/shorts/"])', 'ytd-grid-video-renderer:has(a[href^="/shorts/"])', 'ytd-rich-item-renderer:has(a[href^="/shorts/"])',
  'ytd-compact-video-renderer:has(a[href^="/shorts/"])', 'yt-lockup-view-model:has(a[href^="/shorts/"])',
  'ytd-guide-entry-renderer:has(a[title="Shorts"])', 'ytd-mini-guide-entry-renderer[aria-label="Shorts"]', 'yt-tab-shape[tab-title="Shorts"]',
  // Phone (m.youtube.com).
  'ytm-reel-shelf-renderer', 'ytm-shorts-lockup-view-model', 'ytm-shorts-lockup-view-model-v2',
  'ytm-rich-section-renderer:has(ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytm-reel-shelf-renderer)',
  'ytm-video-with-context-renderer:has(a[href^="/shorts/"])', 'ytm-pivot-bar-item-renderer:has(.pivot-shorts)',
].join(',\n') + ' { display: none !important; }';
const ENDCARD_CSS = '.ytp-ce-element, .ytp-ce-covering-overlay, .ytp-cards-teaser, .ytp-cards-button, .iv-branding { display: none !important; }';

function applyTidyCss(): void {
  const css = [cfg.hideShorts ? SHORTS_CSS : '', cfg.hideEndCards ? ENDCARD_CSS : ''].filter(Boolean).join('\n');
  let el = document.getElementById('gr-yt-tidy') as HTMLStyleElement | null;
  if (!css) { el?.remove(); return; }
  if (!el) {
    el = document.createElement('style');
    el.id = 'gr-yt-tidy';
    (document.head || document.documentElement).append(el);
  }
  el.textContent = css;
}

const QUALITY_ORDER = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
let qualityDoneFor = '';
/** Picks your preferred quality, or the best one under it this video has. */
function applyQuality(): void {
  if (!cfg.quality || cfg.quality === 'auto' || !videoId || qualityDoneFor === videoId || adShowing() || (mainVideo()?.readyState ?? 0) < 2) return;
  const player = document.querySelector('#movie_player') as (HTMLElement & { wrappedJSObject?: Record<string, (...a: unknown[]) => unknown> }) | null;
  const api = player?.wrappedJSObject;
  if (!api || typeof api.getAvailableQualityLevels !== 'function') return;
  let levels: string[] = [];
  try { levels = Array.from(api.getAvailableQualityLevels() as ArrayLike<string>); } catch { return; }
  if (!levels.length) return;
  const want = QUALITY_ORDER.indexOf(cfg.quality);
  const pick = levels.filter((l) => QUALITY_ORDER.indexOf(l) >= want).sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b))[0] || levels[levels.length - 2] || levels[0];
  try {
    if (typeof api.setPlaybackQualityRange === 'function') api.setPlaybackQualityRange(pick, pick);
    if (typeof api.setPlaybackQuality === 'function') api.setPlaybackQuality(pick);
    qualityDoneFor = videoId;
  } catch { /* player not ready yet: try again on the next tick */ }
}

async function main(): Promise<void> {
  try { cfg = (await browser.runtime.sendMessage({ type: 'yt:config' })) as Config; } catch { /* defaults */ }
  applyTidyCss();
  // Switches flipped in the dashboard apply to open YouTube tabs right away.
  browser.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch.settings) return;
    void browser.runtime.sendMessage({ type: 'yt:config' }).then((c) => {
      const before = cfg.quality;
      cfg = { ...cfg, ...(c as Config) };
      applyTidyCss();
      if (cfg.quality !== before) qualityDoneFor = '';
      drawMarkers();
    }).catch(() => {});
  });
  if (cfg.promoHints) {
    try { promoNo = ((await browser.storage.local.get('promoNo')).promoNo as typeof promoNo) || {}; } catch { /* none */ }
    browser.runtime.onMessage.addListener((m: { type?: string; videoId?: string; windows?: Promo[]; captions?: boolean }) => {
      if (m?.type !== 'yt:promos' || !m.videoId) return;
      promosByVideo.set(m.videoId, m.windows || []);
      if (m.videoId === videoId) drawMarkers();
      // Chapters alone can arrive first; only captions end the out-of-sight caption load.
      if (m.captions === false) return;
      captionsRead.add(m.videoId);
      if (quietOn) finishQuiet();
    });
  }
  if (!cfg.autoSkip && !cfg.sponsorBlock && !cfg.promoHints && (!cfg.quality || cfg.quality === 'auto')) return;
  watchNavigation();
  if (!MOBILE) addEventListener('keydown', onKey, true);
  // timeupdate fires ~4x/s; the video element is replaced on some navigations,
  // so listen at the document in the capture phase.
  document.addEventListener('timeupdate', (e) => { if (e.target === mainVideo()) onTime(); }, true);
  document.addEventListener('loadedmetadata', () => setTimeout(drawMarkers, 300), true);
  document.addEventListener('durationchange', () => setTimeout(drawMarkers, 300), true);
  // YouTube mutates its DOM constantly; a cheap poll beats a subtree observer.
  setInterval(() => {
    handleAds();
    ensureMarkButton();
    applyQuality();
    sendVideoInfo();
    quietlyLoadCaptions();
    if ((segments.length || livePromos().length) && cfg.markers && !document.querySelector('.gr-sb-marker')) drawMarkers();
  }, 300);
}

void main();
void adsSkipped;
