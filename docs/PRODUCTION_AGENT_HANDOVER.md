# Handover: backend + MCP server ("production-agent")

For whoever builds the next stage of llistacompra (a person or a coding
agent). State on 2026-12-06. Read this first; the full design is in
[PRODUCTION_AGENT_PLAN.md](PRODUCTION_AGENT_PLAN.md), the current app in
[../HANDOVER.md](../HANDOVER.md), coding rules in [../AGENTS.md](../AGENTS.md).

## 1. Where things stand

| Item | State |
|---|---|
| Live app | Static site on GitHub Pages from `main`: <https://joseper.github.io/llistacompra/>. Data only in each browser's `localStorage` |
| This branch | `production-agent`: **documents only**. No backend code, no infrastructure, no accounts created |
| Owner sign-off | **Not yet.** The decisions in section 4 are open; do not start building before they are answered |
| Merging | Do not merge this branch into `main` until phase 1 exists; `main` deploys straight to production |

## 2. What the owner asked for

A backend and an MCP server so that Claude can work with the app:

- store previous shopping lists;
- store personalised product lists, e.g. one per supermarket;
- turn voice-dictated shopping lists into items;
- password protected for now, mainly to avoid too many requests to the MCP
  server.

## 3. Options considered

### 3.1 Hosting

| Option | Verdict | Reason |
|---|---|---|
| **Cloudflare Workers + D1 (SQLite)** | **Recommended** | One service for API, MCP, auth and database; free tier far above household use; public HTTPS by default; built-in rate limiting; Cloudflare provides an OAuth provider library and remote-MCP examples |
| Supabase + separate MCP host | Fallback | Good managed Postgres and auth, but two services and the MCP server still needs a home |
| Fly.io / Render (Node + SQLite) | Fallback | Plain Node, but a long-running server to patch; free tiers change often |
| Home server / VPS | Not recommended | Uptime, TLS and security become our job; Claude apps must reach it from the internet |

### 3.2 Login and access control

| Option | Verdict | Reason |
|---|---|---|
| **One password per person + OAuth for Claude** | **Recommended** | Audit log knows who changed what; Claude's custom connectors log in with OAuth, and the OAuth page simply asks for the same password |
| One shared household password | Possible | Simpler, but no per-person history or revocation |
| Fixed API key / bearer token for MCP | Not enough on its own | Claude apps' connectors do not take a pasted key; fine later for scripts or Claude Code |
| No auth (secret URL) | Rejected | Anyone with the URL could read and spam the server |

### 3.3 Voice-dictated lists

| Option | Verdict | Reason |
|---|---|---|
| **Speak to the Claude app; Claude calls `add_items`** | **First** | No extra code; works in EN/CA/ES; uses the owner's own Claude subscription, so no AI cost on the server |
| Microphone button in the web app + Claude API parsing | Later, optional | Nicer in-app flow, but costs Claude API tokens per dictation and browser speech recognition is uneven (and may send audio to the browser vendor) |

### 3.4 Sync between the two phones

| Option | Verdict | Reason |
|---|---|---|
| **Local-first: save to `localStorage`, sync to API, last change wins per item** | **Recommended** | Works with poor signal in the shop; two users rarely edit the same item at the same moment |
| Server-only (no local copy) | Rejected | The app would stop working without signal |
| Real-time collaborative editing (CRDTs) | Overkill | Too complex for two people |

### 3.5 Where the server code lives

| Option | Verdict | Reason |
|---|---|---|
| **`server/` folder in this repo** | **Recommended** | Reuses the app's pure modules (`js/catalogue.js`, `js/shopping-list.js`, `js/i18n.js`) for matching, validation and WhatsApp text |
| Separate repository | Possible | Cleaner Pages output, but the shared logic would have to be copied or packaged |

Side effect of `server/` in this repo: GitHub Pages also publishes it as
static files. Harmless as long as no secret is ever committed; moving the
web app to `web/` and deploying Pages from an Actions build fixes it if
needed.

## 4. Decisions needed from the owner

