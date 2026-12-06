# Plan: backend and MCP server for llistacompra

Status: proposal, 2026-12-06. Branch `production-agent`. Nothing here is built
yet; the live app on `main` is unchanged. Start with the short
[handover](PRODUCTION_AGENT_HANDOVER.md): options, open decisions and next steps.

## 1. Goal

Today llistacompra is a static page: everything lives in one browser's
`localStorage`. This plan adds a small backend so that:

1. **Shopping lists are kept**: every list that is sent is saved, and past
   lists can be looked at, reused or used to suggest what to buy.
2. **There can be several product lists**, e.g. one per supermarket
   ("Bonpreu", "Mercadona", "Market on Saturday"), each with its own products
   and category order.
3. **Claude can use the app** through an MCP server: add items, read the
   current list, compare it with previous weeks, switch supermarket, and turn
   a spoken shopping list into ticked items.
4. **Both partners see the same data** on their phones, instead of each phone
   having its own copy.
5. **Access is password protected** for now, so only the household can read
   or change data, and nobody else can run up requests on the MCP server.

## 2. What stays the same

- The web app keeps working as it does now: static files on GitHub Pages, no
  framework, English / Catalan / Spanish, WhatsApp text.
- It keeps working **without** the backend (guest mode with `localStorage`),
  so a server outage never stops anyone from making a list.
- The pure logic modules (`js/catalogue.js`, `js/shopping-list.js`,
  `js/i18n.js`) are reused by the backend, so text formatting, name matching
  and validation behave the same everywhere.

## 3. Architecture

```mermaid
flowchart LR
  subgraph Phones and browsers
    WEB["llistacompra web app<br/>(GitHub Pages)"]
  end
  subgraph Claude
    CAI["Claude apps<br/>(web, desktop, mobile + voice)"]
    CC["Claude Code / API"]
  end
  subgraph Backend ["Backend (one Cloudflare Worker)"]
    API["REST API<br/>/api/*"]
    MCP["MCP server<br/>/mcp (Streamable HTTP)"]
    AUTH["Password login<br/>+ OAuth for MCP"]
    RL["Rate limiter"]
  end
  DB[("D1 database<br/>(SQLite)")]

  WEB -- "HTTPS, session cookie" --> API
  CAI -- "MCP over HTTPS, OAuth token" --> MCP
  CC -- "MCP over HTTPS, OAuth token" --> MCP
  API --> AUTH
  MCP --> AUTH
  API --> RL
  MCP --> RL
  API --> DB
  MCP --> DB
```

One backend serves both the web app (a small REST API) and Claude (an MCP
server). Both go through the same login and rate limiter, and the same
data-access functions, so the web app and Claude can never disagree about
what a list contains.

### 3.1 Recommended hosting: Cloudflare Workers + D1

| Option | For | Against |
|---|---|---|
| **Cloudflare Workers + D1 (recommended)** | Free tier is plenty for one household; HTTPS and a public URL out of the box; TypeScript; SQLite database (D1); built-in rate limiting; Cloudflare publishes an OAuth provider library and examples for remote MCP servers | New platform to learn; D1 is SQLite (fine at this size) |
| Supabase (Postgres + auth) + a small server for MCP | Managed Postgres and auth | Two services to run; MCP still needs its own host |
| Fly.io / Render with Node + SQLite | Plain Node, easy to reason about | A server to keep running and patched; free tiers change often |
| A VPS at home | Full control | Uptime, TLS and security are all on us |

Check the current free-tier limits before starting; they change, but a
household app uses a tiny fraction of them.

### 3.2 Why the backend must be public

Claude apps call remote MCP servers **from Anthropic's servers**, not from
the phone. So the MCP endpoint needs a public HTTPS address (for example
`https://llistacompra-api.<account>.workers.dev/mcp`); it cannot run on
`localhost` or only inside the home network. This is why the password and
rate limits in section 6 matter.

## 4. Data model

SQLite tables (D1). Ids are random strings; times are ISO 8601 UTC.

