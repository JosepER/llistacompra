# Handover: llistacompra

State of the project on 2026-12-06, for whoever picks it up next (a person
or a coding agent). Read this first, then [SPEC.md](SPEC.md) for the full
behaviour and [AGENTS.md](AGENTS.md) for the coding rules.

## What it is

A static web app: tick products from a supermarket checklist, set
quantities and optional comments, and send the resulting text list on
WhatsApp. Interface in English (default), Catalan and Spanish. No backend,
no accounts: everything is saved in the browser's `localStorage`.

## Where things are

| What | Where |
|---|---|
| Live app (production) | <https://joseper.github.io/llistacompra/> |
| Pre-prod theme preview | <https://joseper.github.io/llistacompra/preprod/> |
| Repository | <https://github.com/JosepER/llistacompra> (public, branch `main`) |
| Hosting | GitHub Pages, `main` branch, repository root. Every push to `main` goes live in about a minute |
| Specification | [SPEC.md](SPEC.md) |
| Default products | [data/products.json](data/products.json) (37 products, 9 categories, `schemaVersion` 2) |

## Status

Done and live:

- Checklist grouped by category, sorted by name, accent-insensitive search.
- Quantity stepper (1–99) and an optional comment per ticked product. The
  comment field is hidden behind an "Add comment" button so ticked rows
  stay one line high.
- Product variants: milk, yogurt, skyr, bread, rice, coffee, water and tofu
  show a "More options" button when ticked that opens an "Any type"
  picker (e.g. milk → whole, yogurt → 0% fat); folded, the chosen kind
  shows under the name. The chosen kind goes in the list text after a comma:
  `- 2 × Milk (brick), whole`. Variants live in the catalogue
  (`variants` on a product), translated like names.
- Generated WhatsApp text (category headings in bold, `- 3 × Courgettes`,
  `- Bread (organic)`, `- Yogurt, 0% fat`), in a list language that can differ from the
  interface language. Copy, "Send via WhatsApp" (`wa.me` link) and the
  system share sheet on phones.
- Edit mode: add products (with optional translations), delete with undo,
  duplicate check.
- Export/import the product catalogue as JSON (replace or merge), restore
  defaults.
- Foldable categories (tap a heading; "Fold all" / "Show all"), remembered
  between visits; folded headings show how many products are ticked.
- Mobile "See your list" bar that hides while the list is on screen.
- Phone polish: press feedback on every control (with the iOS `touchstart`
  switch in main.js), hover styles only for mouse users, no long-press
  callouts on controls, the keyboard resizes the layout on Android, tighter
  rows under 360 px.
- Light and dark mode.
- The **Market** look (deep green, lime, orange and raspberry on cream,
  serif logo, "stamp" category badges, green list card), chosen by the
  owner from the two pre-prod candidates. It is now plain
  `css/styles.css`; the Pop candidate was retired (SPEC.md section 15).

In pre-production: nothing. The `?theme=` mechanism and the
[preprod page](preprod/index.html) are kept for future candidates.

Not done (deliberately out of scope for version 1): offline mode,
real-time sharing between phones, user-defined categories, reordering.

## How it works (one minute tour)

- `index.html` is the only page. `js/main.js` starts the app: loads the
  translations (`i18n/*.json`), the saved state, or on first visit
  `data/products.json`, then draws the page.
- Pattern: one state object plus "state → render". User actions build a new
  state with pure functions, save it, and redraw what depends on it.
  - `js/catalogue.js`: pure catalogue logic and import validation.
  - `js/shopping-list.js`: pure ticked-items logic and list text.
  - `js/i18n.js`: language detection, string lookup, name fallback.
  - `js/state.js`: `localStorage` load/save and default catalogue fetch.
  - `js/render.js`: builds DOM (never `innerHTML`; names are user input).
  - `js/main.js`: state owner and event wiring.
- Themes: an inline script in `index.html` reads `?theme=` and adds
  `css/themes/<name>.css` on top of `css/styles.css` (only names in
  `previewThemes`, which is empty now).
- Catalogue upgrades: a catalogue saved by an older `schemaVersion` is
  upgraded once at start-up from `data/products.json`
  (`upgradeCatalogue` in catalogue.js): existing default products get
  their variants and new default products (Skyr) are added. See SPEC.md
  section 7.2.

## Working on it

```sh
python3 -m http.server 8000   # then open http://localhost:8000
npm test                      # 22 unit tests, Node built-in runner, no install
```

The app must be served over HTTP (it uses `fetch`); opening `index.html`
from disk does not work. All paths must stay relative because Pages serves
the site under `/llistacompra/`.

How it was checked: the unit tests, plus manual runs in Chrome of ticking,
quantities, comments, list language, add/delete/undo, duplicate check and
import (bad file and merge), in production look and both themes. The
Market promotion and variants were checked in headless Chromium at 320,
375 and 1280 px, light and dark, including the upgrade of a version 1
saved catalogue. **Not yet
tried on a real phone**, so the WhatsApp button, Copy and Share on iOS and
Android still need a check.

## Decisions worth knowing

- **No framework, no build step.** The app is small; plain ES modules keep
  it easy to host and change. `package.json` only exists for `npm test`.
- **The saved catalogue wins over the default file.** Editing
  `data/products.json` only affects first-time users and "Restore
  defaults"; existing users keep their own list.