1. Hosting: Cloudflare Workers + D1? (recommended)
2. Accounts: one password per person (recommended) or one shared password?
3. Address: free `workers.dev` subdomain or a custom domain?
4. Keep the current no-login "this device only" mode for other people?
5. In-app microphone (paid per use) now, later or never?
6. Which supermarkets first, and one product list per supermarket or one
   shared list with per-store availability?

## 5. The plan in short

| Phase | Delivers | Done when |
|---|---|---|
| 0. Decisions | Answers to section 4; hosting account | Owner signs off |
| 1. Backend core | Worker, database schema, password login, REST API for catalogues and the current list, rate limits, tests | `curl` with a session reads and changes the current list; wrong passwords are throttled |
| 2. MCP server | `/mcp` with OAuth; read tools plus `add_items`, `remove_items`, `update_item`, `get_list_text` | Claude (web and mobile) connected as a custom connector adds items from a spoken list |
| 3. Web app sync | Login screen, guest mode, sync | Both phones see the same list |
| 4. History | `finish_list`, history page, `reuse_list`, `suggest_items` | "What did we buy last week?" works in Claude and in the app |
| 5. Several supermarkets | Catalogue switcher, per-store aisle order, `create_catalogue` | Two stores with different products and orders |
| 6. Shop mode, live updates | Bought ticks synced live | Person at home sees items being ticked |
| 7. In-app dictation (optional) | Mic button + Claude API parsing + confirmation | Spoken list becomes proposed items |
| 8. Hardening | Backups, audit log page, token revocation, alerts | A restore from backup has been tested |

Key design points (details in the plan):

- **Data**: households, users, catalogues (one per supermarket), categories,
  products, shopping lists (`draft` → `sent` → `done`, one draft per
  household), list items (product link or free text, quantity, comment,
  bought), sessions, OAuth tokens, audit log.
- **MCP tools** (about 15): read the list and catalogues; add, remove and
  update items; finish, reuse and browse lists; suggest frequent items;
  manage catalogues. `add_items` returns names it could not match so
  Claude asks instead of guessing; destructive tools need `confirm: true`;
  read-only tools are annotated as such.
- **Limits to start**: MCP 60 calls/minute and 1,000/day per user; REST
  120/minute per session; unauthenticated 20/minute per IP; login 5 tries
  per 15 minutes; bodies up to 64 KB.
- **Security basics**: hashed passwords, `HttpOnly` cookies, CORS only for
  `https://joseper.github.io`, every query scoped by the household from the
  session or token, secrets only in the host's secret store.

## 6. Things to verify before building

These come from general knowledge and were **not** checked against current
documentation while writing the plan:

- Claude apps' custom connectors: supported auth (OAuth with dynamic client
  registration, or none), which plans can add them, and how they behave on
  mobile.
- Cloudflare: the current OAuth provider library and MCP helpers for
  Workers, D1 limits on the free tier, and the rate-limiting binding.
- The current MCP specification version and the TypeScript SDK's
  Streamable HTTP transport.
- Web Speech API support in iOS Safari and Android Chrome, if phase 7 goes
  ahead.

## 7. First steps for the next person

1. Get the answers to section 4 from the owner, and record them in the plan.
2. Do the checks in section 6 and adjust the plan where they disagree.
3. Branch from `production-agent` (e.g. `backend-phase-1`), scaffold
   `server/` with Wrangler, write the schema migration, password login and
   the current-list endpoints, with tests run against local D1.
4. Keep the rules in `AGENTS.md`: small reviewable diffs, JSDoc/types on
   everything, every UI string in all three languages, update the plan and
   this handover when decisions change.
5. Never commit secrets; set them with the host's secret command.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Public MCP endpoint gets abused | OAuth with password, per-user and per-IP limits, revocable tokens |
| Claude adds the wrong items from a vague request | Unmatched names returned for confirmation; undo through `remove_items`; audit log |
| Sync conflicts between phones | Last change wins per item; edits are small and rare at the same moment |
| Free-tier limits or terms change | Usage is tiny; schema is plain SQLite and portable to another host |
| Server outage | App keeps working locally and syncs later |
| Pages publishes `server/` source | Never commit secrets; move web app to `web/` if it matters |