| Table | Purpose | Main columns |
|---|---|---|
| `households` | One row for now; ready for more later | `id`, `name`, `created_at` |
| `users` | People who can log in | `id`, `household_id`, `display_name`, `password_hash`, `language` |
| `catalogues` | A product list, e.g. one per supermarket | `id`, `household_id`, `name`, `store` (optional), `is_default`, `updated_at` |
| `categories` | Categories of a catalogue, in shop-aisle order | `id`, `catalogue_id`, `position`, `name_en`, `name_ca`, `name_es` |
| `products` | Products of a catalogue | `id`, `catalogue_id`, `category_id`, `name_en`, `name_ca`, `name_es`, `created_in`, `archived` |
| `shopping_lists` | One list per shop trip | `id`, `household_id`, `catalogue_id`, `status` (`draft` → `sent` → `done`), `created_at`, `sent_at`, `done_at`, `note` |
| `list_items` | Lines of a list | `id`, `list_id`, `product_id` (null for one-off items), `free_text`, `quantity`, `comment`, `bought` (for ticking off in the shop), `position` |
| `sessions` | Web app logins | `id`, `user_id`, `expires_at` |
| `oauth_*` | Tokens issued to Claude (managed by the OAuth library) | — |
| `audit_log` | Who changed what (web or MCP) | `id`, `user_id`, `source` (`web` / `mcp`), `action`, `at` |

Notes:

- **Exactly one `draft` list per household** is "the current list". Sending
  it on WhatsApp (or Claude calling `finish_list`) marks it `sent`, and a
  new draft starts. Ticking items off in the shop marks them `bought`; when
  everything is bought, or after a few days, the list becomes `done`.