- **Product size/format lives in the name** ("Milk (brick)", "Coconut milk
  (200 ml)"), so the quantity always means "how many of these". Coconut
  milk is confirmed as 200 ml.
- **Kind lives in a variant, not in the name**: one "Yogurt" product with
  natural / 0% fat / Greek / flavoured instead of several yogurt products.
  Only products where the kind matters get variants, so most rows stay one
  line high. Variant names are stored as they read mid-line ("whole") and
  shown with a capital in the picker. Users cannot add variants yet.
- **Saved catalogues are upgraded once per format change** (version 1 →
  2) instead of asking users to "Restore defaults", so the owner's own
  saved list gets Skyr and the variants without losing their changes.
- **Quantity 1 is not written** in the list text; comments go in brackets
  and are not translated.
- **Comment field closes only on Enter, not on blur**: closing on blur would
  move rows under the user's finger while they tap another product.
- **System fonts only**, also in the themes: no external downloads, better
  privacy. If a theme is chosen, self-hosted web fonts (e.g. a rounded
  grotesk for Pop, a soft serif for Market) would get closer to the
  reference boards.
- **Repository is public** because GitHub Pages needs that on a free plan.

## Open questions for the owner

None right now. Settled on 2026-12-06: Market is the production theme;
"Yogur de los dos" means plain yogurt, with Skyr as a separate product and
kinds picked as variants; coconut milk is 200 ml.

Possible follow-ups: let users add or edit variants in edit mode; decide
whether more products need variants (eggs by size, pasta by shape...).

## Known small issues

- "1 products imported": the import message does not handle the singular.
- The Catalan and Spanish interface text (and the variant names) has not
  been reviewed by a native speaker.
- On some phones the Market header "stamps" stick out past the right edge
  by design; `overflow-x: clip` on `body` hides them. Worth a look on a
  real iPhone.

## Plans in progress

- **Alpha with accounts**: built in PR #3 (branch
  `claude/project-thread-w47xl3`, which also holds the plan from PR #2 and,
  since 2026-12-07, the variant picker change from PR #4). Not live yet. A
  Cloudflare Worker + MongoDB Atlas backend in `server/`, personal access
  links (no passwords), one shared product catalogue with household
  checklists, suggested products reviewed on `admin.html`, shared lists
  with initials. Try it locally with `cd server && npm run dev:local`.
  Plan and differences: [docs/ALPHA_BACKEND_PLAN.md](docs/ALPHA_BACKEND_PLAN.md)
  (section 12); behaviour: SPEC.md section 16; setup:
  [server/README.md](server/README.md). GitHub Pages is unchanged: the app
  skips the API on `*.github.io`.

  Progress towards going live (steps of server/README.md):

  | Step | State |
  |---|---|
  | 1. Atlas cluster, user, network access, connection string | Done (2026-12-07; the owner's existing `Cluster0`) |
  | 4a. `npm run setup-indexes` (creates the `llistacompra` database) | Done (2026-12-07) |
  | 4b. `npm run seed` (products, categories, tags) | Not confirmed; safe to run again |
  | 2. Cloudflare account and `workers.dev` subdomain | Done (2026-12-07): subdomain `jespasareig.workers.dev`, so the alpha will be at `https://llistacompra-alpha.jespasareig.workers.dev` (worker name from `server/wrangler.jsonc`). No app created in the dashboard: `npm run deploy` creates the Worker |
  | 3. `wrangler login`, `wrangler secret put MONGODB_URI`, `npm run deploy` | To do |
  | 4c. `npm run create-admin -- "Josep"` (needs `ALPHA_URL` from the deploy) | To do |
  | Review and merge PRs #2, #4 and #3 | To do. Merging #3 alone covers #2 and #4; merging to `main` is safe because Pages ignores the alpha |

- **Voice, stage 2 of the post-alpha plan** (started 2026-12-08, owner's
  decision). The plan is `docs/NEXT_STAGES_PLAN.md`, section 3 (in PR #5,
  not merged yet). **This step stops at, and includes, the confirmation
  sheet**: the app listens, transcribes, matches what was said against
  the household's checklist and then the central catalogue, and shows a
  summary of the suggested changes for the person to confirm. It does
  **not** apply the changes and does **not** create products yet; those
  are the next step. Transcription: Workers AI Whisper. Interpretation:
  Claude through the Claude API (needs an Anthropic Console account and
  an `ANTHROPIC_API_KEY` Worker secret; a Claude.ai subscription does not
  include API credits).

  Built on branch `claude/project-thread-x7kyg4` (2026-12-08): microphone
  button and "Say or type what to change" dialog, `POST voice/interpret`,
  the checking code (`js/voice.js`) and the sheet with a disabled
  "Apply". Behaviour: SPEC.md section 17; setup: server/README.md step 6.
  Choices made for the plan's open questions (the owner can change them):
  - **Agents**: the plan's recommended split. Speech to text is Whisper
    (not an LLM), then one Claude call matches against the checklist and
    the catalogue. The drafting call for missing products is not needed
    until products are created.
  - **Model**: Claude Opus 5.5 at low effort (`VOICE_MODEL` in
    `wrangler.jsonc`), with Anthropic's refusal fallback. Haiku 5.5 is
    about 40 times cheaper; compare them with the phrase test before
    switching.
  - **Who gets it**: per-account switch on the admin page, off by
    default; the admin always has it. 30 requests per person per day.
  - **No new dependency**: Claude is called with `fetch`, not
    `@anthropic-ai/sdk`, because AGENTS.md needs the owner's approval
    for a dependency. Moving to the SDK only touches `callClaude` in
    `server/src/voice/claude.js`.

  Not tried yet against the real Whisper and Claude (no key in the
  sandbox): recordings in WebM and MP4, Catalan accuracy, and timing are
  the first things to check after deploying with the key. Not built from
  the plan's stage 2 yet: applying (`voice/apply`), creating products
  (Claude drafting call), the 60-phrase test file and `eval:voice`, and
  `voiceLogs`.
