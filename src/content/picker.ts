// Element picker: hover to highlight, click to choose, widen or narrow the
// choice, see a live preview of everything the rule would hide, then save it.
import { features, featureContext } from '../shared/adfeatures';

const w = window as unknown as { __grAdsPicker?: boolean; __grAdsPickerLoaded?: boolean };

function stableClass(c: string): boolean {
  // Skip generated class names (css-1x9ab2, sc-AxjAm, jsx-123456789, a8Kd2x, ...).
  if (c.length < 2 || c.length > 40) return false;
  if (/\d{3,}/.test(c)) return false;
  if (/^(css|sc|jsx|emotion|styled|svelte)-/.test(c)) return false;
  if (/^[a-z0-9_-]{5,10}$/i.test(c) && /\d/.test(c) && /[a-z]/i.test(c)) return false;
  return true;
}

function stableId(id: string): boolean {
  return id.length < 50 && !/\d{4,}|^[0-9a-f-]{16,}$|^:r/.test(id);
}

function partFor(el: Element): string {
  if (el.id && stableId(el.id)) return `#${CSS.escape(el.id)}`;
  let s = el.tagName.toLowerCase();
  const classes = [...el.classList].filter(stableClass).slice(0, 3);
  if (classes.length) s += classes.map((c) => `.${CSS.escape(c)}`).join('');
  else {
    for (const a of ['data-testid', 'data-ad', 'data-ad-slot', 'aria-label', 'role', 'name']) {
      const v = el.getAttribute(a);
      if (v && v.length < 60) { s += `[${a}="${v.replace(/"/g, '\\"')}"]`; break; }
    }
  }
  return s;
}

/** A short selector that matches `el`, as specific as needed but no more. */
function selectorFor(el: Element): string {
  let sel = partFor(el);
  let cur = el;
  for (let depth = 0; depth < 4; depth++) {
    let n = 0;
    try { n = document.querySelectorAll(sel).length; } catch { break; }
    if (n <= 1 || sel.startsWith('#')) break;
    const parent = cur.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) break;
    sel = `${partFor(parent)} > ${sel}`;
    cur = parent;
  }
  return sel;
}