- `list_items.product_id` keeps a link to the product for statistics
  ("we buy carrots every week"), while one-off items ("candles for the
  cake") use `free_text` and never pollute the catalogue.
- The current JSON export/import format (`schemaVersion: 1`) stays as the
  way to move a catalogue in and out; it maps directly onto `catalogues`,
  `categories` and `products`.

## 5. MCP server

### 5.1 Transport and SDK

- Remote MCP server over **Streamable HTTP** at `/mcp`, written in
  TypeScript with the official MCP TypeScript SDK (on Cloudflare, through
  their MCP helpers).
- Auth with **OAuth** (section 6.2), because Claude apps' custom connectors
  authenticate with OAuth (or not at all); they do not take a fixed API key.

### 5.2 Tools

Tool names are verbs; every tool returns short, structured results that
Claude can turn into a sentence. Names in inputs are matched the same way
the web app's search does (case- and accent-insensitive), in any of the
three languages.

| Tool | What it does | Writes? |
|---|---|---|
| `list_catalogues` | The household's product lists (supermarkets) and which is the default | no |
| `get_catalogue` | Categories and products of one catalogue | no |
| `get_current_list` | The current draft list with quantities, comments and bought state | no |
| `add_items` | Add items to the current list. Input: `[{ name, quantity?, comment? }]`. Returns `added`, `updated` and **`unmatched`** names, so Claude can ask "add 'candles' as a one-off item or as a new product?" instead of guessing | yes |
| `remove_items` | Remove items from the current list by name or id | yes |
| `update_item` | Change quantity or comment of an item | yes |
| `mark_bought` | Tick items off while in the shop | yes |
| `clear_list` | Empty the current list (asks for `confirm: true`) | yes |
| `finish_list` | Mark the current list as sent and start a new draft; returns the WhatsApp text | yes |
| `get_list_text` | The WhatsApp-ready text of the current list, in a chosen language | no |
| `list_history` | Past lists with dates, store and item counts (paged) | no |
| `get_list` | One past list in full | no |
| `reuse_list` | Copy a past list (or some of its items) into the current one | yes |
| `suggest_items` | Products bought often that are missing from the current list, from history ("you usually buy eggs and milk") | no |
| `add_product` / `archive_product` | Change a catalogue (archive, not delete, so history keeps working) | yes |
| `create_catalogue` | New product list for a supermarket, optionally copying another one | yes |
| `set_default_catalogue` | Choose the supermarket the current list uses | yes |

Design rules:

- **Small number of clear tools**, each with a one-paragraph description
  saying when to use it. Too many overlapping tools confuse the model.
- **Destructive tools** (`clear_list`, `archive_product`) need an explicit
  `confirm: true`, and their descriptions tell Claude to ask the user first.
- **Read-only tools are marked as read-only** in their MCP annotations, so
  Claude apps can run them without asking every time.
- **Idempotent writes**: `add_items` with an item already on the list
  updates it instead of adding a duplicate.

### 5.3 Resources and prompts (optional)

- Resource `llistacompra://lists/current` with the current list, for clients
  that show resources.
- Prompt "Plan this week's shopping" that pulls `suggest_items` and the
  current list and asks what to add.

## 6. Security: password protection and request limits

The app is household-only for now. The goal is "only we can use it, and
nobody can make the MCP server do a lot of work", not bank-grade security.

### 6.1 Web app login

- A login screen asks for a **password**. Start with **one password per
  person** (two users), set by the owner with a small admin script; no
  sign-up page.
- Passwords are stored only as salted hashes (PBKDF2 through Web Crypto,
  which Workers support; or scrypt/argon2 on a Node host). Never in the repo,
  never in logs.
- Login gives an **`HttpOnly`, `Secure`, `SameSite=None` session cookie**
  (the app is on `github.io`, the API on another domain), valid for 30 days,
  renewable.
- **CORS** allows only `https://joseper.github.io`.
- Login attempts are limited (for example 5 per 15 minutes per IP and per
  user) to stop password guessing.

### 6.2 Claude (MCP) login: OAuth with the same password

Adding the server as a custom connector in Claude starts an OAuth flow:

1. Claude opens the server's `/authorize` page in the browser.
2. That page is the same **password form**. After a correct password the
   user approves access ("Allow Claude to read and change your shopping
   lists").
3. The server issues an access token (short-lived) and a refresh token to
   Claude. Tokens are stored hashed, can be listed and revoked from a small
   settings page, and carry the user id so the audit log says who did what.

Claude Code and direct API use can connect the same way. A long-lived
personal token for scripts is possible later, but is not needed for the
first version.

### 6.3 Rate limits and cost control

| Limit | Value to start with | Why |
|---|---|---|
| MCP tool calls per user | 60 per minute, 1,000 per day | Stops a runaway agent loop |
| REST API calls per session | 120 per minute | Normal use is far below this |
| Unauthenticated requests | 20 per minute per IP | Only login and OAuth pages are public |
| Request body size | 64 KB | Lists are tiny |
| History page size | 20 lists | Keeps responses short for Claude |

Over a limit, the server answers `429` with a clear message; MCP tools
return an error result that says when to retry, so Claude can tell the user.

With the MCP approach **the backend never calls the Claude API itself**:
Claude runs inside the user's own Claude app and subscription. The backend
only stores data, so there is no per-request AI bill on the server side.
(The optional in-app dictation in section 7.2 is the one exception.)

### 6.4 Other basics

- HTTPS only; secrets (password pepper, OAuth signing key) in the host's
  secret store.
- Every query is scoped by `household_id` from the session or token, never
  from request input.
- Input validation reuses `validateCatalogue` and the same limits as the web
  app (names 60 characters, comments 80, quantity 1–99).
- Daily database backup (D1 export) to a private bucket; the existing JSON
  export stays available in the app.

## 7. Voice-dictated shopping lists

Two routes; start with the first, which needs no extra code.

### 7.1 Through Claude (recommended first)

The user speaks to the Claude mobile app (dictation or voice mode): "Add
three courgettes, organic chicken if they have it, and the usual yoghurts".
Claude calls `add_items` with
`[{name: "courgettes", quantity: 3}, {name: "chicken", comment: "organic if available"}, ...]`,
gets back what matched and what did not, and asks only about the unmatched
words. Speech-to-text and language understanding happen in Claude; the
backend only receives structured items. It works in English, Catalan and
Spanish because product names are matched in all three.

### 7.2 Inside the web app (later, optional)

A microphone button in the app:

1. The browser turns speech into text (Web Speech API where available; it
   is not available in every browser, and on some it sends audio to the
   browser vendor's servers, so it must be opt-in and clearly labelled).
2. The text goes to a backend endpoint that asks Claude (Claude API, with
   structured outputs) to split it into `{name, quantity, comment}` items
   matched against the household's catalogue.
3. The app shows the proposed items for one-tap confirmation before adding
   them.

This route costs Claude API tokens per dictation, so it gets its own,
lower rate limit (for example 30 dictations per day) and its own API key
stored as a secret.

## 8. Changes to the web app

- **Login screen** and a "Guest (this device only)" option that keeps
  today's behaviour.
- **Sync**: when logged in, the app reads and writes through the API. It
  still saves to `localStorage` first (works with a bad signal in the shop)
  and sends changes when online; the server's `updated_at` decides conflicts
  (last change wins per item, which is enough for two people).
- **Supermarket switcher** at the top: pick which catalogue the list uses.
  Category order per catalogue can follow the shop's aisles.
- **History page**: past lists, "use again", and "frequently bought"
  suggestions.
- **Shop mode** for the person at the supermarket: the received list with
  big tick boxes; ticks sync back, so the person at home sees what is
  already in the trolley.
- **Settings**: connected apps (Claude tokens) with "revoke", change
  password, export everything.

## 9. Repository layout

```
llistacompra/
├── index.html, css/, js/, i18n/, data/   # web app (unchanged location; GitHub Pages)
├── server/                               # new: Cloudflare Worker
│   ├── src/
│   │   ├── index.ts        # routing: /api/*, /mcp, /authorize, /token
│   │   ├── api/            # REST handlers for the web app
│   │   ├── mcp/            # MCP tool definitions
│   │   ├── auth/           # passwords, sessions, OAuth glue
│   │   ├── db/             # queries (one module per table) + migrations/
│   │   └── shared/         # imports the web app's pure modules (js/*.js)
│   ├── test/
│   ├── wrangler.toml       # Worker config (no secrets)
│   └── package.json
└── docs/
    └── PRODUCTION_AGENT_PLAN.md
```

GitHub Pages would also publish `server/` as static files. That is harmless
(no secrets are ever committed) but untidy; if it matters, the web app can
move to a `web/` folder and Pages can be served from a GitHub Actions build
of that folder.

## 10. Phases

Each phase ends with something usable and is released on its own.

| Phase | Delivers | Done when |
|---|---|---|
| 0. Decisions | Answers to section 12; Cloudflare account; domain or `workers.dev` name | Owner signs off this plan |
| 1. Backend core | Worker, D1 schema and migrations, password login, REST API for catalogues and the current list, rate limits, tests | `curl` with a session can read and change the current list; wrong passwords are limited |
| 2. MCP server | `/mcp` with OAuth, the read tools and `add_items` / `remove_items` / `update_item` / `get_list_text` | Claude (web and mobile) can be connected as a custom connector and add items by voice in the Claude app |
| 3. Web app sync | Login screen, guest mode, sync, two phones seeing the same list | A tick on one phone shows on the other after a refresh (then live) |
| 4. History | `finish_list`, history page, `reuse_list`, `suggest_items` (web and MCP) | "What did we buy last week?" works in Claude and in the app |
| 5. Several supermarkets | Catalogue switcher, per-store category order, `create_catalogue` | Two stores with different products and aisle orders |
| 6. Shop mode and live updates | Bought ticks synced live (WebSocket or server-sent events) | The person at home sees items being ticked |
| 7. In-app dictation (optional) | Microphone button + Claude API parsing with confirmation | A spoken list becomes proposed items in the app |
| 8. Hardening | Backups, audit log page, token revocation UI, monitoring alerts | Restore from backup tested once |

## 11. Testing

- Unit tests for the backend's pure functions (shared with the web app).
- API tests against a local D1 (Wrangler's local mode): auth required on
  every route, household scoping, limits, validation.
- MCP tests with the MCP Inspector, then a real session in Claude: add,
  remove, unmatched names, a destructive tool asking first, behaviour when
  rate limited.
- A manual check on two real phones for sync and shop mode.

## 12. Decisions for the owner

1. **Hosting**: Cloudflare Workers + D1 as recommended, or another option
   from section 3.1?
2. **Accounts**: one password per person (recommended, so the audit log
   knows who did what), or one shared household password?
3. **Address**: a `workers.dev` address is free; a custom domain looks nicer
   but costs a domain.
4. **Guest mode**: keep the current no-login mode for other people, or make
   the public app login-only?
5. **In-app dictation (7.2)**: worth the Claude API cost, or is talking to
   the Claude app enough?
6. **Supermarkets**: which ones to set up first, and should each have its
   own product list or share one list with per-store availability?
