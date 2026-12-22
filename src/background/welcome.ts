// SponsorBlock lookups send SponsorBlock the first 4 characters of a hash of
// the YouTube video ID. Mozilla counts that as "browsing activity", so the
// manifest lists it as required data collection: Firefox shows it in the
// install prompt and installing is the OK. Lookups are on by default; the
// SponsorBlock switch under Features turns them off. Your own ✂ marks and
// promos found in captions stay local. "Share with SponsorBlock" is a single
// action you start yourself.

/** Opens the welcome page on a fresh install. */
export async function welcomeOnInstall(details: browser.runtime._OnInstalledDetails): Promise<void> {
  if (__TEST__ || details.temporary || details.reason !== 'install') return;
  await browser.tabs.create({ url: browser.runtime.getURL('dashboard.html#welcome') });
}