function run(target?: Element | null): void {
  // Phones and tablets: tap to pick, a bottom sheet with finger-sized buttons,
  // and an on-screen Cancel (there's no Esc key).
  const touch = matchMedia('(pointer: coarse)').matches;
  let chosen: Element | null = null;
  let previewOn = true;
  const previewed = new Set<HTMLElement>();
  const root = document.createElement('div');
  root.setAttribute('style', 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none');
  const shadow = root.attachShadow({ mode: __TEST__ ? 'open' : 'closed' }); // open only so tests can press its buttons
  shadow.innerHTML = `
<style>
  :host { all: initial; }
  .hl { position: fixed; border: 2px solid #ff5a36; background: rgba(255,90,54,.18); border-radius: 3px; pointer-events: none; transition: all .06s; }
  .tag { position: fixed; background: #ff5a36; color: #fff; font: 600 11px/1 ui-monospace,monospace; padding: 4px 6px; border-radius: 4px; pointer-events: none; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .panel { position: fixed; right: 16px; bottom: 16px; width: min(420px, calc(100vw - 32px)); background: #16161a; color: #f2f2f5; border: 1px solid #2c2c33; border-radius: 14px; padding: 14px; font: 14px/1.4 system-ui,sans-serif; box-shadow: 0 12px 40px rgba(0,0,0,.45); pointer-events: auto; display: none; }
  .panel.show { display: block; }
  .row { display: flex; gap: 8px; align-items: center; margin-top: 10px; }
  h3 { margin: 0 0 4px; font-size: 15px; } .muted { color: #a0a0ab; font-size: 12px; }
  textarea { width: 100%; box-sizing: border-box; min-height: 56px; margin-top: 8px; background: #0d0d10; color: #f2f2f5; border: 1px solid #2c2c33; border-radius: 8px; padding: 8px; font: 12px/1.4 ui-monospace,monospace; resize: vertical; }
  button { font: 600 13px system-ui,sans-serif; border-radius: 8px; border: 1px solid #2c2c33; background: #23232a; color: #f2f2f5; padding: 7px 10px; cursor: pointer; }
  button.primary { background: #ff5a36; border-color: #ff5a36; color: #fff; }
  button:hover { filter: brightness(1.15); } .grow { flex: 1; }
  .hint button { margin-left: 10px; padding: 4px 10px; pointer-events: auto; }
  .touch .panel { left: 0; right: 0; bottom: 0; width: auto; border-radius: 16px 16px 0 0; padding: 16px 14px calc(14px + env(safe-area-inset-bottom)); font-size: 15px; }
  .touch button { min-height: 44px; font-size: 15px; padding: 10px 12px; }
  .touch .hint { font-size: 15px; padding: 10px 14px; top: 10px; width: max-content; max-width: calc(100vw - 24px); }
  .touch .hint button { min-height: 36px; padding: 6px 12px; }
  .touch textarea { min-height: 44px; font-size: 13px; }
  .touch h3 { font-size: 17px; }
  .count { font-weight: 700; color: #ff8a6b; }
  .hint { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); background: #16161a; color: #f2f2f5; font: 13px system-ui,sans-serif; padding: 8px 12px; border-radius: 10px; border: 1px solid #2c2c33; pointer-events: none; }
  .hint.low { top: auto; bottom: 12px; }
  .hint b { color: #ff8a6b; }
</style>
<div class="wrap${touch ? ' touch' : ''}">
<div class="hl" hidden></div><div class="tag" hidden></div>
<div class="hint">${touch ? 'Tap the thing you want gone.' : 'Click the thing you want gone. <b>Esc</b> to cancel.'}<button data-a="cancel">Cancel</button></div>
<div class="panel">
  <h3>Hide this element</h3>
  <div class="muted">Rule preview: <span class="count">0</span> element(s) on this page will be hidden.</div>
  <div class="row"><button data-a="wider" class="grow" title="Select the surrounding box">${touch ? 'Bigger area ↑' : 'Wider ↑'}</button><button data-a="narrower" class="grow" title="Go back to a smaller box">${touch ? 'Smaller ↓' : 'Narrower ↓'}</button></div>
  <div class="row"><button data-a="again" class="grow">Pick something else</button><button data-a="preview" class="grow">Preview: on</button></div>
  <textarea spellcheck="false"></textarea>
  <div class="row"><button data-a="cancel" class="grow">Cancel</button><button data-a="save" class="primary grow">Hide it for good</button></div>
</div>
</div>`;
  const hl = shadow.querySelector('.hl') as HTMLElement;
  const tag = shadow.querySelector('.tag') as HTMLElement;
  const panel = shadow.querySelector('.panel') as HTMLElement;
  const hint = shadow.querySelector('.hint') as HTMLElement;
  const ta = shadow.querySelector('textarea') as HTMLTextAreaElement;
  const count = shadow.querySelector('.count') as HTMLElement;
  const previewBtn = shadow.querySelector('[data-a=preview]') as HTMLButtonElement;
  document.documentElement.append(root);
  const history: Element[] = [];
  const host = location.hostname.replace(/^www\./, '');

  const box = (el: Element | null) => {
    if (!el) { hl.hidden = true; tag.hidden = true; return; }
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    hl.hidden = false;
    tag.textContent = partFor(el);
    Object.assign(tag.style, { left: `${Math.max(4, r.left)}px`, top: `${Math.max(4, r.top - 22)}px` });
    tag.hidden = false;
  };
  const clearPreview = () => { previewed.forEach((e) => e.style.removeProperty('display')); previewed.clear(); };
  const currentSelector = () => ta.value.replace(/^[^#]*##/, '').trim();
  const refresh = () => {
    clearPreview();
    let els: Element[] = [];
    try { els = [...document.querySelectorAll(currentSelector())]; } catch { count.textContent = 'invalid'; return; }
    count.textContent = String(els.length);
    if (previewOn) for (const e of els) { if (e instanceof HTMLElement && !root.contains(e)) { e.style.setProperty('display', 'none', 'important'); previewed.add(e); } }
  };
  let chosenSignals: Float32Array | null = null;
  const choose = (el: Element) => {
    chosen = el;
    // Read the box's signals while it is still visible (the preview hides it):
    // if the user saves, this becomes an "ad the AI missed" example.
    clearPreview();
    const r = el.getBoundingClientRect();
    chosenSignals = r.width >= 60 && r.height >= 30 ? features(el, featureContext(), r) : null;
    ta.value = `${host}##${selectorFor(el)}`;
    panel.classList.add('show');
    hint.hidden = true;
    box(null);
    refresh();
  };

  const onMove = (e: MouseEvent) => {
    if (chosen) return;
    // Keep the hint out of the way of whatever you are pointing at.
    hint.classList.toggle('low', e.clientY < 100);
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== root) box(el);
  };
  const onClick = (e: MouseEvent) => {
    if (e.composedPath().includes(root)) return;
    e.preventDefault();
    e.stopPropagation();
    if (chosen) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== root) choose(el);
  };
  const stopAll = (e: Event) => { if (!e.composedPath().includes(root) && !chosen) { e.preventDefault(); e.stopPropagation(); } };
  const finish = () => {
    clearPreview();
    root.remove();
    removeEventListener('mousemove', onMove, true);
    removeEventListener('click', onClick, true);
    removeEventListener('mousedown', stopAll, true);
    removeEventListener('mouseup', stopAll, true);
    removeEventListener('keydown', onKey, true);
    w.__grAdsPicker = false;
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); finish(); } };

  shadow.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('button')?.dataset.a;
    if (!a) return;
    if (a === 'cancel') finish();
    else if (a === 'wider' && chosen?.parentElement && chosen.parentElement !== document.body) { history.push(chosen); choose(chosen.parentElement); }
    else if (a === 'narrower' && history.length) choose(history.pop()!);
    else if (a === 'again') {
      clearPreview();
      chosen = null;
      chosenSignals = null;
      history.length = 0;
      panel.classList.remove('show');
      hint.hidden = false;
    }
    else if (a === 'preview') { previewOn = !previewOn; previewBtn.textContent = `Preview: ${previewOn ? 'on' : 'off'}`; refresh(); }
    else if (a === 'save') {
      const filter = ta.value.trim();
      const selector = currentSelector();
      browser.runtime.sendMessage({ type: 'picker:add', filter, selector }).catch(() => {});
      if (chosenSignals) {
        browser.runtime.sendMessage({
          type: 'ai:feedback', label: 1, source: 'picker', site: location.hostname,
          f: Array.from(chosenSignals, (v) => Math.round(v * 1e4) / 1e4),
        }).catch(() => {});
      }
      finish();
    }
  });
  ta.addEventListener('input', refresh);
  addEventListener('mousemove', onMove, true);
  addEventListener('click', onClick, true);
  addEventListener('mousedown', stopAll, true);
  addEventListener('mouseup', stopAll, true);
  addEventListener('keydown', onKey, true);
  if (target) choose(target);
}

if (!w.__grAdsPickerLoaded) {
  w.__grAdsPickerLoaded = true;
  browser.runtime.onMessage.addListener((m: { type?: string; targetElementId?: number }) => {
    if (m?.type !== 'picker:go' || w.__grAdsPicker) return undefined;
    w.__grAdsPicker = true;
    let target: Element | null = null;
    if (typeof m.targetElementId === 'number') {
      try { target = (browser.menus as unknown as { getTargetElement(id: number): Element | null }).getTargetElement(m.targetElementId); } catch { /* ignore */ }
    }
    run(target);
    return undefined;
  });
}
