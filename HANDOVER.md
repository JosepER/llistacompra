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
| Default products | [data/products.json](data/products.json) (36 products, 9 categories) |

## Status

Done and live:

- Checklist grouped by category, sorted by name, accent-insensitive search.
- Quantity stepper (1–99) and an optional comment per ticked product. The
  comment field is hidden behind an "Add comment" button so ticked rows
  stay one line high.
- Generated WhatsApp text (category headings in bold, `- 3 × Courgettes`,
  `- Bread (organic)`), in a list language that can differ from the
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

In pre-production (not visible to normal users):

- Two candidate themes, **Pop** (`?theme=pop`) and **Market**
  (`?theme=market`), inspired by two brand boards the owner shared. See
  SPEC.md section 15. They change CSS only. The owner has not picked one
  yet.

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
  `css/themes/<name>.css` on top of `css/styles.css`.

## Working on it

```sh
python3 -m http.server 8000   # then open http://localhost:8000
npm test                      # 16 unit tests, Node built-in runner, no install
```

The app must be served over HTTP (it uses `fetch`); opening `index.html`
from disk does not work. All paths must stay relative because Pages serves
the site under `/llistacompra/`.

How it was checked: the unit tests, plus manual runs in Chrome of ticking,
quantities, comments, list language, add/delete/undo, duplicate check and
import (bad file and merge), in production look and both themes. **Not yet
tried on a real phone**, so the WhatsApp button, Copy and Share on iOS and
Android still need a check.

## Decisions worth knowing

- **No framework, no build step.** The app is small; plain ES modules keep
  it easy to host and change. `package.json` only exists for `npm test`.
- **The saved catalogue wins over the default file.** Editing
  `data/products.json` only affects first-time users and "Restore
  defaults"; existing users keep their own list.
- **Product size/format lives in the name** ("Milk (brick)", "Coconut milk
  (200 ml)"), so the quantity always means "how many of these".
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

1. Which theme (if any) should go to production: Pop, Market or the current
   look? How to promote one is in SPEC.md section 15.
2. "Yogur de los dos": which two yoghurts? It is one "Yoghurt" product now.
3. Coconut milk is listed as 200 ml (200 cl would be 2 litres).

## Known small issues

- "1 products imported": the import message does not handle the singular.
- The Catalan and Spanish interface text has not been reviewed by a native
  speaker.

## Plans in progress

- **Alpha with accounts**: a backend (Cloudflare Worker + MongoDB Atlas)
  with one shared product catalogue, personal access links (no passwords),
  each household's checklist as a subset of the catalogue, and linked
  accounts that share a list, for family and friends. Plan agreed with the
  owner (a few small questions left), nothing built yet:
  [docs/ALPHA_BACKEND_PLAN.md](docs/ALPHA_BACKEND_PLAN.md).
