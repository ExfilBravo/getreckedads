// Injected on demand into frames where cookie-banner handling is on.
import AutoConsent from '@duckduckgo/autoconsent';

const w = window as unknown as { __grAdsConsent?: boolean };
if (!w.__grAdsConsent) {
  w.__grAdsConsent = true;
  const ac = new AutoConsent((msg: unknown) => browser.runtime.sendMessage({ type: 'ac', msg }) as Promise<void>);
  browser.runtime.onMessage.addListener((m: { type?: string; msg?: unknown }) => {
    if (m?.type !== 'ac') return undefined;
    return Promise.resolve(ac.receiveMessageCallback(m.msg as never));
  });
}
