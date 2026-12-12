Open-source content blocker (GPL-3.0). Source: https://github.com/ExfilBravo/getreckedads (same as the uploaded package).

BUILD (deterministic; details in BUILDING.md): Node 24 + npm 11. Run "npm ci" then "node build.mjs". Output is dist/. Bundled with esbuild, not minified. CI rebuilds it on Ubuntu ARM64 with identical checksums.

GENERATED / DATA FILES
- snapshot/engine.bin, attribution.bin: serialized filter engine (@ghostery/adblocker, MPL-2.0), compiled by build.mjs from the filter lists in assets/lists/.
- scriptlets/*.js, redirects/*.js: uBlock Origin scriptlets and stand-ins (GPL-3.0), written verbatim from assets/resources.json.
- consent-rules.json: DuckDuckGo autoconsent rules (MPL-2.0), copied from node_modules.
- src/shared/admodel.json: weights of a tiny local neural network (58-24-1) run by src/content/aihunter.ts. Data, not code.

REMOTE CONTENT: filter lists are downloaded over HTTPS as data. No remote code; scriptlets come only from bundled files.

DATA COLLECTION (required "none", optional "browsingActivity")
- SponsorBlock lookups send the first 4 hex chars of SHA-256(YouTube video ID) to sponsor.ajay.app (hash-prefix API). Only after the user grants the optional permission via permissions.request({data_collection:['browsingActivity']}) in a click handler (welcome page, Features page, or popup). Gate: src/background/sbconsent.ts and sponsorSegments() in src/background/youtube.ts.
- "Share with SponsorBlock": a button the user presses to submit one segment they marked (video ID, times, category, random anonymous ID). Single user-initiated action.
- Everything else is local: AI model, caption promo detection (reads the YouTube player's own caption download via filterResponseData, unchanged, plus the chapter timestamps in the description the player already has), link cleaning, stats. CNAME uncloaking uses browser.dns. "Copy to another device" puts settings in a link's #fragment the user shares.

PERMISSIONS: <all_urls>, webRequest, webRequestBlocking (blocking); webNavigation, tabs (per-tab counts, badge, site switches); scripting (scriptlets before page scripts); dns (CNAME uncloaking); storage, unlimitedStorage (lists, engine cache); alarms (list updates); menus ("Hide this element").

TRY IT: open a news site (ads blocked, badge counts). On YouTube, press "Turn on SponsorBlock skipping" on the welcome page; sponsor segments are then skipped with an Undo toast. Toolbar popup > "Hide an element" opens the picker.
