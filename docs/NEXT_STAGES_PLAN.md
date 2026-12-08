# Plan: after the alpha (remote accounts, voice, saved lists)

Status: draft for the owner, 2026-12-08. Nothing here is built. Three open
questions are in section 6; everything else is a recommendation that can
be changed.

This plan builds on the alpha described in
[ALPHA_BACKEND_PLAN.md](ALPHA_BACKEND_PLAN.md) (Cloudflare Worker +
MongoDB Atlas, personal links, one shared product catalogue, household
checklists, suggested products reviewed by the admin). It covers three
stages:

1. **Run the alpha without a laptop**: create accounts and look after the
   alpha from a phone (section 2).
2. **Voice**: say "two milks, the whole one, and take the bread off" and the
   list changes, creating suggested products when something is missing
   (section 3).
3. **Saved lists**: keep lists such as "Weekly basics" and load them into
   the current list in one tap (section 4).

Recommended order: **1, then 3, then 2**. Stage 1 is small and unblocks
the owner. Stage 3 is small, needs no new service, and gives voice
something useful to do later ("load my weekly list"). Stage 2 is the
largest and the only one with running costs.

## 1. Words used here

| Word | Means |
|---|---|
| Checklist | The household's set of products shown in the app (the "default list" of the alpha plan: what you can tick) |
| Current list | What is ticked now: the list you send on WhatsApp |
| Saved list | **New** (stage 3): a named set of items with quantities and kinds, which can be loaded into the current list |
| Suggested product | A product a household created; only that household sees it until the admin makes it public or merges it |
| Variant | The kind of a product (milk → whole, semi-skimmed) |

"Saved list" is a new name on purpose: the alpha already uses "default
list" for the checklist, and mixing the two would confuse both people and
code.

## 2. Stage 1: run the alpha without a laptop

### 2.1 What already works from a phone

Creating **members** does not need the laptop today. Once the admin is
logged in, the admin page (`admin.html`, link at the bottom of the account
card) has **Add person**, which calls `POST admin/users` and shows the
personal link to send on WhatsApp. It also has **New link** and
**Delete** for each person.

What still needs the laptop (`server/scripts/setup-db.js` and wrangler):

| Task | Command today | How often |
|---|---|---|
| First admin account | `npm run create-admin` | Once |
| New link for the admin (lost phone) | `npm run new-admin-link` | Rarely, but urgent when needed |
| Indexes | `npm run setup-indexes` | When the plan adds an index |
| Default products | `npm run seed` | When `data/products.json` changes |
| Deploy | `npm run deploy` | Every change |

So the real gap is the **admin's own account** and **operations**. The plan
closes both.

### 2.2 Admin recovery code (no laptop, no GitHub)

A **recovery code** works like the PUK of a SIM card: a long secret that
only the owner has, kept in a password manager.

- The owner sets it once as a Worker secret, `ADMIN_RECOVERY_CODE`, from
  the Cloudflare dashboard (Workers → llistacompra-alpha → Settings →
  Variables and Secrets), which works in a phone browser, or with
  `wrangler secret put`. At least 32 random characters.
- A small page, `admin.html#recover`, asks for the code and the admin's
  name, and calls `POST auth/recover { code, displayName }`.
- The Worker compares the SHA-256 of the code with the SHA-256 of the
  secret (constant-time), then:
  - **no admin yet**: creates the admin account (replaces `create-admin`);
  - **an admin exists**: makes a new personal link (replaces
    `new-admin-link`); the old link and all its devices stop working.
- It answers with the new link only in the response; the link is never
  logged.
- Its own rate limit: 3 attempts per hour per IP (a second
  `ratelimits` entry in `wrangler.jsonc`), plus a log line on every
  attempt, so a guess at the code is both slow and visible.
- Without the secret set, the route answers 404, so the feature is off
  until the owner turns it on.

The npm scripts stay for local use and for the tests.

### 2.3 Operations from GitHub (deploy, indexes, seed)

