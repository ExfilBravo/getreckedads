import type { NetworkFilter } from '@ghostery/adblocker';

/**
 * May this rule block a whole page (not just something on it)? Only if it names
 * the site (`||bad.example^`) or is written for pages (`$document`). A loose
 * pattern that happens to match an address is about the ads, not the page.
 */
export function mayBlockPage(f: NetworkFilter): boolean {
  if (f.isException() || f.isCSP() || f.isRedirectRule() || f.isReplace() || f.isRemoveParam()) return false;
  return f.isHostnameAnchor() || (f.fromDocument() && !f.fromScript() && !f.fromImage());
}
