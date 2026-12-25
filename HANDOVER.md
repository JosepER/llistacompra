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
| Architecture diagrams (Mermaid) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Default products | [data/products.json](data/products.json) (38 products, 10 categories, `schemaVersion` 2) |

## Status

Done and live:

- Checklist grouped by category, sorted by name, accent-insensitive search.
- Quantity stepper (1–99) and an optional comment per ticked product. The
  comment field is hidden behind an "Add comment" button so ticked rows
  stay one line high.
- Product variants: milk, yogurt, skyr, bread, rice, coffee, water, tofu
  and garbage bags show a "More options" button when ticked that opens a
  button per kind (e.g. milk → whole, yogurt → 0% fat). Several kinds can
  be chosen, by touch or by voice; each is a line of the list with its own
  quantity and comment, stored under `productId~variantId` (`lineKey` in
  js/shopping-list.js; older lists are moved when read). The same product
  can also repeat with another comment ("Repeat", or by voice), under
  `productId~variantId~suffix`. The kind goes in the list text after a
  comma:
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
- Only ticked products show under each category heading; tapping a
  heading opens the category (all its products) for the visit, and a
  search shows every match (owner's request, 2026-12-12). Headings show
  how many products are ticked.
- Mobile "See your list" bar that hides while the list is on screen.
- **Saved lists** (draft, 2026-12-15, SPEC.md 6.5): name the current list
  and load it later with "Add to my list" or "Replace my list". In
  `localStorage` without an account, per household on the alpha
  (`savedLists` collection, `api/v1/saved-lists`). Not yet: editing a
  saved list's items one by one, list codes (sharing a list as text).
- Phone polish: press feedback on every control (with the iOS `touchstart`
  switch in main.js), hover styles only for mouse users, no long-press
  callouts on controls, the keyboard resizes the layout on Android, tighter
  rows under 360 px.
- Light and dark mode.
- **Installable on Android and iPhone** (owner's requests, 2026-12-24,
  SPEC.md 6.6):
  `manifest.webmanifest`, `icons/`, `js/install.js` ("Install app" card)
  and `sw.js` (opens offline, network first). A new module must be added
  to `APP_FILES` in `sw.js` (a test checks it). Not tried on a real phone
  yet. A Play Store version would need a developer account and an
  Android package that wraps this same site. On iPhone the card shows the
  steps to add it by hand; voice, WhatsApp and staying logged in there
  still need a check on a real iPhone.
- The **Market** look (deep green, lime, orange and raspberry on cream,
  serif logo, "stamp" category badges, green list card), chosen by the
  owner from the two pre-prod candidates. It is now plain
  `css/styles.css`; the Pop candidate was retired (SPEC.md section 15).

In pre-production: nothing. The `?theme=` mechanism and the
[preprod page](preprod/index.html) are kept for future candidates.

Not done (deliberately out of scope for version 1): real-time sharing between phones, user-defined categories, reordering.

## How it works (one minute tour)

- `index.html` is the only page. `js/main.js` starts the app: loads the
  translations (`i18n/*.json`), the saved state, or on first visit
  `data/products.json`, then draws the page.
- Pattern: one state object plus "state → render". User actions build a new
  state with pure functions, save it, and redraw what depends on it.
  - `js/catalogue.js`: pure catalogue logic and import validation.
  - `js/shopping-list.js`: pure ticked-items logic and list text.
  - `js/saved-lists.js`: pure saved-list logic (also used by the Worker).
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

Catalogue curation agents: see section 13 of
[docs/CATALOGUE_AGENTS_PLAN.md](docs/CATALOGUE_AGENTS_PLAN.md). Otherwise none. Settled on 2026-12-06: Market is the production theme;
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

- **Garbage bags are in the shared catalogue twice**: "Bin bags" (published
  from a suggestion, no kinds) and "Garbage bags" (normal, compost). The
  owner decided not to merge them (2026-12-23); a list can repeat either
  with another kind or comment instead.
- **Voice phrases** (2026-12-23): when a voice request goes wrong, the
  person can tap "That's not what I meant"; look at admin.html → Logs →
  Voice, "Only misunderstood" (what was heard, what was suggested and what
  they meant; kept 14 days), add
  the phrase to `server/test/phrases/phrases.js` and run `voice-check`
  (Alpha workflow, about $0.15). Next: short Catalan words that Whisper
  mishears ("peres", "civada", "kiwis").

- **Logging** (owner's request, 2026-12-15; stage 6 of the post-alpha
  plan, which lives on branch `claude/project-thread-fr151h` as
  `docs/NEXT_STAGES_PLAN.md`): draft built. Request lines in Workers
  Logs, `errorLog` (server and app errors, 30 days), `auditLog` now also
  for accounts and households, `voiceLogs` (14 days) with `voiceDaily`
  totals, and a Logs section with Activity, Errors and Voice tabs on
  `admin.html` (SPEC.md section 16). New indexes need `setup-indexes`.
  Not built yet: the badge for new errors on the admin link, voice
  outcome (applied or cancelled), a monthly voice cost limit, and the
  catalogue agents' cost in the Voice tab (it stays under Proposals).

- **Catalogue curation agents** (owner's request, 2026-12-11): plan in
  [docs/CATALOGUE_AGENTS_PLAN.md](docs/CATALOGUE_AGENTS_PLAN.md), built.
  On admin.html, "Proposals from Claude": the promote agent ("Ask
  Claude") drafts suggested products (publish with names in en/ca/es,
  category, kinds, tags; merge; merge as a kind) and the review agent
  ("Review with Claude", whole catalogue or one category) proposes merges,
  fixes and things to look at. Both may suggest new categories and tags.
  Owner's decisions: both run only when the admin starts them (no
  schedule), only the admin approves, Claude Opus 5.5 (`CURATION_MODEL`).
  10 runs a day (`CURATION_MAX_RUNS_PER_DAY`), `CURATION_ENABLED` to
  switch off. Approvals and the admin's own edits and merges go to
  `auditLog` (before/after, and which proposal). New collections need
  `setup-indexes`. Not built: schedule, Undo, auto-apply.
- **TODO: find which model is good enough for the catalogue agents**
  (owner's request, 2026-12-11). Build the eval of plan section 10
  (`server/test/curation-cases.json`, `npm run eval:curation`): about 40
  suggested names in ca/es/en with expected decisions, plus a catalogue
  with planted mistakes for the review agent. Run it on Opus 5.5, Sonnet
  5.5 and Haiku 5.5 at a couple of effort levels; compare right
  decisions, wrong merges, natural Catalan and Spanish (the owner reads
  them) and cost per product. Pick the cheapest that meets the targets in
  section 10, and do the same check for voice (`VOICE_MODEL`).
- **TODO: find a sandbox to explore how good the different models are
  for the tasks at hand** (owner's request, 2026-12-15). A place to try
  the same catalogue and voice tasks on several models side by side, by
  hand, before (or alongside) the eval above.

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
  | 4b. `npm run seed` (products, categories, tags) | Not confirmed; safe to run again. Can run from GitHub: Actions → Alpha → Run workflow → `seed` |
  | 2. Cloudflare account and `workers.dev` subdomain | Done (2026-12-07): subdomain `jespasareig.workers.dev`, so the alpha will be at `https://llistacompra-alpha.jespasareig.workers.dev` (worker name from `server/wrangler.jsonc`). No app created in the dashboard: `npm run deploy` creates the Worker |
  | 3. Deploy | To do. No laptop needed once `.github/workflows/alpha.yml` is on `main`: add the repository secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `MONGODB_URI` (server/README.md, "From GitHub, without a laptop"); every push to `main` that touches the app or server then deploys |
  | 4c. `npm run create-admin -- "Josep"` (needs `ALPHA_URL` from the deploy) | To do |
  | Review and merge PRs #2, #4 and #3 | To do. Merging #3 alone covers #2 and #4; merging to `main` is safe because Pages ignores the alpha |

- **Voice, first step: speech to text only** (owner's decision,
  2026-12-10). "Choose your products" moved into the "Product list" card;
  inside it, "Use voice" records, sends the audio to Whisper on Workers AI
  (`POST voice/transcribe`) and shows the text. Nothing else happens with
  the text: no Claude, no matching, no changes. SPEC.md section 16. The
  fuller version (Claude matching against the checklist and the central
  catalogue, and a confirmation sheet) was built on 2026-12-08 and is kept
  as commit `a222a69` (PR #7's earlier history) for the next steps; it
  needs an Anthropic Console account and an `ANTHROPIC_API_KEY` secret.
  Tried by the owner on the live alpha (2026-12-10): works well, but
  Whisper is a bit lost with Catalan.
  **TODO (future stage):** improve Catalan speech to text, for example
  another speech-to-text model, or stronger language and vocabulary
  hints (`language`, `initial_prompt`).

- **Voice, second step: suggested changes** (owner's request,
  2026-12-10). After "You said: …", "Use voice" sends the text to
  `POST voice/interpret`: Claude matches it against the checklist, then
  the central catalogue, and the app lists suggested changes to the list
  (add, change, remove, new product, not sure). Nothing is applied yet.
  SPEC.md section 16. Needs the `ANTHROPIC_API_KEY` repository secret
  (server/README.md, "Claude key for voice suggestions"); the Alpha
  workflow passes it to the Worker when set. Choices the owner can change:
  Claude Opus 5.5 at low effort (`VOICE_MODEL`), available to every
  account, 30 suggestions per person per day, and Claude called with
  `fetch` rather than `@anthropic-ai/sdk` (a new dependency needs the
  owner's approval).

- **Voice, third step: applying, in the current list** (owner's request,
  2026-12-10). The current list card has its own "Use voice to add,
  change or remove items": same suggestions, plus "Apply changes", which
  ticks, changes and unticks; products not in the checklist are added to
  it first, as "Edit product list" does (shared product, or a new
  suggested one in the category Claude picks, else "Other"). "Use voice"
  in "Edit product list" still only shows suggestions. SPEC.md section 16.
  A new product's name is stored in the interface language, even if it
  was said in another one.

- **Voice first** (owner's request, 2026-12-12). That "Use voice" button
  moved from the current list card to the top of the page, as a big
  button above the search. The first tap triggers the browser's
  microphone prompt, with clear messages for a refusal, a refusal the
  browser remembers (only fixed in site settings), no microphone and a
  busy one. SPEC.md sections 6 and 16.

- **Pre-deployment and version tag** (owner's request, 2026-12-12). A
  second Worker, `llistacompra-pre-deployment`, with its own database
  (`llistacompra-pre-deployment`, same Atlas cluster, no new secrets),
  deployed by hand from any branch: Actions → Alpha → Run workflow → Where
  `pre-deployment`, What `deploy`. `copy-alpha` copies the alpha's data
  into it (without logins), so the same personal links work with the
  address changed. The alpha only takes `main`. A version tag at the top
  right shows "Alpha · v2026.12.12 · 39e7746" (red for the
  pre-deployment). server/README.md, "Pre-deployment"; SPEC.md section 16.
  **To do after merging:** run `copy-alpha`, then `deploy`, both with
  Where `pre-deployment`.

- **New products are not highlighted** (owner's request, 2026-12-25). The
  "New products to look at" message and the "New" badge in "Edit product
  list" are gone, with `GET products/new` and `POST products/new/seen`.
  People say what they need and see it ticked: categories with ticked
  products now come first in the checklist (section 6.1), and applying
  voice changes clears the search and closes open categories. Households in the database
  may still hold an unused `productsSeenAt`. SPEC.md section 16.

- **Guest accounts and invite links** (owner's request, 2026-12-15). The
  admin creates `guest1`, `guest2`… in one click; the guest types a name
  on first open and can send one invite link (`#invite=`, once, 7 days)
  that creates another guest account in the same household. New
  collections `invites` (TTL index) and `counters`: run `setup-indexes`
  before `deploy` (on the pre-deployment too). SPEC.md section 16.
