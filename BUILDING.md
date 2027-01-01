# Building GetWreckedAds

These steps reproduce the submitted add-on exactly. The build is deterministic:
the same sources give byte-identical files.

## Requirements

- Any OS (built on Windows 11 and checked on Linux). Node.js 24 (24.14 or later) with npm 11.
- About 1 GB of free disk space. No network access is needed after `npm ci`.

## Steps

```sh
npm ci            # installs the exact dependency versions from package-lock.json
node build.mjs    # writes the add-on to dist/
```

`dist/` is the add-on. To package it the way Mozilla receives it:
`npx web-ext build --source-dir dist` (or zip the contents of `dist/`).

## What the build does (build.mjs)

1. Bundles the TypeScript in `src/` with esbuild (not minified) into one file per
   script: `background.js`, `content.js`, `youtube.js`, `youtube-main.js`, `picker.js`,
   `consent.js`, `compiler.js`, `syncpage.js`, `popup.js`, `dashboard.js`, `blocked.js`.
2. Copies the static pages, styles and icons from `src/static/`, plus DuckDuckGo
   autoconsent's rule file from `node_modules/@duckduckgo/autoconsent/rules/compact-rules.json`.
3. Writes one file per uBlock Origin scriptlet into `scriptlets/` and the script
   stand-ins into `redirects/`, taken verbatim from `assets/resources.json` (uBlock
   Origin's resources, via Ghostery's mirror).
4. Compiles the bundled filter-engine snapshot (`snapshot/engine.bin` and
   `snapshot/attribution.bin`) from the filter lists in `assets/lists/` using
   `tools/snapshot-entry.ts` and Ghostery's `@ghostery/adblocker`. These are data:
   the serialized filter engine, so protection works at first start before the lists
   are re-downloaded. They are rebuilt from the same lists by this step.

## Data files that are not built

- `src/static/icons/*.png`: the logo, drawn in Blender by `tools/logo/scene.py` and sized by
  `tools/logo/icons.py`, which also holds the 16-pixel versions.
- `src/shared/admodel.json`: the weights of the small neural network used by the
  "AI ad hunter" (58 inputs, 24 hidden units, 1 output). It is plain numbers; the code
  that runs it is in `src/content/aihunter.ts`, and the features it reads are in
  `src/shared/adfeatures.ts`. It was trained with `tools/ai/train.mjs` on page samples
  collected by `tools/ai/crawl.mjs`; the training data is not included.
- `assets/lists/*.txt` and `assets/resources.json`: public filter lists and uBlock
  Origin's resources, downloaded by `npm run fetch-lists` (`tools/fetch-assets.mjs`).
  At run time the extension downloads fresh copies of the same lists (data only; it never
  downloads code).
