# AGENTS.md

Rules for coding agents working on llistacompra. Read
[HANDOVER.md](HANDOVER.md) for the current state and [SPEC.md](SPEC.md) for
the expected behaviour.

## Terminology

Use these words, in code, docs and interface text, so people and agents
mean the same thing.

| Term | Means |
|---|---|
| Catalogue | The one central set of all products and categories, shared by everyone: names in every language, variants and tags are kept here once, and reviewed by the admin |
| Checklist | The products a household sees and can tick: its subset of the catalogue. The alpha plan called it the "default list"; avoid that name |
| Current list | What is ticked now (quantity, variant, comment): the list sent on WhatsApp. One per household, shared by its members |
| Variant | The kind of a product (milk → whole, semi-skimmed), picked under "More options"; "Any type" means none. Several can be on the current list, each a line of its own |
| Line | One entry of a list: a product with its kind, comment and quantity. A product can have several lines when the kind or the comment differs |
| Household | One or more linked accounts sharing a checklist and a current list |
| Personal link | The `#key=` link that logs a person in; there are no passwords |
| Suggested product | A product a household created; only that household sees it until the admin makes it public or merges it |
| Static pre-alpha deployment | The app on GitHub Pages: no server and no accounts; everything stays in the browser |
| Alpha | The app with accounts, served by the Cloudflare Worker with the database behind it |
| Pre-deployment | A second copy of the alpha (its own Worker, address and database) where a branch is tried before it is merged; deployed by hand from the Alpha workflow. Not "staging" |
| Version tag | The small label at the top right: stage, calendar version (commit date) and short commit, e.g. "Alpha · v2026.12.12 · 39e7746" |
| Guest mode | Using the alpha without an account. Not allowed at the moment: the alpha needs a personal link |
| Guest account | A real alpha account the admin creates in one click, named `guest1`, `guest2`…; the person types their own name on first open. Not guest mode |
| Invite link | The `#invite=` link a guest account sends to one person: opening it creates a new guest account in the same household. A sharing link (`#link=`) instead moves an existing account into a household |
| Saved list | A named set of items, such as "Weekly basics", loaded into the current list in one tap |
| Proposal | A change to the catalogue that a catalogue agent (Claude) suggests, such as publishing a suggested product, merging duplicates or fixing a name; nothing changes until the admin approves it |
| List code | A short text such as `lc:AQAOAQEABQ…` that carries a whole list, to share or keep; like a card game's deck code |

## Project shape

- Static site on GitHub Pages: plain HTML, CSS and JavaScript ES modules.
  **No framework, no bundler, no runtime dependencies.** Do not add any
  without asking the owner.
- The alpha backend lives in `server/` (Cloudflare Worker + MongoDB
  Atlas). Its only dependencies, approved by the owner, are `mongodb` and
  `wrangler`, in `server/package.json`. The app itself stays
  dependency-free, and must keep working on GitHub Pages without the API.
- Pushing to `main` deploys to production. Do not push unless asked.
- Keep every path relative (`data/products.json`, not `/data/...`): the
  site is served under `/llistacompra/`.
- No external requests at runtime (no CDNs, web fonts, analytics).

## Commands

```sh
npm test                      # app + server tests (Node built-in runner)
python3 -m http.server 8000   # serve locally; open http://localhost:8000
cd server && npm run dev:local  # alpha with accounts, in-memory database
cd server && npm run voice-check  # phrases to the real Claude (needs a key)
```

Run `npm test` before every commit. For UI changes, also check the page in
a browser at phone width (about 375 px) and desktop width, in light and dark
mode. For changes to voice (js/voice.js, server/src/voice/), also run
`voice-check` on the branch from the Alpha workflow (about $0.15).

## Code rules

- Logic goes in **pure functions** that return new values and never mutate
  their inputs (`js/catalogue.js`, `js/shopping-list.js`, `js/i18n.js`).
  DOM code stays in `js/render.js`; state and events in `js/main.js`.
- Build DOM with `createElement` and `textContent`. **Never use
  `innerHTML`** with data: product names and comments are user input.
- Document every module and function with JSDoc, including types
  (`@param`, `@returns`, `@typedef` for structured data).
- Split files into sections with a header comment that is exactly 79
  characters wide: `// Name ` then dashes to column 79 (CSS:
  `/* Name ` ... ` */`).
- Prefer readable code over clever code; early returns over nesting; add a
  short comment explaining **why** for any non-obvious choice.
- Keep diffs small and reviewable. Propose large refactors before doing
  them.

## Text and translations

- Every interface string lives in `i18n/en.json`, `i18n/ca.json` and
  `i18n/es.json` with the **same keys** (a test checks this). Add new keys
  to all three.
- English is the default language. Catalan and Spanish should sound
  natural, not literal.

## Data

- `data/products.json` follows the catalogue format in SPEC.md section 7.1
  (`app`, `schemaVersion`, `categories`, `products`). Each product needs a
  unique `id`, an existing `categoryId` and names in `en`, `ca` and `es`.
- If the format changes, bump `schemaVersion` and keep old files
  importable.

## Themes

- Pre-prod themes are CSS-only files in `css/themes/`, enabled by
  `?theme=<name>` and listed in `previewThemes` in `index.html`. See
  SPEC.md section 15. Do not change HTML or JS for a theme.

## Docs

- When behaviour changes, update SPEC.md in the same commit, and
  HANDOVER.md when the project state or open questions change.