A GitHub Actions workflow, `.github/workflows/alpha.yml`:

- **On push to `main`** when `server/`, `js/`, `css/`, `i18n/`, `data/` or
  the HTML files change: `npm test`, then `wrangler deploy`. This is the
  "deploy Action" of the alpha plan (phase 1), not built yet.
- **Run workflow** button (`workflow_dispatch`) with a choice: `deploy`,
  `setup-indexes` or `seed`. The GitHub mobile app can start it.
- Repository secrets: `CLOUDFLARE_API_TOKEN` (a token limited to "Edit
  Cloudflare Workers"), `CLOUDFLARE_ACCOUNT_ID`, `MONGODB_URI`.
- **It never runs `create-admin` or `new-admin-link`**: the repository is
  public, so workflow logs are public, and a personal link in a log would
  let anyone in. That is why recovery lives in the Worker (2.2).

Pushing to `main` already publishes the guest app on GitHub Pages; with
this workflow it also publishes the alpha. That matches how the project
works today ("pushing to main deploys").

### 2.4 Until this is built

A **GitHub Codespace** (Code → Codespaces → Create, in the browser) is a
laptop in the cloud: the npm commands of `server/README.md` run there
unchanged, with `MONGODB_URI` and `ALPHA_URL` set as Codespaces secrets.
The free monthly allowance is far more than this needs. It works from a
tablet; on a phone it is fiddly but possible.

### 2.5 Phases

| Phase | Delivers | Done when |
|---|---|---|
| 1a | `POST auth/recover`, the recover page, rate limit, tests, README section | With the secret set, the owner gets a new admin link from a phone and the old link stops working |
| 1b | `alpha.yml`: test + deploy on push, manual `deploy` / `setup-indexes` / `seed` | A merge to `main` updates the alpha without a laptop |

About a day of work in total.

## 3. Stage 2: voice

### 3.1 What the person sees

1. In the app (account mode only: it needs the backend), a **microphone
   button** next to the search box. Tap to start, tap to stop (stops by
   itself after 30 seconds).
2. "Listening…", then "Working it out…" (about 2 to 5 seconds).
3. A **confirmation sheet** lists what will change, in the interface
   language:
   - ✅ Add 2 × Milk (brick), whole
   - ➖ Remove Bread
   - ✨ New product: Oat milk (only your household sees it until it is
     reviewed)
   - ❓ "kale chips": not sure what you meant (tap to search)
   Each line can be unticked. **Apply** makes the changes; **Cancel**
   makes none.
4. The same sheet can be reached by **typing** ("Say or type what to
   change"), for when the microphone is not allowed or the shop is noisy.

Nothing changes without the confirmation tap. Voice gets words wrong, and
a wrong product on the list is worse than one extra tap.

Spoken requests it understands:

- add, with quantity, kind and comment: "dues llets semidesnatades i pa
  de pagès", "a dozen eggs, the big ones";
- remove from the current list: "treu el pa", "ya no hace falta leche";
- change quantity: "make it three yogurts";
- (after stage 3) load a saved list: "load the weekly basics".

Not in this stage: removing products from the checklist itself ("I never
buy tofu"), editing products, conversations with follow-up questions.

### 3.2 Pipeline

```mermaid
flowchart LR
  M["Phone: record audio<br/>(MediaRecorder)"] --> T
  subgraph W ["Worker: POST voice/interpret"]
    T["1. Speech to text<br/>Workers AI Whisper"] --> I["2. Interpret<br/>Claude: match against<br/>checklist + catalogue"]
    I --> D{"New products?"}
    D -- "yes" --> C["3. Draft products<br/>Claude: names in en/ca/es,<br/>category, variants, tags"]
    D -- "no" --> V
    C --> V["4. Check (code)<br/>ids exist, variants exist,<br/>quantities 1-99"]
  end
  V --> S["Phone: confirmation sheet"]
  S -- "Apply" --> A["Worker: POST voice/apply<br/>(existing list and<br/>product functions)"]
```

Steps 1 and 4 are plain code, not agents. Steps 2 and 3 are Claude calls.
Step 3 only runs when something is missing, so the usual request costs
one speech-to-text call and one Claude call. Section 3.5 explains this
split and the alternatives.

### 3.3 Speech to text

**Recommended: Cloudflare Workers AI, `@cf/openai/whisper-large-v3-turbo`.**

- Same provider and account as the Worker: one binding (`"ai": {
  "binding": "AI" }` in `wrangler.jsonc`), no new account, no new key.
- Price: about $0.0005 per audio minute, and the free daily allowance
  (10,000 "neurons") covers roughly 200 audio minutes a day
  ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)).
  A 10-second request is a rounding error.
- Whisper handles Catalan, Spanish and English. The request passes
  `language` (the person's interface language) and an `initial_prompt`
  with the names of the household's products, which helps it spell
  "skyr" or "pa de pagès" right
  ([model page](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo)).
- Audio goes to Cloudflare and is not stored by the app. The model is
  listed as zero data retention.

Alternatives:

| Option | For | Against | Verdict |
|---|---|---|---|
| Workers AI Whisper turbo | Same provider, nearly free, multilingual, vocabulary hint | Batch only (no live words while speaking); quality in Catalan to be checked in phase 2a | **Recommended** |
| Workers AI Deepgram Nova-3 | Streaming, fast | About 10× the price; Catalan support to confirm | Fallback if Whisper is too slow |
| Browser Web Speech API | Free, live text, no upload by the app | Chrome sends audio to Google; off in Firefox; behaves differently per browser ([caniuse](https://caniuse.com/speech-recognition)) | Not as the main path; could be an option later |
| Claude directly | One call | The Claude API takes text, images and documents, not audio | Not possible |

Recording: `MediaRecorder` gives WebM/Opus on Chrome and Android, MP4/AAC
on Safari and iOS. Phase 2a checks that Whisper on Workers AI accepts both
as sent; if not, the app records 16 kHz WAV itself (a few lines with the
Web Audio API, no library). Audio is capped at 30 seconds and 1 MB.

### 3.4 Claude calls

Both calls use the **Messages API** with the official SDK,
`@anthropic-ai/sdk`, which runs on Cloudflare Workers. This is a short,
fixed pipeline that the Worker controls, so it does not need an agent
framework or hosted agents.

**Model**: `claude-opus-5-5` (the current default Claude model), with
`output_config.effort: "low"`: matching words to a product list is simple
work, and low effort keeps it fast. `claude-haiku-5-5` is about 40 times
cheaper per input token; whether it is good enough is measured in phase
2a (section 3.7) and decided by the owner (question 6.2).

**Shared settings**:

- **Structured outputs** (`output_config.format` with a JSON schema), so
  the answer always parses. (The current models no longer accept forcing
  a tool call; structured outputs replace that.)
- **Refusal fallback**: `fallbacks: "default"` with the
  `server-side-fallback-2026-07-01` beta, so a rare false refusal is
  retried on another model instead of failing; the code still checks
  `stop_reason` before reading the answer.
- **Prompt caching**: the instructions and the public catalogue go first,
  with `cache_control`, and change only when the catalogue does. The
  household's checklist and the transcript go after them.
- Timeout 15 seconds, the SDK's 2 retries, `max_tokens` about 4,000.
- The key is a Worker secret, `ANTHROPIC_API_KEY`.

**Call 2, interpret.** Input: the transcript; the interface language; the
categories; the household's checklist (ids, names in three languages,
variants); the shared products the household can add (public plus its
suggested ones, in the same compact form); the current list. Output:

```json
{
  "actions": [
    { "op": "add", "productId": "milk-brick", "variantId": "whole",
      "quantity": 2, "comment": "", "heard": "dues llets senceres" },
    { "op": "remove", "productId": "bread", "heard": "treu el pa" },
    { "op": "add", "newProductKey": "n1", "quantity": 1,
      "heard": "llet de civada" }
  ],
  "newProducts": [
    { "key": "n1", "spokenName": "llet de civada", "language": "ca" }
  ],
  "unclear": [ { "heard": "kale chips", "reason": "not sure" } ]
}
```

`op` is `add`, `remove`, `set` (change quantity, kind or comment) or
`loadSavedList` (after stage 3). Rules in the instructions: prefer a
product already in the checklist; then a shared product; only then a new
product. A kind that the product has as a variant goes in `variantId`;
a kind it does not have goes in `comment` (households cannot add
variants to shared products; see 3.6). When unsure, use `unclear`
rather than guess.

**Call 3, draft products** (only when `newProducts` is not empty). Input:
the spoken names, the categories, the tag vocabulary, and two or three
existing products as examples of style. Output, per product: `name` in
`en`, `ca` and `es`, written like the catalogue ("Oat milk", size in the
name only when it matters); `categoryId`; `variants` only if the kind
clearly matters for that product (the owner's rule: most products have
none); `tags` from the existing vocabulary only (e.g. `organic`,
`vegan`). It also re-checks the catalogue it is given for a product with
the same meaning ("civada" vs "Oat milk") and, if it finds one, returns
its id instead.

### 3.5 How many agents? (recommendation; the owner decides, question 6.1)

The owner suggested three agents: one transcribes, one checks what exists,
one creates what is missing (with kinds and translations). That split is
sound. The plan keeps the same three jobs but makes only the last two
Claude calls, and runs the third only when needed.

| Option | For | Against |
|---|---|---|
| **A. Three agents** (transcribe, match, create), each its own LLM step | Clear jobs; each prompt small and testable on its own | The transcriber does not need an LLM (speech-to-text is a model of its own); always three steps means more waiting and cost; the matcher's knowledge ("it is not in the catalogue, but the closest is…") must be passed on in writing |
| **B. One Claude call** for match and create | Fastest, cheapest, simplest | One large prompt doing two jobs; the drafting rules (translations, variants, tags) are paid on every request; harder to test creation on its own |
| **C. Recommended: speech-to-text, then interpret, then draft only when needed** | The usual request is one Claude call; creation keeps its own prompt and tests; each step can use a different model later (e.g. a cheaper model to interpret) | Two prompts to maintain; a request with a new product waits for one more call (about a second or two) |

All three options keep the important parts the same: speech-to-text is a
service, not an LLM; plain code checks every id before anything is
shown; the person confirms; and the existing API functions do the
writing, so voice cannot do anything the app could not.

"Agent" here means a step with its own instructions, not an autonomous
loop: none of these steps needs to choose its own tools over several turns,
so a fixed pipeline is faster, cheaper and easier to test than an agent
loop. If voice later grows into a conversation ("what's on my list?",
"anything else?"), the interpret step can become a tool-using agent
without changing the rest.

### 3.6 Checking and applying

After the Claude calls, plain code (pure functions in a new
`js/voice.js`, shared by the Worker and tests):

- drops or downgrades anything invalid: an unknown `productId` becomes
  `unclear`; an unknown `variantId` moves into the comment; quantities
  are clamped to 1–99; comments to the app's length limit;
- validates every drafted product with `validateProduct` from
  `js/catalogue.js`;
- marks what is already true ("Milk is already on the list, 2 → 3").

`POST voice/apply` receives the lines the person kept and applies them
with the existing functions: `addToChecklist`, the list item `$set`,
`createSuggestedProduct` (with `createdBy: "voice"` and
`translatedBy: "claude"`, so the admin's review queue shows that the
translations are machine-made). It re-checks everything; it never trusts
the proposal it sent.

New kinds for shared products ("lactose-free milk" when Milk has no such
variant) go in the comment for now. A later step can add "suggested
variants" to the admin's review queue.

### 3.7 Quality check before release

A file of about 60 real phrases (`server/test/voice-cases.json`), in
Catalan, Spanish and English, mixing languages, with quantities, kinds,
removals, products that do not exist and mumbles, each with the expected
actions. The owner and family can record some of them.

- `npm test` runs the checking and applying code against these cases with
  **fake** Claude and Whisper answers: no network, no cost.
- `npm run eval:voice` (by hand, real APIs, a few cents) sends each case
  through the real pipeline and prints how many came out right. It is run
  for Opus 5.5 and Haiku 5.5 to answer question 6.2 with numbers.

Target before inviting others: at least 9 of 10 phrases right, and no
phrase that changes the list in a way the person would not expect after
looking at the confirmation sheet.

### 3.8 Limits, cost and privacy

- **Cost estimate** with Opus 5.5 ($4 per million input tokens, $20
  output): about 6,000 input tokens (most of them cached) and under 1,000
  output tokens per request, so **2 to 4 cents** per request; Whisper is
  within the free allowance. Ten people using it five times a day is
  roughly $5 to $10 a month. With Haiku 5.5 it would be well under $1.
- **Caps**: 30 voice requests per person per day (a counter on the user
  document), 30 seconds of audio, a monthly spend limit set in the
  Anthropic console, and a `VOICE_ENABLED` variable to switch it all off.
- **Who gets it**: a per-account switch on the admin page
  (`features.voice`), off by default (question 6.3).
- **Privacy**: audio goes to Cloudflare Workers AI and is not kept;
  the transcript and product names go to Anthropic's API. The app keeps
  the transcript and the proposal for 14 days (`voiceLogs`, TTL index) to
  find mistakes, visible only to the admin. The privacy note on the
  welcome screen gets one more line in each language.
- **Tests stay offline**: the Worker gets the Whisper and Claude clients
  through the request context, like the database, so tests pass fakes.

### 3.9 New API routes

| Method and path | Body | Does |
|---|---|---|
| `POST voice/interpret` | audio (`multipart/form-data`, field `audio`) or `{ text }` | Transcribes if needed, interprets, drafts, checks; returns `{ transcript, proposal }`. Changes nothing |
| `POST voice/apply` | `{ actions, newProducts }` (the lines kept) | Applies them; returns the new list version |
| `GET admin/voice-logs` | | Last 14 days of requests (admin only) |

### 3.10 Dependencies and setup

- `@anthropic-ai/sdk` in `server/package.json` (runtime). AGENTS.md needs
  the owner's approval for a new dependency (question 6.2). The web app
  stays dependency-free.
- An Anthropic API account (Claude Console) with a spend limit, and
  `wrangler secret put ANTHROPIC_API_KEY` (or the Cloudflare dashboard).
- Workers AI: only the `ai` binding; nothing to sign up for.

### 3.11 Phases

| Phase | Delivers | Done when |
|---|---|---|
| 2a | Typed requests only: `voice/interpret { text }`, call 2, checking code, confirmation sheet, `voice/apply`, the phrase file and `eval:voice` | Typing "dues llets senceres i treu el pa" changes the list as expected after one tap; eval at 9 of 10 |
| 2b | Microphone: recording, Whisper with vocabulary hint, size and time limits | The same phrase, spoken on an iPhone and an Android phone, gives the same sheet |
| 2c | Call 3 (draft products), `createdBy: "voice"` in the review queue | Saying an unknown product creates a suggested product with three names, a category and sensible tags |
| 2d | Per-account switch, daily caps, voice logs, privacy note, README | The owner turns voice on for one other person, who uses it for a week |

Typed text first means the hard part (matching) is tested and tuned
before any audio work.

## 4. Stage 3: saved lists

### 4.1 What the person sees

- In the list card, a **Saved lists** button opens a sheet:
  - each saved list with its name and item count ("Weekly basics · 14"),
    and **Add to my list**;
  - **Save current list as…**: names the current list and keeps it;
  - per saved list: **Edit** (rename, remove items, change quantities),
    **Update from current list**, **Delete** (with undo).
- **Add to my list** adds the saved items that are not ticked yet; items
  already on the current list keep their quantity, kind and comment. A
  short message says what happened ("12 added, 2 were already on the
  list"). A second option, **Replace my list**, asks first and then
  empties the current list before adding.
- Items whose product left the checklist are added back to the checklist
  (they are the household's own choice); items whose product no longer
  exists are skipped and counted ("1 product no longer exists").
- Up to 10 saved lists per household, 99 items each. Names up to 40
  characters.

Saved lists belong to the **household**, like the checklist and the current
list: linked accounts share them.

### 4.2 Guest mode too

Saved lists do not need accounts, so the GitHub Pages app gets them as
well, stored in `localStorage` (`llistacompra.savedLists`). The logic is
pure functions in `js/shopping-list.js`:

- `saveList(savedLists, name, ticked, now)` → new saved lists;
- `loadSavedList(ticked, saved, mode)` → `{ ticked, added, skipped }`;
- `renameSavedList`, `removeSavedList`, `updateSavedListItems`.

The Worker imports the same functions. Exported data (`GET me/export` and
the guest export) includes saved lists; importing an old file without them
still works.

### 4.3 Data

New collection `savedLists`:

```json
{
  "_id": "uuid",
  "householdId": "uuid",
  "name": "Weekly basics",
  "items": {
    "milk-brick": { "quantity": 2, "variantId": "whole", "comment": "" },
    "bread": { "quantity": 1, "variantId": "", "comment": "de pagès" }
  },
  "position": 0,
  "createdBy": "uuid",
  "createdAt": "date",
  "updatedAt": "date"
}
```

Index on `{ householdId, position }`. Items use the shape of the current
list without `updatedAt` / `updatedBy`. Linking accounts moves the joining
household's saved lists into the shared household (names that clash get
" (Marc)" added); leaving copies them, as the checklist is copied today.
Merging a duplicate product (admin) also moves its saved-list items, as it
already does for the current list.

### 4.4 API

| Method and path | Body | Does |
|---|---|---|
| `GET saved-lists` | | The household's saved lists |
| `POST saved-lists` | `{ name, fromCurrent: true }` or `{ name, items }` | Creates one |
| `PATCH saved-lists/:id` | `{ name?, items?, position? }` | Renames, edits items or reorders |
| `DELETE saved-lists/:id` | | Deletes it |
| `POST saved-lists/:id/load` | `{ mode: "add" \| "replace" }` | Adds its items to the current list (one write per item, as ticking does) and returns the new list version |

### 4.5 Phases

| Phase | Delivers | Done when |
|---|---|---|
| 3a | Pure functions and tests; guest mode in `localStorage`; the sheet in the app; i18n keys in three languages | On GitHub Pages, "Save current list as…", then empty the list, then "Add to my list" brings it back |
| 3b | `savedLists` collection, routes, account mode, linking/leaving/merging rules, export | Two linked phones see the same saved lists; loading on one shows on the other within 30 seconds |

About two to three days in total.

## 5. Docs and rules for whoever builds this

- Each phase updates SPEC.md (behaviour) and HANDOVER.md (state) in the
  same commit, as AGENTS.md asks. This plan gets a "what was built"
  section at the end, like the alpha plan.
- New interface text goes into `i18n/en.json`, `ca.json` and `es.json`.
- The app keeps working on GitHub Pages without the API: voice is hidden
  there; saved lists work locally.
- New secrets (`ADMIN_RECOVERY_CODE`, `ANTHROPIC_API_KEY`) are set with
  wrangler or the dashboard, never in `wrangler.jsonc` (the repository is
  public).

## 6. Open questions for the owner

1. **Voice agents**: go with the recommended split (speech-to-text, then
   one Claude call to match, and a second only when a product must be
   created), or your three separate agents? Section 3.5.
2. **Claude for voice**: OK to add `@anthropic-ai/sdk` to `server/` and
   open an Anthropic API account (about $5–10 a month at alpha size)? Start
   with Opus 5.5 and switch to Haiku 5.5 only if the phrase test shows it
   is as good?
3. **Who gets voice first**: only accounts you switch on (recommended), or
   everyone in the alpha?
