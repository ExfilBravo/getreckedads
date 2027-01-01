<img src="src/static/icons/icon-256.png" width="160" alt="The GetWreckedAds logo: a pop-up window, knocked out cold">

# GetWreckedAds

A Firefox content blocker. It blocks ads and trackers about as well as uBlock Origin, using the same filter lists and Ghostery's open-source filter engine, and adds things uBlock leaves out:

| | |
|---|---|
| **YouTube** | Removes ads from YouTube's data before the player sees it (network-level and in-page). Auto-skips anything that gets through. Built-in **SponsorBlock** with progress-bar markers and an Undo toast. Only a 4-character hash prefix of the video ID is ever sent. A **✂ button** (desktop and phone; `;` on desktop) marks a sponsor read or self-promo SponsorBlock doesn't know, skipped from then on and shareable. **Promos SponsorBlock doesn't know are found in the captions and chapters and skipped automatically** (captions are loaded out of sight when CC is off, then CC is put back as it was; a promo that fills a chapter is skipped to the chapter's exact edges, and chapters named like a sponsor, ad or giveaway are skipped even without captions); Undo jumps back and remembers. Optional: hide Shorts, hide end-screen cards, preferred video quality. |
| **Annoyances** | Rejects cookie banners automatically (DuckDuckGo's autoconsent rules), breaks "turn off your ad blocker" walls, closes floating autoplay video boxes, and **blocks ad pop-ups and pop-unders**: a tab a page opens to an ad is closed, and a page script sending you to an ad is stopped, using the lists' `$popup` rules (Ghostery's engine drops them, so GetWreckedAds runs them in a second small engine). |
| **Easier fixing** | One-click **Site broken?** flow (Relaxed mode, then Off). An element picker with Wider/Narrower and a live preview, with a touch layout on phones. A plain-English log that names the rule and list behind every block. A weekly "what got wrecked" summary. |
| **Your devices** | Works on Firefox for desktop and Android. Copy your setup between phone and computer with a link or QR code, no account: the other device shows exactly what would change before importing. |
| **Privacy** | Strips tracking tags from links (on navigation *and* on copy), skips Google/Facebook/Reddit/LinkedIn/Steam redirect hops, **unmasks CNAME-disguised trackers** via DNS, and trims referrers. |

| **AI ad hunter** | A small neural network that runs in the page, on your computer. It scores boxes for ad signs ("Ad"/"Sponsored" labels, standard ad sizes, ad-network frames and links, ad-tech class names) and hides the ones it's sure are ads, including ads no filter list knows yet. A cheap pre-check means most content boxes are never scored. Undo is in the toolbar popup, and that also switches the AI off for that site. |

Page fixes (uBlock's "scriptlets") run in the page's own context **before any page script, even on sites with a strict Content-Security-Policy**. Ghostery's stock Firefox method (an inline `<script>`) is blocked by CSP. Here each scriptlet is a static extension file registered per hostname, and its arguments arrive through an isolated-world script.

## Install

Get it from Mozilla's add-on site: **https://addons.mozilla.org/firefox/addon/getwreckedads/** (Firefox on desktop and Android, version 140 or later). Mozilla reviews every version and updates arrive by themselves.

On first start it opens a short welcome page. Blocking, cookie banners, link cleaning, SponsorBlock and caption-based promo skipping all work straight away. SponsorBlock lookups send SponsorBlock a 4-character hash prefix of the video ID, so Firefox lists them as browsing activity when you add GetWreckedAds; the SponsorBlock switch (welcome page or Features) turns them off.

## Privacy

Nothing about you or your browsing is collected. Everything runs on your device, with one exception you can switch off: for SponsorBlock skipping, the first 4 characters of a hash of each YouTube video's ID go to sponsor.ajay.app to fetch skip times. Thousands of videos share those 4 characters, so SponsorBlock can't tell what you watch. "Share with SponsorBlock" sends one segment you marked, only when you press it. Filter lists are downloaded as data from their publishers. Details: [privacy policy](https://exfilbravo.github.io/getreckedads-updates/privacy.html).

## Build from source

`npm ci` then `node build.mjs` writes the add-on to `dist/`. The build is deterministic; see [BUILDING.md](BUILDING.md). CI rebuilds it on Linux on every push.

## Develop

```
npm install
npm run fetch-lists   # refresh assets/ (filter lists + scriptlet resources)
npm run build         # dist/ (release) — compiles the bundled engine snapshot
npm run typecheck
npm test              # unit tests
npm run e2e           # hidden Firefox, throwaway profile: smoke + features + YouTube
npm run bench         # side by side: no blocker / uBlock Origin / GetWreckedAds
```

The e2e tests use a separate test build (`dist-test/`). It adds a bridge content script for `http://127.0.0.1/__control` pages, because WebDriver can't open `moz-extension:` pages. Release builds don't include it.

## How it fits together

- `src/background/compile.ts` turns list text into a Ghostery `FiltersEngine`, drops `trusted-*` scriptlets from untrusted lists, and records which list each rule came from (for the log). The build compiles the default lists into `dist/snapshot/engine.bin`, so blocking works the moment it's installed. Updates download every 4 days, with ETags, and rebuild in a Web Worker.
- `net.ts`: webRequest blocking, script stand-ins served as web-accessible files (so CSP can't block them), `$removeparam`, a "this page was blocked" screen, CNAME uncloaking, CSP/HTML filtering, referrer trimming.
- `scriptlets.ts`: per-hostname registration of MAIN-world scriptlet files plus isolated-world arguments. Registration finishes inside onBeforeRequest, so it's always live before the document commits.
- `cosmetics.ts` + `content/main.ts`: user-origin stylesheets (they beat a page's own `!important`), DOM-driven generic hiding, procedural filters (`:has-text`, `:upward`, `:style`, `:remove`…), link cleaning, wall breaker, floating-video closer.
- `youtube.ts` (background, `filterResponseData`), `main-world/youtube.ts` (traps `ytInitialPlayerResponse` and friends), `content/youtube.ts` (auto-skip + SponsorBlock).
- `consent.ts` + `content/consent.ts`: autoconsent, injected only where it's switched on.

## The AI model

- `src/shared/adfeatures.ts`: the 58 signals the model sees. The same code runs in training and in the extension.
- `tools/ai/crawl.mjs`: visits the sites in `tools/ai/sites.txt` in a hidden Firefox with *no* blocker. Boxes the ads filter lists would hide are labelled "ad"; ordinary boxes and the containers around ads are labelled "not ad".
- `tools/ai/train.mjs`: trains the network (58 → 24 → 1). It holds out whole sites for testing and picks the hide threshold on those sites for high precision. It writes `src/shared/admodel.json` (a few KB, bundled into the extension).

To retrain: `node tools/ai/crawl.mjs`, then `node tools/ai/train.mjs`, then build. `tests/e2e/ai.mjs` checks it on a page whose ads no filter list can know.

## Performance

`tests/e2e/profile.mjs ours|ubo|none` runs the same browsing session under Firefox's built-in profiler and adds up the CPU time spent in each extension's code. Cookie-banner rules load only on pages that show a banner. DOM work is batched into idle time. Only the request hooks that need to see every request do.

## Releasing

`npm version patch --no-git-tag-version`, then `npm run sign`: builds, uploads the source package, and submits a listed version for Mozilla's review (the API key lives in a git-ignored `amo-credentials.json`). `npm run sign -- --unlisted` makes a private signed build instead.

Filter lists update themselves: uBlock's quick fixes and unbreak lists every 12 hours, the rest every 4 days. The scriptlet code (`assets/resources.json`, uBlock's scriptlets via Ghostery's mirror) is bundled, not downloaded, because Mozilla's policy forbids remote code. When YouTube changes enough that the lists need new scriptlets, run `npm run fetch-lists`, bump the version, and `npm run sign`.

## Credits and licences

Ghostery adblocker (MPL-2.0), DuckDuckGo autoconsent (MPL-2.0), and uBlock Origin scriptlets and filters (GPLv3). EasyList/EasyPrivacy/Fanboy (GPLv3 / CC BY-SA), AdGuard filters, Peter Lowe's list, malware-filter (URLhaus). SponsorBlock data from sponsor.ajay.app (CC BY-NC-SA 4.0).

## Licence

GPL-3.0 (see [LICENSE](LICENSE)), because it includes uBlock Origin's scriptlets. Third-party parts keep their own licences, listed above.
