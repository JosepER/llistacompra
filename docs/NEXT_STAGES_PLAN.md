# Plan: after the alpha (remote accounts, voice, lists, list codes, logging)

Status: draft for the owner, 2026-12-08 (stages 4 to 6 added the same
day). Nothing here is built. Three open questions are in section 9;
everything else is a recommendation that can be changed.

This plan builds on the alpha described in
[ALPHA_BACKEND_PLAN.md](ALPHA_BACKEND_PLAN.md) (Cloudflare Worker +
MongoDB Atlas, personal links, one shared product catalogue, household
checklists, suggested products reviewed by the admin). It covers six
stages:

1. **Run the alpha without a laptop**: create accounts and look after the
   alpha from a phone (section 2).
2. **Voice**: say "two milks, the whole one, and take the bread off" and the
   list changes, creating suggested products when something is missing
   (section 3).
3. **Saved lists**: keep lists such as "Weekly basics" and load them into
   the current list in one tap (section 4).
4. **One list for the household**: one person starts the list, the other
   finishes it and sends it on WhatsApp (section 5).
5. **List codes**: a whole list in one short piece of text, like a card
   game's deck code, to share a list with anyone or keep it anywhere; every
   saved list has one (section 6).
6. **Logging**: errors, an activity log of account and catalogue
   actions, and voice requests with their cost, readable on the admin
   page from a phone (section 7).

Recommended order: **1 first**, then **2 (voice) in parallel with 3, 4
and 5**. Stage 1 is small and unblocks the owner. Voice is the largest
stage and the only one with running costs; the list stages are small,
need no new service, and touch different files, so they can be built
alongside it. Among them, 4 comes first (it is mostly there already),
then 3 and 5 together: they share the "add to my list / replace my list"
step, and a saved list's "Copy code" is a list code. Logging (6a and 6b)
is best done early, before more people join; its voice part comes with
voice.

## 1. Terminology

