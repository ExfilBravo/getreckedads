Hello, and thanks for reviewing GetReckedAds, an open-source content blocker (GPL-3.0). Source: https://github.com/ExfilBravo/getreckedads (the uploaded source package is the same code).

BUILD (exact, deterministic; full details in BUILDING.md)
- Node.js 24 + npm 11, any OS.
- npm ci
- node build.mjs
- The add-on is written to dist/. The code is bundled with esbuild but NOT minified.

GENERATED / DATA FILES
- snapshot/engine.bin and snapshot/attribution.bin: a serialized filter engine (Ghostery's @ghostery/adblocker, MPL-2.0) compiled by build.mjs from the public filter lists in assets/lists/. Rebuilt by the build step above. It lets blocking work at first start before the lists are re-downloaded.
- scriptlets/*.js and redirects/*.js: uBlock Origin's scriptlets and script stand-ins (GPL-3.0), written verbatim from assets/resources.json by build.mjs.
- consent-rules.json: DuckDuckGo autoconsent's rule file (MPL-2.0), copied from node_modules.
- src/shared/admodel.json: numeric weights of a tiny neural network (58 inputs, 24 hidden, 1 output) that scores page boxes for ad signs, run locally by src/content/aihunter.ts. Trained with tools/ai/train.mjs; it is data, not code.

REMOTE CONTENT
- Filter lists (uBlock Origin, EasyList, AdGuard, Peter Lowe, malware-filter) are downloaded over HTTPS as data and parsed by the engine. No remote code is loaded or executed; scriptlets come only from the bundled files.

DATA COLLECTION (manifest: required "none", optional "browsingActivity")
- Optional browsingActivity: SponsorBlock lookups send the first 4 hex characters of the SHA-256 of the current YouTube video ID to sponsor.ajay.app (k-anonymous hash-prefix API). This happens only after the user grants the optional permission with Firefox's prompt (welcome page button, Features page, or the toolbar popup on YouTube), via permissions.request({ data_collection: ['browsingActivity'] }) in a click handler. Without it, no lookup is made (src/background/sbconsent.ts, src/background/youtube.ts sponsorSegments).
- "Share with SponsorBlock": a button the user presses to submit one skip segment they marked (video ID, start/end, category, a random anonymous ID). This is a single user-initiated action.
- Everything else is local: the AI model, caption-based promo detection (reads the YouTube player's own caption download as it passes through webRequest.filterResponseData, unchanged), link cleaning, statistics.
- CNAME uncloaking uses browser.dns.resolve on hostnames the page is already requesting.
- "Copy to another device" puts settings in the #fragment of a link the user chooses to share; the extension sends nothing.

PERMISSIONS
- <all_urls>, webRequest, webRequestBlocking: blocking requests (the core of a content blocker).
- webNavigation, tabs: per-tab counters, the toolbar badge and site switches.
- scripting: per-site page fixes (scriptlets) registered before page scripts run.
- dns: unmasking CNAME-cloaked trackers.
- storage, unlimitedStorage: filter lists and the compiled engine cache (IndexedDB).
- alarms: periodic filter-list update checks.
- menus: right-click "Hide this element…".

HOW TO TRY IT
- Visit any news site: ads are blocked, the toolbar badge counts them, the popup lists what was blocked.
- YouTube: ads removed; after pressing "Turn on SponsorBlock skipping" on the welcome page, sponsor segments are skipped with an Undo toast.
- Toolbar popup > "Hide an element" opens the element picker.
