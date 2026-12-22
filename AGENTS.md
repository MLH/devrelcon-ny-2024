# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Project Overview

DevRelCon NY conference website, built on the [Hoverboard](https://github.com/gdg-x/hoverboard) template (v3). It's a PWA for the DevRelCon NY conference at Industry City, Brooklyn. Production URL: `https://nyc.devrelcon.dev/`

## Commands

- **Dev server:** `npm start` (runs Rollup + Firebase emulators concurrently)
- **Production build:** `npm run build`
- **Deploy:** `npm run deploy` (builds then deploys to Firebase)
- **Lint all:** `npm run lint` (runs eslint, stylelint, prettier, markdownlint, type checking in parallel)
- **Fix all:** `npm run fix` (auto-fix all linters)
- **Tests:** `npm test` (runs Jest — two projects: "Web" for `src/**/*.test.ts` and "Firestore" for `*.rules.test.ts`)
- **Single test:** `npx jest --testPathPattern=<pattern>` (e.g., `npx jest --testPathPattern=about-block`)
- **Type check web only:** `npx tsc --noEmit`
- **Type check functions:** `npm --prefix ./functions run build`
- **Initialize Firestore data:** `npm run firestore:init`

## Architecture

### Tech Stack

- **Frontend:** Polymer 3 (legacy, being migrated) + LitElement for newer components
- **State Management:** Redux Toolkit (`@reduxjs/toolkit`) with `configureStore`
- **Backend:** Firebase (Firestore, Hosting, Cloud Functions, Auth, Messaging, Storage)
- **Bundler:** Rollup with TypeScript plugin
- **Templating:** Nunjucks for build-time HTML/manifest/markdown template compilation
- **Testing:** Jest with ts-jest, jsdom environment, `@testing-library/dom`
- **Service Worker:** Workbox (generated at build time via rollup-plugin-workbox)

### Key Directories

- `src/` — Frontend source
  - `hoverboard-app.ts` — Root app shell (Polymer element), initializes router and Redux store
  - `router.ts` — Vaadin Router with lazy-loaded page imports
  - `firebase.ts` — Firebase SDK initialization (config loaded from `/__/firebase/init.js` via a `window.firebaseConfig` shim in `index.html`)
  - `components/` — Reusable UI components (about-block, auth-required, hero, markdown, snack-bar)
  - `elements/` — Page-level elements (schedule, speakers, partners, footer, header, dialogs, etc.)
  - `pages/` — Route page components (home, schedule, speakers, FAQ, neighborhood, etc.)
  - `store/` — Redux slices organized by feature domain (auth, blog, speakers, sessions, schedule, etc.)
  - `models/` — TypeScript interfaces/types for domain objects (speaker, session, ticket, etc.) with co-located tests
  - `utils/` — Utilities (analytics, config, data, icons, markdown rendering, etc.)
  - `styles/` — Shared CSS styles
  - `__mocks__/firebase.ts` — Firebase mock for tests
- `functions/` — Firebase Cloud Functions (separate npm project with own `tsconfig.json`)
  - `src/` — Prerendering, notifications, schedule generation, image optimization, Mailchimp subscription
- `config/` — Environment configs (`development.json`, `production.json`) with basepath, URL, and Google Maps API key
- `public/` — Static assets, manifest, and data files
  - `data/settings.json` — Conference content config (navigation, hero settings, UI strings, location, social links)
  - `data/resources.json` — Conference metadata (title, description, dates, ticket links, footer content)
- `utils/build.ts` — Build utilities: Nunjucks template compilation, environment detection. Merges `resources.json` + `settings.json` + env config at build time
- `__tests__/` — Test setup files

### Important Patterns

- **Build-time templating:** `index.html`, `manifest.json`, and markdown files are processed through Nunjucks at build time using data from `public/data/*.json` and `config/*.json`. Variables use `{{ variableName }}` syntax.
- **Firebase config loading:** The app intercepts Firebase's hosted `/__/firebase/init.js` to capture config on `window.firebaseConfig`, then uses it in `src/firebase.ts`. Tests mock this via `src/__mocks__/firebase.ts`.
- **Environment selection:** Set `BUILD_ENV` to override, otherwise `NODE_ENV=production` uses `config/production.json`, everything else uses `config/development.json`.
- **Dual component systems:** The app uses both Polymer 3 (`@polymer/decorators`, `PolymerElement`) for the app shell and older elements, and Lit (`lit`, `LitElement`) for newer components. Both coexist.
- **Jest ES module handling:** Many dependencies are ESM-only; `jest.config.ts` explicitly lists packages that need transformation via `transformIgnorePatterns`.
- **Cloud Functions are a separate project:** `functions/` has its own `package.json`, `node_modules`, and `tsconfig.json`. Install with `npm --prefix ./functions ci`.

### Node Version

- Node 22 (pinned to a specific patched 22.x release in `package.json` engines, `mise.toml`, and `.nvmrc` — keep the three in sync) / npm 10

### CI

GitHub Actions runs `lint`, `test`, and `build` in parallel on push (`.github/workflows/main.yaml`). CI creates an empty `serviceAccount.json` as a stub.

---

## Firestore Data Operations (runbook)

This is the practical guide for updating live conference data — speakers, talks, schedule, photos, partners. The site reads Firestore **live**, so most content changes need **no deploy** (see "Deploy vs. no deploy" below).

### Auth & how to run the admin scripts

All `scripts/` admin tools authenticate via **Application Default Credentials** (`scripts/firebase-config.ts` falls back to ADC when `serviceAccount.json` is the empty `{}` stub). One-time setup:

```bash
gcloud auth application-default login
```

Then prefix script runs with the quota project to avoid ADC warnings:

```bash
GOOGLE_CLOUD_QUOTA_PROJECT=devrelcon-ny-2024 npm run firestore:<script> -- <args>
```

The Firebase/GCP project is **`devrelcon-ny-2024`** (set explicitly in `firebase-config.ts`). Scripts run via `ts-node-script`; `scripts/package.json` marks the dir CommonJS so they work despite the root `"type": "module"`.

### ALWAYS back up first

Before any write, dump the whole database:

```bash
GOOGLE_CLOUD_QUOTA_PROJECT=devrelcon-ny-2024 npm run firestore:dump
```

Writes a timestamped JSON to `backups/` (gitignored) covering every collection + subcollection. The `2026-06-05` dump is the canonical source for previous-year (2024/2025) sessions.

### The data model (how the site renders)

- **`speakers`** — one doc per speaker. Doc id is a slug of the name (`scripts/utils/slug.ts` → lowercase, strip non-alnum, spaces→`_`). `active: true` = shows in the current lineup. `photo`/`photoUrl` = headshot. `history.<year>.talks[]` = archived past talks, each with a `sessionId` linking to `/sessions/<id>`.
- **`sessions`** — one doc per talk. Numeric ids for talks (current year starts at `101`); previous-year archived talks keep their original ids (~132–2539). Non-talk items (breaks, ceremony) use readable string ids and carry `logistics: true`.
- **`schedule`** — one doc per day (`2026-07-22`, `2026-07-23`). Each has `timeslots[]`; each timeslot has one `sessions` entry **per track column**, holding session ids.
- **`generated*`** (`generatedSessions`, `generatedSpeakers`, `generatedSchedule`) — **the collections the frontend actually reads.** A Cloud Function (`functions/src/generate-sessions-speakers-schedule.ts`) regenerates them automatically whenever a `sessions`/`speakers`/`schedule` doc is written. **Never edit `generated*` directly** — edit the source collection and let the function rebuild. It only ever upserts, so deletions in the source must be pruned explicitly (the importer does this).

### Importing talks + speakers from the tracker CSV

The tracker sheet is exported to CSV and imported with:

```bash
GOOGLE_CLOUD_QUOTA_PROJECT=devrelcon-ny-2024 npm run firestore:import-csv -- <csv-path> --replace --dry-run   # preview
GOOGLE_CLOUD_QUOTA_PROJECT=devrelcon-ny-2024 npm run firestore:import-csv -- <csv-path> --replace             # apply
```

**Always `--dry-run` first.** CSV columns: `title, description, stage, day, startTime, endTime, speakerName, speakerTitle, speakerHeadshotUrl, speakerCompany` (+ optional `Ready for Website?` — only `TRUE` rows import).

What `--replace` does: rebuilds `sessions` + `schedule` from the CSV (CSV becomes source of truth), upserts speakers in place, prunes stale `generated*` docs. It **preserves**: sessions referenced by speaker `history` (archived past talks) and sessions marked `logistics: true`; it never reuses their ids for new talks. Speakers already referenced stay; speakers no longer in the CSV are **not** auto-deactivated (a `[warn]` lists them — deactivate by hand if a talk was cancelled).

Import behavior worth knowing:

- Co-presenters = multiple rows with the same `day|stage|startTime|endTime|title`; they merge into one talk with multiple speakers. A speaker listed twice for the same talk is deduped (with a warning).
- Times are normalized (`9:00`, `9:00:00`, `11:30:00` → `HH:MM`).
- Google Drive `file/d/…` headshot links are converted to direct-download form; Drive **folder** links are blanked (can't be one image).
- Speaker photos hosted on our Storage are **preserved** on re-import (the CSV's original Drive link won't clobber them).

**Recurring tracker-sheet gotchas — fix at the source or transform the CSV before importing:**

- `day` sometimes exported as `2026-10-12/13` — must be `2026-07-22/23`.
- `stage` sometimes has `Main Stage` rows — normalize to `5-2-A` (unless a genuine parallel track).
- A `speakerHeadshotUrl` cell sometimes holds the speaker's title text instead of a URL — blank it (import auto-blanks non-URL headshots, but verify).
- A speaker's slug can shift if their name gains/loses an accent (the accented character is stripped, producing a different slug); check for accidental duplicate speaker docs after import.

### Speaker photos

Headshots live in a private Google Drive folder that can't be downloaded anonymously or via gcloud (Drive scope is blocked). Workflow:

1. Download the photos locally (the user does this).
2. Name each file `<speakerDocId>.<ext>` (e.g. `jane_doe.jpg`, `john_smith.png`). Doc id = the slug of their name.
3. Upload + point Firestore at them:

```bash
GOOGLE_CLOUD_QUOTA_PROJECT=devrelcon-ny-2024 npm run firestore:upload-photos -- <dir> [--dry-run]
```

Uploads each image to Storage (`admin-uploads/speakers/photos/…`) and sets `photo`/`photoUrl`. New speakers must exist first (run the import before uploading their photos).

### Company logos

Rendered client-side by **logo.dev** by company name (`src/utils/logos.ts`) — no per-speaker upload needed. The publishable `pk_` key is **referrer-restricted** to `*.devrelcon.dev`/MLH domains, so the site must send an origin referrer (`Referrer-Policy: strict-origin-when-cross-origin` in `firebase.json` + `<meta name="referrer">` in `index.html`). **A 401 from `img.logo.dev` means missing/blocked referrer, not a bad key.**

### Partners

Empty by default → the home page shows a "become a partner" CTA instead of logos (not a bug, not removed — just no data). Populate via the **admin UI at `/admin` → "Partners"** (supports logo image upload). Data shape: `partners/<groupId>` = `{ title, order }`; `partners/<groupId>/items/<itemId>` = `{ name, url, logoUrl, order }`.

### Manual schedule edits (breaks, full-width, room labels)

These are **not** produced by the CSV and are **reset on every `--replace` import** — re-apply after each import.

- **Non-talk / logistics items** (breaks, lunch, ceremony, reception, unconference): stored as `sessions` docs with readable ids and `logistics: true` (which the importer preserves). Existing ids: `opening-ceremony`, `registration-breakfast`, `morning-coffee-networking`, `lunch`, `coffee-break`, `morning-coffee`, `afterparty-networking`, `conference-closing`, `unconference`. The **session docs persist** across imports, but their **placement in a `schedule` timeslot is wiped** and must be re-added.
- **Full-width (span all columns):** a talk/item spans every track column only when its timeslot has **exactly one** `sessions` entry. Collapse the timeslot to a single entry: `"sessions": [{ "items": ["<id>"] }]`. The CSV importer always emits one entry per track, so talks never auto-span. Re-apply any full-width talks after each import, matching by speaker/title since ids change.
- **Multi-row span** (a session covering a long block, e.g. the unconference): put `extend: N` on the timeslot's session entry — `{ "items": ["unconference"], "extend": 4 }`.
- **Custom room label:** set `trackOverride: "<room>"` on the session doc; otherwise it shows the track column's title.

### Restoring archived previous-year sessions

Speaker `history` links to `/sessions/<id>` for past talks. If those links 404 (session docs missing), restore them from a backup — idempotent, only fills gaps:

```bash
GOOGLE_CLOUD_QUOTA_PROJECT=devrelcon-ny-2024 npm run firestore:restore-sessions -- backups/<dump>.json
```

The `2026-06-05` dump holds all 2024+2025 sessions. `--replace` imports now protect any history-referenced session, so this should rarely be needed again.

### Deploy vs. no deploy

- **Firestore data changes** (imports, photo uploads, schedule/partners edits) — **no deploy.** The site reads Firestore live; changes appear immediately (allow a few seconds for the generate Cloud Function).
- **Code / HTML / `public/data/*.json` settings changes** — **need a deploy.** Push to `main`; GitHub Actions auto-deploys (`deploy.yaml`). `gh` defaults to the fork parent, so always pass `-R MLH/devrelcon-ny-2024` (e.g. `gh run list -R MLH/devrelcon-ny-2024`).

### Verifying a change

After a write, confirm via the `generated*` collections (what the frontend reads), not just the source. A quick inline Node check pattern (used throughout this repo's ops) initializes `firebase-admin` with `applicationDefault()` + `projectId: 'devrelcon-ny-2024'` and reads the doc. Run `npm run lint` and `npx jest --testPathPatterns=scripts` after any change to the import/restore scripts.
