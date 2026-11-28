// YouTube ad removal at the data layer: delete ad payloads from InnerTube
// JSON before the player or feed renderer ever sees them. Shared by the
// network-level filter (background) and the page-world hook.

export const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams', 'adBreakParams'];
export const AD_ITEM_KEYS = [
  'adSlotRenderer', 'promotedSparklesWebRenderer', 'promotedSparklesTextSearchRenderer', 'promotedVideoRenderer',
  'compactPromotedVideoRenderer', 'searchPyvRenderer', 'bannerPromoRenderer', 'statementBannerRenderer',
  'inFeedAdLayoutRenderer', 'brandVideoShelfRenderer', 'brandVideoSingletonRenderer', 'actionCompanionAdRenderer',
  'adActionInterstitialRenderer', 'displayAdRenderer', 'companionSlotRenderer', 'carouselAdRenderer',
  'mealbarPromoRenderer', 'merchandiseShelfRenderer', 'compactPromotedItemRenderer', 'shoppingCarouselRenderer',
];
const ITEM_SET = new Set(AD_ITEM_KEYS);

function isAdItem(o: unknown): boolean {
  if (!o || typeof o !== 'object') return false;
  const rec = o as Record<string, unknown>;
  for (const k in rec) if (ITEM_SET.has(k)) return true;
  // Home feed tiles wrap the ad: richItemRenderer.content.adSlotRenderer
  const rich = rec.richItemRenderer as Record<string, unknown> | undefined;
  if (rich && isAdItem(rich.content)) return true;
  const section = rec.richSectionRenderer as Record<string, unknown> | undefined;
  if (section && isAdItem(section.content)) return true;
  // Shorts: an ad entry carries adClientParams on its watch endpoint.
  const cmd = rec.command as Record<string, Record<string, unknown>> | undefined;
  if (cmd?.reelWatchEndpoint?.adClientParams) return true;
  return false;
}

/** Prunes in place; returns the number of things removed. */
export function prune(root: unknown, depth = 0): number {
  if (!root || typeof root !== 'object' || depth > 40) return 0;
  let n = 0;
  if (Array.isArray(root)) {
    for (let i = root.length - 1; i >= 0; i--) {
      if (isAdItem(root[i])) { root.splice(i, 1); n++; } else n += prune(root[i], depth + 1);
    }
    return n;
  }
  const rec = root as Record<string, unknown>;
  for (const k of AD_KEYS) {
    if (k in rec) { delete rec[k]; n++; }
  }
  for (const k in rec) {
    const v = rec[k];
    if (v && typeof v === 'object') n += prune(v, depth + 1);
  }
  return n;
}

export const YT_API = /^https:\/\/(www|m|music)\.youtube\.com\/youtubei\/v1\/(player|next|browse|search|get_watch|reel\/reel_item_watch|reel\/reel_watch_sequence)\b/;
