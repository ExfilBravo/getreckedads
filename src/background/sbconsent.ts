// SponsorBlock lookups send SponsorBlock the first 4 characters of a hash of
// the YouTube video ID. Mozilla counts that as "browsing activity", so it only
// happens after you say yes once (Firefox's own data-consent prompt). Your own
// ✂ marks and promos found in captions never need it: they stay local.
// "Share with SponsorBlock" is a single action you start yourself, which
// Mozilla's rules treat as consent for that one send.
import { settings } from './settings-store';

export const SB_DATA = { data_collection: ['browsingActivity'] } as unknown as browser.permissions.Permissions;
let granted = false;
// Test builds can't click Firefox's prompt; the e2e harness flips this instead.
let testOverride: boolean | null = null;

export function sbConsent(): boolean {
  if (__TEST__ && testOverride !== null) return testOverride;
  return granted;
}

export async function refreshSbConsent(): Promise<boolean> {
  try { granted = await browser.permissions.contains(SB_DATA); } catch { granted = false; }
  return sbConsent();
}

export function setTestSbConsent(on: boolean | null): void { testOverride = on; }

export async function initSbConsent(): Promise<void> {
  if (__TEST__) testOverride = true; // tests start with SponsorBlock allowed; one test checks the gate
  await refreshSbConsent();
  browser.permissions.onAdded.addListener(() => { void refreshSbConsent(); });
  browser.permissions.onRemoved.addListener(() => { void refreshSbConsent(); });
}

/** Opens the welcome page on a fresh install, and once after an update if SponsorBlock still needs your yes. */
export async function welcomeOnInstall(details: browser.runtime._OnInstalledDetails): Promise<void> {
  if (__TEST__ || details.temporary) return;
  const needs = settings().youtube.sponsorBlock && !(await refreshSbConsent());
  if (details.reason === 'install') {
    await browser.tabs.create({ url: browser.runtime.getURL('dashboard.html#welcome') });
    return;
  }
  if (details.reason !== 'update' || !needs) return;
  const { sbAskShown } = await browser.storage.local.get('sbAskShown');
  if (sbAskShown) return;
  await browser.storage.local.set({ sbAskShown: true });
  await browser.tabs.create({ url: browser.runtime.getURL('dashboard.html#welcome') });
}
