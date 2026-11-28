// Toolbar popup: this site's status, the per-site switch, the "site broken?"
// flow, the element picker and a peek at what got blocked.
import { downloadJson, esc, fmtAgo, fmtDuration, fmtNum, stamp } from './fmt';

interface State {
  hostname: string; site: string; web: boolean; mode: 'on' | 'relaxed' | 'off';
  rule?: { mode: string; until?: number }; enabled: boolean;
  blocked: number; allowed: number; cleaned: number; uncloaked: number; sponsor: number; ytPruned: number; ai: number; aiOn: boolean;
  consent?: { cmp: string; status: string };
  topHosts: [string, number][];
  engine: { source: string; builtAt: number; lastUpdate: number; updating: boolean; lastError: string };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
let tab: browser.tabs.Tab | undefined;
let st: State;

async function load(): Promise<void> {
  [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  st = await browser.runtime.sendMessage({ type: 'popup:state', tabId: tab?.id, url: tab?.url || '' });
  render();
}

function chip(label: string, n: number | string): string {
  return `<span class="chip"><b>${n}</b> ${label}</span>`;
}

function render(): void {
  document.body.classList.toggle('disabled-site', !st.web);
  $('host').textContent = st.web ? st.hostname : 'This page can’t be filtered';
  const status = $('status');
  status.className = `status ${st.mode}`;
  const untilTxt = st.rule?.until ? ` · back on ${new Date(st.rule.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
  status.textContent = !st.enabled ? 'Turned off everywhere'
    : st.mode === 'on' ? 'Protected'
      : st.mode === 'relaxed' ? 'Relaxed: ads and trackers only'
        : `Off on this site${untilTxt}`;
  if (!st.web) status.hidden = true;
  $('count').textContent = String(st.blocked);
  $('countLabel').textContent = st.blocked === 1 ? 'thing blocked on this page' : 'things blocked on this page';

  const chips: string[] = [];
  if (st.cleaned) chips.push(chip(st.cleaned === 1 ? 'link cleaned' : 'links cleaned', st.cleaned));
  if (st.uncloaked) chips.push(chip('disguised trackers', st.uncloaked));
  if (st.ytPruned) chips.push(chip('YouTube ad payloads', st.ytPruned));
  if (st.ai) chips.push(`<span class="chip"><b>${st.ai}</b> caught by AI <button class="linkbtn" id="aiUndo" title="Show them again and stop the AI on this site">undo</button></span>`);
  if (st.sponsor) chips.push(chip(st.sponsor === 1 ? 'sponsor skipped' : 'sponsors skipped', st.sponsor));
  if (st.consent) {
    const word = st.consent.status === 'rejected' ? 'rejected' : st.consent.status === 'hidden' ? 'hidden' : st.consent.status === 'failed' ? 'not handled' : 'found';
    chips.push(`<span class="chip">Cookie banner <b>${word}</b></span>`);
  }
  $('chips').innerHTML = chips.join('');
  document.getElementById('aiUndo')?.addEventListener('click', async () => {
    await browser.runtime.sendMessage({ type: 'ai:undo', tabId: tab?.id, site: st.site });
    await load();
  });

  const toggle = $<HTMLInputElement>('siteToggle');
  toggle.checked = st.mode !== 'off';
  toggle.disabled = !st.enabled;
  $('powerTitle').textContent = st.mode === 'off' ? 'Blocking is off here' : 'Blocking on this site';
  $('powerSub').textContent = st.mode === 'off' ? 'Turn it back on with the switch' : st.mode === 'relaxed' ? 'Relaxed mode keeps ads and trackers blocked' : 'Ads, trackers and annoyances';
  $('pauseRow').hidden = st.mode === 'off';

  $('fixpanel').hidden = st.mode !== 'relaxed';
  if (st.mode === 'relaxed') renderFixStep2();

  const hosts = $('hosts');
  hosts.innerHTML = '';
  for (const [h, n] of st.topHosts.slice(0, 4)) {
    const li = document.createElement('li');
    const a = document.createElement('span'); a.textContent = h;
    const b = document.createElement('span'); b.textContent = String(n);
    li.append(a, b);
    hosts.append(li);
  }
  $('hostsBox').hidden = st.topHosts.length === 0;

  void fillWeek();
  void fillSbAsk();
  const e = st.engine;
  $('foot').textContent = e.updating ? 'Updating filter lists…'
    : e.lastError ? `List update problem: ${e.lastError}`
      : `Filter lists from ${fmtAgo(Math.max(e.builtAt, e.lastUpdate))}`;
}

/** On YouTube, while SponsorBlock lookups wait for the OK: one button that asks Firefox. */
async function fillSbAsk(): Promise<void> {
  const b = $('sbAsk') as HTMLButtonElement;
  const yt = /(^|\.)youtube\.com$/.test(st.hostname || '');
  const ok = yt ? Boolean(await browser.runtime.sendMessage({ type: 'sb:consent' }).catch(() => true)) : true;
  b.hidden = ok;
}

/** One line: what got wrecked in the last 7 days; opens the weekly card. */
async function fillWeek(): Promise<void> {
  const w = (await browser.runtime.sendMessage({ type: 'stats:week' }).catch(() => null)) as { totals: { blocked: number; sponsorSeconds: number; consent: number } } | null;
  const b = $('weekLine') as HTMLButtonElement;
  if (!w || !w.totals.blocked) { b.hidden = true; return; }
  const t = w.totals;
  b.textContent = `This week: ${fmtNum(t.blocked)} wrecked${t.sponsorSeconds ? ` · ${fmtDuration(t.sponsorSeconds)} of sponsors skipped` : ''}${t.consent ? ` · ${fmtNum(t.consent)} cookie banners` : ''} ›`;
  b.hidden = false;
}

async function setSite(mode: 'on' | 'relaxed' | 'off', untilMinutes?: number, reload = true): Promise<void> {
  await browser.runtime.sendMessage({ type: 'site:set', site: st.site, mode, untilMinutes });
  if (reload && tab?.id !== undefined) await browser.tabs.reload(tab.id);
  await load();
}

function renderFixStep1(): void {
  const p = $('fixpanel');
  p.hidden = false;
  p.innerHTML = `<p><b>Step 1 of 2.</b> Switch this site to <b>Relaxed</b>: ads and trackers stay blocked, but page fixes, element hiding, cookie handling and link cleaning turn off here.</p>
  <div class="row"><button class="ghost" data-x="cancel">Never mind</button><button class="primary" data-x="relax">Try it and reload</button></div>`;
}

function renderFixStep2(): void {
  const p = $('fixpanel');
  p.innerHTML = `<p><b>Relaxed mode is on for ${esc(st.site)}.</b> Did that fix the page?</p>
  <div class="row"><button class="primary" data-x="keep">Yes, keep it</button><button data-x="off">No, turn off here</button></div>
  <div class="row" style="margin-top:8px"><button class="ghost" data-x="restore">Go back to full blocking</button></div>`;
}

$('fixpanel').addEventListener('click', async (e) => {
  const x = (e.target as HTMLElement).closest('button')?.dataset.x;
  if (x === 'cancel') $('fixpanel').hidden = true;
  if (x === 'relax') await setSite('relaxed');
  if (x === 'keep') window.close();
  if (x === 'off') await setSite('off');
  if (x === 'restore') await setSite('on');
});
$('broken').addEventListener('click', () => { if (st.mode === 'relaxed') renderFixStep2(); else renderFixStep1(); });
$('siteToggle').addEventListener('change', (e) => { void setSite((e.target as HTMLInputElement).checked ? 'on' : 'off'); });
document.querySelectorAll<HTMLButtonElement>('[data-pause]').forEach((b) => b.addEventListener('click', () => {
  const m = Number(b.dataset.pause);
  void setSite('off', m || undefined);
}));
$('pick').addEventListener('click', async () => {
  if (tab?.id !== undefined) await browser.runtime.sendMessage({ type: 'picker:start', tabId: tab.id });
  window.close();
});
$('logBtn').addEventListener('click', async () => {
  await browser.tabs.create({ url: browser.runtime.getURL(`dashboard.html#log${tab?.id !== undefined ? `:${tab.id}` : ''}`) });
  window.close();
});
$('sbAsk').addEventListener('click', async () => {
  let ok = false;
  try { ok = await browser.permissions.request({ data_collection: ['browsingActivity'] } as unknown as browser.permissions.Permissions); } catch { ok = false; }
  ($('sbAsk') as HTMLButtonElement).hidden = ok;
  if (ok && tab?.id !== undefined) await browser.tabs.reload(tab.id);
});
$('weekLine').addEventListener('click', async () => { await browser.tabs.create({ url: browser.runtime.getURL('dashboard.html#overview') }); window.close(); });
$('dash').addEventListener('click', async () => { await browser.runtime.openOptionsPage(); window.close(); });

document.getElementById('saveLog')?.addEventListener('click', async () => {
  const data = await browser.runtime.sendMessage({ type: 'log:export', tabId: tab?.id });
  downloadJson(data, `getreckedads-log-${st.hostname || 'page'}-${stamp()}.json`);
  const b = document.getElementById('saveLog');
  if (b) b.textContent = 'Saved to Downloads';
});

void load();
setInterval(() => { void load(); }, 1500);
