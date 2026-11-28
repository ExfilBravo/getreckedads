// Cookie banners: DuckDuckGo's autoconsent rules click "reject" for us.
// The (large) consent script is only injected into frames where it is on.
import { evalSnippets, filterCompactRules } from '@duckduckgo/autoconsent';
import { settings, siteMode } from './settings-store';
import { addLog, tabState, stats } from './tabs';

let compact: unknown = null;
async function rules(): Promise<unknown> {
  if (!compact) compact = await fetch(browser.runtime.getURL('consent-rules.json')).then((r) => r.json());
  return compact;
}

function hostOf(url?: string): string {
  try { return url ? new URL(url).hostname : ''; } catch { return ''; }
}

export function consentWanted(topUrl: string | undefined): boolean {
  return settings().cookies.autoReject && siteMode(hostOf(topUrl)) === 'on';
}

// Consent popups live in the top page or in an iframe from a consent platform.
// Every other frame (ads, embeds, widgets) is skipped: that's most frames.
const CMP_FRAME = /consent|cookie|cmp|gdpr|privacy|sourcepoint|onetrust|cookielaw|didomi|trustarc|truste|quantcast|usercentrics|cookiebot|consensu|fundingchoices|iubenda|termly|osano|ketch|axeptio|sp-prod|privacy-mgmt/i;
export function consentFrameWanted(frameId: number, frameUrl: string): boolean {
  if (frameId === 0) return true;
  try { return CMP_FRAME.test(new URL(frameUrl).hostname) || CMP_FRAME.test(new URL(frameUrl).pathname); } catch { return false; }
}

export async function injectConsent(tabId: number, frameId: number): Promise<void> {
  await browser.tabs.executeScript(tabId, { file: '/consent.js', frameId, runAt: 'document_start', matchAboutBlank: false }).catch(() => {});
}

function reply(tabId: number, frameId: number, msg: unknown): void {
  browser.tabs.sendMessage(tabId, { type: 'ac', msg }, { frameId }).catch(() => {});
}

export async function onConsentMessage(msg: { type: string; [k: string]: unknown }, sender: browser.runtime.MessageSender): Promise<void> {
  const tabId = sender.tab?.id;
  const frameId = sender.frameId ?? 0;
  if (tabId === undefined) return;
  const url = sender.url || '';
  switch (msg.type) {
    case 'init': {
      const enabled = consentWanted(sender.tab?.url);
      const filtered = filterCompactRules(await rules() as never, { url, mainFrame: frameId === 0 });
      reply(tabId, frameId, {
        type: 'initResp',
        rules: { autoconsent: [], compact: filtered },
        config: {
          enabled,
          autoAction: 'optOut',
          enablePrehide: true,
          enableCosmeticRules: true,
          enableGeneratedRules: true,
          // Heuristic popup hunting was ~70% of all our CPU in profiling (it walks
          // the whole DOM repeatedly). The rule set covers the real consent
          // platforms; banners outside it are hidden by the cookie filter lists.
          enableHeuristicDetection: false,
          enablePopupMutationObserver: false,
          heuristicMode: 'off',
          detectRetries: 6,
          logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
        },
      });
      break;
    }
    case 'eval': {
      const snippet = (evalSnippets as Record<string, () => unknown>)[msg.snippetId as string];
      let result: unknown = false;
      if (snippet) {
        try {
          const [r] = await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, world: 'MAIN', func: snippet } as never) as { result: unknown }[];
          result = r?.result;
        } catch { result = false; }
      }
      reply(tabId, frameId, { type: 'evalResp', id: msg.id, result });
      break;
    }
    case 'popupFound':
      tabState(tabId).consent = { cmp: String(msg.cmp), status: 'found' };
      break;
    case 'optOutResult':
      tabState(tabId).consent = { cmp: String(msg.cmp), status: msg.result ? 'rejected' : 'failed' };
      addLog({ kind: 'consent', tabId, url, detail: `${msg.result ? 'rejected' : 'could not reject'} cookies on the ${msg.cmp} banner` });
      if (msg.result) { stats.consent++; stats.dirty = true; }
      break;
    case 'autoconsentDone':
      tabState(tabId).consent = { cmp: String(msg.cmp), status: msg.isCosmetic ? 'hidden' : 'rejected' };
      if (msg.isCosmetic) addLog({ kind: 'consent', tabId, url, detail: `hid the ${msg.cmp} cookie banner` });
      break;
    default:
      break;
  }
}