The words used here (checklist, current list, saved list, list code…)
are defined once, in the Terminology section of
[AGENTS.md](../AGENTS.md#terminology), which CLAUDE.md includes, so every
session reads them. "Saved list" is a new name on purpose: the alpha plan
used "default list" for the checklist, and mixing the two would confuse
both people and code.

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

Pushing to `main` already publishes the static pre-alpha deployment on
GitHub Pages; with this workflow it also publishes the alpha. That matches
how the project works today ("pushing to main deploys").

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

**The central catalogue comes first.** The shared product catalogue is
permanent, not only an alpha arrangement: translations, variants and tags
are done once there, for everyone. Voice works in this order:

1. **The household's checklist**: most things said are already there.
2. **The central catalogue**: public products the household has not
   picked yet are found and added; nothing is translated or described
   again.
3. **Only if neither has it**: a temporary **suggested product** for that
   household, with names in three languages, a category, and variants and
   tags drafted by Claude (call 3 below), so it works straight away.
4. **Central review**: the admin checks the suggested product, fixes
   names, variants and tags, and makes it public or merges it into an
   existing one. From then on every household finds it in step 2, so
   the drafting is never repeated for the same product.

So the drafting step is a stopgap for one household until review, not a
second catalogue, and the catalogue gets better as people use voice.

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
2a (section 3.7) and decided by the owner (question 9.2).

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

### 3.5 How many agents? (recommendation; the owner decides, question 9.1)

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
  for Opus 5.5 and Haiku 5.5 to answer question 9.2 with numbers.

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
  (`features.voice`), off by default (question 9.3).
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
| `GET admin/logs/voice` | | Last 14 days of requests (admin only; section 7) |

### 3.10 Dependencies and setup

- `@anthropic-ai/sdk` in `server/package.json` (runtime). AGENTS.md needs
  the owner's approval for a new dependency (question 9.2). The web app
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
    **Update from current list**, **Share** / **Copy code** (stage 5),
    **Delete** (with undo);
  - **New from code**: paste a list code (stage 5) to make a saved list.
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

### 4.2 In the static pre-alpha deployment too

Saved lists do not need accounts, so the GitHub Pages app gets them as
well, stored in `localStorage` (`llistacompra.savedLists`). The logic is
pure functions in `js/shopping-list.js`:

- `saveList(savedLists, name, ticked, now)` → new saved lists;
- `loadSavedList(ticked, saved, mode)` → `{ ticked, added, skipped }`;
- `renameSavedList`, `removeSavedList`, `updateSavedListItems`.

The Worker imports the same functions. Exported data (`GET me/export` and
the export of the static deployment) includes saved lists; importing an old file without them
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
| 3a | Pure functions and tests; the static deployment in `localStorage`; the sheet in the app; i18n keys in three languages | On GitHub Pages, "Save current list as…", then empty the list, then "Add to my list" brings it back |
| 3b | `savedLists` collection, routes, account mode, linking/leaving/merging rules, export | Two linked phones see the same saved lists; loading on one shows on the other within 30 seconds |

About two to three days in total.

## 5. Stage 4: one list for the household

The goal: Anna starts the list at home and ticks some products; Marc, on
his phone, sees them, adds what is missing and sends the list on
WhatsApp. The list stays until someone starts a new one, whatever phone,
browser or day it is.

### 5.1 What the alpha already does

Most of this is built (alpha plan, sections 4.5, 4.6 and 7.4; SPEC.md
section 16), but not live yet: it starts working once the alpha is
deployed (stage 1).

| Need | In the alpha |
|---|---|
| The list survives closing the app, other devices, other days | Yes: one `current` list per household in MongoDB; each device also keeps a copy in `localStorage` |
| Both partners see and change the same list | Yes: linked accounts share one household, so one checklist and one current list |
| Changes made at the same time do not overwrite each other | Yes: each product is written on its own (`items.<productId>`), and the newer change wins per product |
| Ticking with no signal in the shop | Yes: changes are queued on the device and sent when the connection comes back |
| Seeing who ticked what | Yes: the initial of the person next to each item |
| Clearing the list does not lose a tick made at the same moment | Yes: changes made before the clear and sent later are ignored; later ones are kept |
| Anyone can send it | Yes: the WhatsApp text is built on each phone from the shared list |

### 5.2 Gaps this stage closes

1. **Faster updates.** Today the app asks for changes every 30 seconds
   while it is open, and at once when it comes back to the screen. Change
   it to **every 10 seconds** while the app is visible (still `304 Not
   Modified` when nothing changed, so it costs almost nothing: two people
   with the app open for an hour make about 720 requests, against
   100,000 free a day). Live push (WebSockets through a Durable Object)
   is not worth it at this size; the polling code can be swapped later
   without changing the list format.
2. **"Sent" state.** When someone taps Send via WhatsApp, Copy or Share,
   the app calls `POST list/sent`. The list document gets `lastSent: {
   at, by, itemCount, version }`. Every member then sees a line above the
   list: "Sent by Marc at 18:05". If items change after that, it reads
   "Sent by Marc at 18:05 · 2 changes since", so nobody wonders whether
   the WhatsApp message is up to date. Sending does **not** clear the
   list: the person in the shop may still need it.
3. **Start a new list.** The existing "Clear" button keeps working (with
   undo). After a send, the sent line offers **Start a new list**, which
   clears it for everyone; the other phones show "Marc started a new list"
   once, so a tick does not vanish without a reason.
4. **Last sent lists.** Each send also keeps a copy in `lists` with `kind:
   "sent"` (the alpha plan already reserved this): items plus product
   names copied in at send time, so it still reads right if a product is
   renamed or merged. The last 10 per household are kept. The Saved lists
   sheet (stage 3) shows them under "Recently sent", with **Add to my
   list** and **Save as…**, which is the easy way to build "Weekly basics"
   from a real week.
5. **The static pre-alpha deployment** (GitHub Pages) cannot share a
   list between phones: there is no server. The list still survives on that device
   (`localStorage`, as today). To hand it to someone else, use a list
   code (stage 5).

### 5.3 API changes

| Method and path | Body | Does |
|---|---|---|
| `POST list/sent` | `{ version, text? }` | Records who sent which version, and saves a "sent" copy (the text is not stored; the items are) |
| `GET list` | | Also returns `lastSent` and `changesSinceSent` |
| `GET lists/sent` | | The last 10 sent lists of the household |

### 5.4 Phases

| Phase | Delivers | Done when |
|---|---|---|
| 4a | 10-second refresh, `POST list/sent`, the sent line, "Start a new list", tests | Anna ticks 3 products, Marc sees them within 10 seconds, adds one and sends; Anna's phone shows "Sent by Marc" |
| 4b | "Sent" copies, `GET lists/sent`, "Recently sent" in the Saved lists sheet | Last week's sent list can be added to this week's list in one tap |

About a day and a half in total. 4b needs the Saved lists sheet (stage 3a).

## 6. Stage 5: list codes (share and keep lists as text)

The goal: a whole list fits in one short piece of text, a **list code**,
like the deck codes of card games such as Hearthstone. The same code:

- **shares** a list with anyone, in another household or with no account
  (a friend, a parent, someone on the static pre-alpha deployment);
- **keeps** a list outside the app: in a note, a WhatsApp chat with
  yourself, a fridge magnet;
- **is** the "Copy code" / "New from code" of every saved list (stage 3),
  so saving and sharing are one feature, not two.

Example: 14 products, two of them with a kind and one with a comment, make
a 79-character code (measured with a sketch of the format below):

```
lc:AQAOAQEABQIBBwEACQMADAECDgEADwIAEgEAFQEAFgYAGQEAHAEAHwIAIQEAAQQJZGUgcGFnw6hz
```

### 6.1 What the person sees

- On each saved list and on the current list: **Share**. It shares (or
  copies, on a computer) a message that people can read and the app can
  import, in the list language, as deck codes do:

  ```
  ### Weekly basics
  # 2 × Milk (brick), whole
  # Bread (de pagès)
  # 6 × Eggs
  # …
  lc:AQAOAQEABQIBBwEACQMADAECDgEADwIAEgEAFQEAFgYAGQEAHAEAHwIAIQEAAQQJZGUgcGFnw6hz
  #
  # Paste this message in llistacompra → Import a list
  # https://joseper.github.io/llistacompra/#lc=AQAOAQEABQ…
  ```

  The lines with `#` are only for people; the app reads the `lc:` line
  and takes the name from the `###` line.
- **Import a list** (menu, and "New from code" in the Saved lists sheet):
  paste the whole message, the link or just the code. The app finds the
  code anywhere in the pasted text. Opening the link does the same.
- Then a sheet: "Weekly basics: 14 products", the items, and **Add to my
  list**, **Replace my list** (asks first) or **Save as a saved list**.
  Nothing changes until one is tapped.
- If WhatsApp opens the link in its own browser (where the person's list
  does not live), the sheet says: "Copy this message and paste it in the
  app."
- Works in the static pre-alpha deployment and the alpha, both ways.

### 6.2 Why it can be short: product codes

Deck codes are short because every card has a fixed number. The catalogue
gets the same thing:

- Every **public product** gets a `code`: a whole number that never
  changes and is never reused (carrots 1, …). Each **category** gets one
  too, and each **variant** a small number unique within its product
  (whole milk 1, semi-skimmed 2…).
- `data/products.json` gets these codes: `schemaVersion` 3, and files of
  versions 1 and 2 stay importable (codes are optional when importing).
  `validateCatalogue` checks that codes are unique whole numbers.
- In the alpha, the admin's "make public" gives the next free code. A
  merged product keeps its code, pointing at the product it was merged
  into, so old codes still work.
- Suggested products and products added on the static deployment have **no code**: they
  travel by name (6.3).

### 6.3 Format (version 1)

The code is `lc:` followed by base64url (letters, digits, `-`, `_`; safe
in links and chats) of a few bytes. Numbers are written as varints (1 byte
up to 127, 2 bytes up to 16,383), as in deck codes.

| Part | Contents |
|---|---|
| Header | Format version (1), flags (bit 0: the rest is compressed) |
| Coded items | How many; then for each: product code, quantity (1–99), variant code (0 = any type) |
| Named items | How many; then for each: category code, quantity, name (UTF-8, with its length) in the list language |
| Comments | How many; then for each: item number, comment (UTF-8, with its length) |

- **Ids or names**: a product that is in the default file
  (`data/products.json`, which every copy of the app has) travels by code
  only. Every other product travels by name and category: suggested
  products, products added on the static deployment, and public products
  added after the default file, which the static deployment would not
  know.
- **Kinds**: by variant code; a kind the receiver's product does not have
  becomes a comment.
- **Long lists**: when names and comments make it long, the body is
  compressed with the browser's `CompressionStream` (`deflate-raw`) and
  flag bit 0 is set. No library.
- **Versions**: the first byte is the version. A new format gets version
  2, and the app keeps reading version 1 forever. A code from a newer
  version says "This list was made with a newer version of the app".
- **Name**: not inside the code (it is the `###` line), so the code stays
  short and the same list can be renamed freely.
- **Limits**: at most 99 items; names and comments cut to the app's
  limits; anything malformed gives "This code is damaged", never a half
  import. Names are shown with `textContent`.

### 6.4 Importing

Pure functions in a new `js/list-code.js` (`encodeListCode`,
`decodeListCode`, `findListCode(text)`, `planImport(decoded, catalogue,
ticked)`), used by the app, the Worker and the tests:

- Coded products the receiver has: ticked (and added to the household's
  checklist if missing). A default product deleted on the static deployment is taken
  back from `data/products.json`.
- Named products: matched by name in any language (the same
  accent-insensitive match the app uses today); otherwise added as a new
  product (static deployment) or a suggested product through the existing `POST
  products` (alpha). The sheet marks them "new to your list".
- "Add to my list" uses the same rule as loading a saved list: items
  already ticked keep their values. In the alpha the changes go through
  the normal sync queue, so the rest of the household sees them.

### 6.5 Saved lists and codes

Saved lists (stage 3) stay stored as items, not as codes, because their
items must follow the catalogue (a renamed or merged product, a product
that left the checklist). The code is made from them whenever it is asked
for, and a pasted code becomes a new saved list. For the person, every
saved list "has" a code and a code "is" a list; how it is stored does not
show.

A code made on one day keeps working: product, category and variant
codes never change meaning.

### 6.6 Alternative considered: a short code on the server

The alpha could store the list and hand out a tiny code ("K7M-2QX", valid
7 days). Even shorter, but it only works with the alpha, sends the list
to the server, expires, and needs a new collection and clean-up. List
codes work everywhere, last forever and need no server.

### 6.7 Phases

| Phase | Delivers | Done when |
|---|---|---|
| 5a | Product, category and variant codes in `data/products.json` (schema 3), validation, `js/list-code.js` with tests (round trips, old versions, damaged codes, names, comments) | `npm test` decodes a code made from every default product back to the same list |
| 5b | Share and Import a list in the app, the readable message, the `#lc=` link, "New from code" and "Copy code" in the Saved lists sheet, i18n keys | A list shared from the static deployment on one phone is imported on another with one paste, including a product the second phone did not have |
| 5c | The alpha: codes in MongoDB (seed and "make public"), suggested products for named items, sync of imported ticks | A code from the static deployment imported into an alpha household shows on both partners' phones |

About three days in total. SPEC.md gets the code format in its data
section, next to the catalogue file format.

## 7. Stage 6: logging

The goal: when something goes wrong, or costs money, the owner can see
what happened and why, **from a phone**, without reading code. Four kinds
of records, each kept only as long as it is useful.

### 7.1 What is recorded

| Log | What | Where | Kept |
|---|---|---|---|
| **Request log** | One line per API request: time, route, status, duration, a short user id, error code | Cloudflare Workers Logs (already on: `observability` in `wrangler.jsonc`) | 7 days (Cloudflare's free plan) |
| **Error log** | Server errors (5xx, exceptions) and errors the app reports from phones (message, where, app version, browser) | MongoDB `errorLog` | 30 days |
| **Activity log** (audit) | Who did what to accounts and the catalogue: account created, deleted, new link, recovery code used or failed, household joined or left, product suggested, published, edited or merged, tags added, catalogue imported | MongoDB `auditLog` | 1 year |
| **Agent log** | Each voice request: transcript, the proposal, which lines the person kept, models, tokens (input, cached, output), estimated cost, time per step, refusals | MongoDB `voiceLogs` (section 3.8) | 14 days; daily totals kept |

Not logged: ticks and unticks one by one (the current list already keeps
who changed each item and when), list contents, and anything secret.

### 7.2 Rules for every log line

- **Never** personal keys, session tokens, link codes, the recovery code,
  the Anthropic key or cookies. A test sends a request with a key and
  checks that no log line contains it.
- People appear as a short id (first 8 characters of the user id); the
  admin page shows the name next to it. When an account is deleted, its
  activity entries keep the action but the name becomes "deleted
  account".
- Lines are JSON (`{ "level", "event", "route", "status", "ms", "user",
  "error" }`), so Cloudflare's log view can filter them.
- One small module, `server/src/log.js`, writes all of them, so the rules
  live in one place; route handlers call `log.audit(ctx, "product.publish",
  { productId })` and never build log lines themselves.
- Writing a log entry never makes a request fail: if MongoDB refuses it,
  the line still goes to Workers Logs.

### 7.3 Seeing the logs from a phone

A **Logs** section on the admin page (`admin.html`), in three tabs:

- **Activity**: the activity log, newest first, filter by person or kind
  ("Catalogue", "Accounts").
- **Errors**: server and app errors grouped by message, with how many
  times and when last ("TypeError in sync.js · 12 times · last 18:05").
- **Voice**: requests with transcript, outcome (applied, cancelled,
  failed), time and cost; at the top, cost today and this month against
  the monthly limit.

A small badge on the admin link in the account card when there are new
errors since the admin last looked. Deeper digging (a single request,
timing) is in the Cloudflare dashboard → Workers → llistacompra-alpha →
Logs, which also works in a phone browser.

### 7.4 API

| Method and path | Body | Does |
|---|---|---|
| `POST logs/client-error` | `{ message, where, appVersion }` | The app reports an error it caught (logged-in users only; 10 a day per person; text cut to 500 characters) |
| `GET admin/logs/activity` | `?before=&kind=&user=` | Activity log, 50 at a time |
| `GET admin/logs/errors` | | Errors of the last 30 days, grouped |
| `GET admin/logs/voice` | `?before=` | Voice requests and cost totals (replaces `GET admin/voice-logs` of section 3.9) |

### 7.5 Size and privacy

- All four together stay in the low megabytes at alpha size (TTL indexes
  delete old entries), far below the 0.5 GB of Atlas M0.
- The privacy note on the welcome screen says what is logged and for how
  long, in three languages. Only the admin sees logs. "Export my data"
  includes the person's own activity entries.

### 7.6 Phases

| Phase | Delivers | Done when |
|---|---|---|
| 6a | `log.js`, JSON request lines, `errorLog` with server errors and `POST logs/client-error`, the no-secrets test, Errors tab | A thrown error on a phone shows on the admin page within a minute |
| 6b | `auditLog` for every action in 7.1, Activity tab | Publishing a suggested product shows "Josep published Oat milk" |
| 6c | Voice tab and cost totals (with voice phase 2d) | The month's voice cost is visible on the phone |

6a and 6b take about a day and a half and are worth doing early, before
more people join; 6c comes with voice.

## 8. Docs and rules for whoever builds this

- Each phase updates SPEC.md (behaviour) and HANDOVER.md (state) in the
  same commit, as AGENTS.md asks. This plan gets a "what was built"
  section at the end, like the alpha plan.
- New interface text goes into `i18n/en.json`, `ca.json` and `es.json`.
- The app keeps working on GitHub Pages without the API: voice and the
  household list are alpha-only; saved lists and list codes work
  locally.
- New secrets (`ADMIN_RECOVERY_CODE`, `ANTHROPIC_API_KEY`) are set with
  wrangler or the dashboard, never in `wrangler.jsonc` (the repository is
  public).

## 9. Open questions for the owner

1. **Voice agents**: go with the recommended split (speech-to-text, then
   one Claude call to match, and a second only when a product must be
   created), or your three separate agents? Section 3.5.
2. **Claude for voice**: OK to add `@anthropic-ai/sdk` to `server/` and
   open an Anthropic API account (about $5–10 a month at alpha size)? Start
   with Opus 5.5 and switch to Haiku 5.5 only if the phrase test shows it
   is as good?
3. **Who gets voice first**: only accounts you switch on (recommended), or
   everyone in the alpha?
