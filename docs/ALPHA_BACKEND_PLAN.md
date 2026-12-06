# Plan: alpha with a backend (accounts, products and lists per user)

Status: proposal, 2026-12-06. Nothing here is built yet. The live app on
GitHub Pages (`main`) is not affected by anything in this plan until the
owner decides to switch.

This plan replaces, for now, the earlier
[backend + MCP plan](https://github.com/JosepER/llistacompra/blob/production-agent/docs/PRODUCTION_AGENT_PLAN.md)
on branch `production-agent`. It keeps what fits (Cloudflare Workers, the
`server/` folder, local-first sync, reuse of the pure modules, rate limits)
and changes three things: **no agent / MCP part yet**, a **NoSQL document
database** instead of SQL, and **email + password accounts** for a small
group instead of one household.

## 1. Goal

An alpha for the owner, family and friends (roughly 5 to 30 people):

1. **Accounts**: each person signs up and logs in with email and password.
2. **Their products are remembered**: products a person adds (and the
   default products they remove) are kept in their account, on every
   device.
3. **A "usual list"**: a person can save products, with quantity, variant
   and comment, into their own default list, and add all of it to the
   current list in one tap.
4. **The current list follows them**: ticks, quantities, variants and
   comments are saved in the account, so the phone and the laptop show the
   same list.

Out of scope for the alpha: the MCP server / Claude agent, voice input,
several supermarkets, shared household lists (see open questions), live
updates between phones.

## 2. Recommended stack

| Piece | Choice | Cost for a small group |
|---|---|---|
| Backend | **One Cloudflare Worker** (JavaScript ES modules + JSDoc, like the app) that serves both the app's static files and a JSON API under `api/v1/` | Free plan (about 100,000 Worker requests a day; static file requests are free and do not count) |
| Database | **MongoDB Atlas, free M0 cluster**, in an EU region (e.g. Frankfurt or Paris) | Free: 0.5 GB storage, 100 operations a second, 500 connections |
| Auth | Own email + password login in the Worker (section 6), sessions in MongoDB | Free |
| Optional | A custom domain | About €10 a year; not needed for the alpha |

Total: **€0 a month** for the alpha.

### 2.1 Why this combination

- **MongoDB is a document database**, and the app's data already is
  documents: the catalogue and the ticked list are JSON objects today. The
  `localStorage` shapes move into the database almost unchanged.
- **Atlas has a web UI** to browse and edit the data, and a free tier that
  does not expire. Its official Node driver runs on Cloudflare Workers
  (driver 6.15 or newer; Cloudflare has a tutorial).
- **Cloudflare Workers** was already the earlier plan's choice, so the MCP
  part can be added to the same Worker later without moving anything.
- **The Worker serves the app too**, from the same address as the API. That
  makes the login cookie first-party: Safari on iPhone blocks cookies sent
  to a different site, which would break login if the app stayed on
  `github.io` and the API lived on `workers.dev`. It also means no CORS.
- **GitHub Pages stays as it is**: the public app keeps working without
  accounts (`localStorage` only) while the alpha runs at its own address,
  e.g. `https://llistacompra-alpha.<account>.workers.dev/`. Pushing to `main`
  keeps deploying production; the alpha is deployed separately.

### 2.2 Alternatives considered

| Option | For | Against | Verdict |
|---|---|---|---|
| **Workers + MongoDB Atlas M0** | Own API (ready for MCP later), real document DB with a UI, free | Two accounts (Cloudflare, Atlas); password reset emails are ours to build; first request after a pause opens a new DB connection (about 0.3 s) | **Recommended** |
| Firebase Auth + Firestore | Email/password, password-reset and verification emails built in; generous free tier (1 GiB, 50,000 reads and 20,000 writes a day); fastest to build | No backend of our own: rules live in Firestore security rules; the app would need the Firebase SDK (a large runtime dependency) or hand-written REST calls; MCP later needs a separate server | Good fallback if building auth ourselves looks like too much |
| Workers + Durable Objects storage | One provider, key-value storage, very fast | Unusual model, harder to browse and back up the data | Not for now |
| Workers + Cloudflare KV | One provider, simple | Eventually consistent (a change can take up to a minute to show on another device); low free write limit | Rejected |
| Node server on Render / Fly + Atlas | Plain Node | Free servers sleep and take long to wake, or cost money | Rejected |

Free-tier limits change; check them when creating the accounts.

## 3. Architecture

```mermaid
flowchart LR
  P["Phones and laptops<br/>(browser)"]
  subgraph W ["Cloudflare Worker (alpha address)"]
    S["Static files<br/>index.html, css, js, i18n, data"]
    A["JSON API<br/>api/v1/*"]
    AU["Auth: passwords,<br/>sessions, rate limits"]
  end
  DB[("MongoDB Atlas M0<br/>EU region")]
  GH["GitHub Pages<br/>(production, guest only)"]

  P -- "HTTPS" --> S
  P -- "HTTPS, session cookie" --> A
  A --> AU
  A --> DB
  P -. "unchanged" .-> GH
```

- The app finds out whether it has a backend by calling `api/v1/me` with a
  relative path. On GitHub Pages that call fails, so the app runs in guest
  mode exactly as today. On the alpha address it shows the login screen.
- Pure logic (`js/catalogue.js`, `js/shopping-list.js`, `js/i18n.js`) is
  imported by the Worker as well, so validation, name matching and list
  text are the same on both sides.

## 4. Data model (MongoDB collections)

Ids: the app's own string ids for products and categories (`carrots`,
`user-<uuid>`); MongoDB `ObjectId` for users and lists. Times are stored as
dates (UTC). Every document that belongs to a person carries `ownerId`, and
**every query filters on the `ownerId` taken from the session, never from
the request**.

The default catalogue (`data/products.json`, schema version 2 with
variants) is **not** copied into each account. The Worker ships it, and each
person's account only stores what is different for them. That keeps
accounts small and lets improvements to the default list (new products, new
variants, fixed translations) reach everyone.

### 4.1 `users`

```json
{
  "_id": "ObjectId",
  "email": "anna@example.com",
  "displayName": "Anna",
  "password": {
    "algo": "pbkdf2-sha256",
    "iterations": 100000,
    "salt": "base64",
    "hash": "base64"
  },
  "role": "member",
  "prefs": {
    "uiLanguage": "ca",
    "listLanguage": "ca",
    "groupByCategory": true,
    "foldedCategories": ["household"]
  },
  "failedLogins": 0,
  "lockedUntil": null,
  "createdAt": "date",
  "lastLoginAt": "date"
}
```

- `email` is stored lower-case and has a unique index.
- `role` is `member` or `admin` (the owner), for invites and password
  resets.
- `prefs` replaces the `llistacompra.uiLanguage`, `listLanguage`,
  `settings` and `foldedCategories` keys in `localStorage`.

### 4.2 `products` (what a person added or changed)

One document per product that a person created, or per default product
they changed or removed.

```json
{
  "_id": "ObjectId",
  "ownerId": "ObjectId",
  "productId": "user-3f2a9c1e-7b4d-4e0a-9d1f-2c6b8e5a1f00",
  "origin": "user",
  "categoryId": "other",
  "name": { "ca": "Paper de forn" },
  "createdIn": "ca",
  "variants": [],
  "hidden": false,
  "createdAt": "date",
  "updatedAt": "date"
}
```

- `origin: "user"`: a product the person added. Same fields as a product in
  the catalogue file (SPEC.md 7.1), plus timestamps. "Remember the products
  they introduced" is exactly this set.
- `origin: "default"`: a change to a default product, keyed by its id. Only
  the fields that differ are stored, e.g. `{ "productId": "pineapple",
  "hidden": true }` when someone deletes Pineapple, or extra `variants` on
  Milk. "Restore defaults" deletes these documents.
- Deleting a user product sets `hidden: true` first (so undo works and old
  lists still show its name), and is purged after 30 days.
- **Variants** use the same shape as the catalogue (`{ id, name: { en, ca,
  es } }`). A person can add their own variants to their own products and,
  later, to default products. Variant ids are unique within a product.
- Unique index on `{ ownerId, productId }`.

The catalogue a person sees = default file, then their `products`
documents applied on top (added, changed, hidden). This merge is a pure
function in `js/catalogue.js` (`applyUserLayer(defaults, userProducts)`),
used by the Worker.

### 4.3 `lists` (current list and usual list)

```json
{
  "_id": "ObjectId",
  "ownerId": "ObjectId",
  "kind": "current",
  "items": {
    "milk-brick": {
      "quantity": 2,
      "variantId": "whole",
      "comment": "",
      "updatedAt": "date"
    },
    "courgettes": {
      "quantity": 3,
      "variantId": "",
      "comment": "",
      "updatedAt": "date"
    }
  },
  "updatedAt": "date"
}
```

- `kind` is `current` (what is ticked now) or `usual` (the person's default
  list). One of each per person: unique index on `{ ownerId, kind }`.
- `items` has the same shape as `llistacompra.ticked` today, keyed by
  product id, with `variantId` (`""` means "Any type") and a per-item
  `updatedAt`. Keying by product id lets the API change one item with a
  single `$set` on `items.<productId>`, so two devices editing different
  items never overwrite each other. Product ids must not contain `.` or
  start with `$` (the validator already limits them).
- An item whose product no longer exists, or whose `variantId` the product
  no longer has, is ignored when shown and dropped on the next write, as the
  app does today.
- Later, `kind: "sent"` documents can keep the history of sent lists (with
  names copied in at send time), without changing this shape.

### 4.4 `sessions`

```json
{
  "_id": "sha256 of the session token",
  "userId": "ObjectId",
  "createdAt": "date",
  "expiresAt": "date",
  "userAgent": "short text, to show 'logged in on iPhone' later"
}
```

A TTL index on `expiresAt` makes MongoDB delete expired sessions by itself.
Only the hash of the token is stored, so a database leak does not give
working sessions.

### 4.5 `invites` and `resets`

```json
{ "_id": "sha256 of the code", "kind": "invite", "email": "optional",
  "createdBy": "ObjectId", "expiresAt": "date", "usedAt": null }
```

Same collection for invite codes and password-reset codes (`kind:
"reset"`, with `userId`). TTL index on `expiresAt`.

### 4.6 Size check

A person with 60 products changed and a 30-item list uses well under
20 KB. 30 people fit in the free 0.5 GB many thousand times over.

## 5. API

JSON over HTTPS, all under `api/v1/` on the same origin as the app. Every
route except `auth/*` and `health` needs a valid session cookie. Errors
look like `{ "error": "code", "message": "text" }` with a matching HTTP
status; the app translates `error` codes through the i18n files.

### 5.1 Auth and account

| Method and path | Body | Does |
|---|---|---|
| `POST auth/register` | `{ inviteCode, email, password, displayName }` | Creates the account (invite only), logs in |
| `POST auth/login` | `{ email, password }` | Sets the session cookie |
| `POST auth/logout` | | Deletes the session |
| `POST auth/reset` | `{ resetCode, newPassword }` | Sets a new password from a reset link, logs out other sessions |
| `GET me` | | `{ email, displayName, role, prefs }` |
| `PATCH me` | `{ displayName?, prefs? }` | Saves languages, grouping, folded categories |
| `POST me/password` | `{ currentPassword, newPassword }` | Changes the password, logs out other sessions |
| `GET me/export` | | Everything of this person as JSON (catalogue file + lists + prefs) |
| `DELETE me` | `{ password }` | Deletes the account and all its data |

### 5.2 Catalogue and products

| Method and path | Body | Does |
|---|---|---|
| `GET catalogue` | | The merged catalogue (default + this person's changes), in the catalogue file format, schema version 2 |
| `POST products` | `{ categoryId, name, variants? }` | Adds a user product; returns it with its new id |
| `PATCH products/:productId` | `{ name?, categoryId?, variants? }` | Edits a product (for a default product, stores the difference) |
| `DELETE products/:productId` | | Hides the product (undo = `POST products/:productId/restore`) |
| `POST catalogue/restore-defaults` | | Removes this person's changes to default products (keeps their own products) |
| `POST catalogue/import` | `{ file, mode: "replace" \| "merge" }` | Same rules as today's JSON import (SPEC.md 6.4) |

### 5.3 Lists

`:kind` is `current` or `usual`.

| Method and path | Body | Does |
|---|---|---|
| `GET lists/:kind` | | The list's items and `updatedAt` |
| `PUT lists/:kind/items/:productId` | `{ quantity, variantId, comment, updatedAt }` | Adds or changes one item |
| `DELETE lists/:kind/items/:productId` | `{ updatedAt }` | Removes one item |
| `DELETE lists/:kind/items` | | Empties the list |
| `POST lists/current/add-usual` | | Adds every usual item that is not already ticked (ticked items keep their own quantity) |
| `POST lists/usual/from-current` | `{ mode: "replace" \| "merge" }` | Saves what is ticked now as the usual list |

Conflicts: each item write carries the `updatedAt` the device saw. The
server keeps the newer of the two (last change wins per item), which is
enough for one person on two devices.

### 5.4 Admin (owner only)

| Method and path | Does |
|---|---|
| `POST admin/invites` | Creates an invite code valid for 7 days; returns a link `…/?invite=<code>` to send on WhatsApp |
| `GET admin/users` | Lists accounts (email, name, created, last login) |
| `POST admin/users/:id/reset` | Creates a reset link valid for 24 hours, for when someone forgets their password |

### 5.5 Other

`GET health` returns `{ ok: true }` and checks the database connection
(used for monitoring and by the app to detect the backend).

## 6. Authentication

Simple, but done properly, because real email addresses and passwords are
involved.

- **Sign-up by invite only.** The owner creates an invite link and sends it
  by WhatsApp. No open sign-up page, so strangers who find the address
  cannot create accounts. The first admin account is created with a small
  script (`npm run create-admin` in `server/`).
- **Passwords**: at least 10 characters, checked against a short list of
  very common passwords. Stored as PBKDF2-SHA256 through Web Crypto with a
  random 16-byte salt per user and a server-side secret ("pepper") from the
  Worker's secret store. Workers currently refuse more than 100,000 PBKDF2
  iterations, which is below today's recommendation for PBKDF2 alone; the
  pepper makes a stolen database useless without the Worker's secret. The
  `algo` and `iterations` fields allow a stronger scheme later (re-hashed
  at the next login).
- **Sessions**: a random 32-byte token in a cookie with `HttpOnly; Secure;
  SameSite=Lax; Path=/`, valid 60 days and renewed on use. The database
  only keeps its SHA-256 hash.
- **CSRF**: `SameSite=Lax` plus a check that every non-GET request has
  `Content-Type: application/json` and an `Origin` header equal to the
  alpha address.
- **Guessing limits**: Cloudflare's rate-limiting binding (for example 10
  login attempts a minute per IP), plus a per-account counter: after 10
  wrong passwords the account is locked for 15 minutes. Login errors never
  say whether the email exists.
- **Forgotten password**: for the alpha the owner creates a reset link
  (`admin/users/:id/reset`) and sends it by WhatsApp. Sending emails
  ourselves (a transactional email service with a free tier) can come after
  the alpha.
- **No email verification** in the alpha: invites already limit who can
  join.
- Secrets (pepper, MongoDB connection string) live in Wrangler secrets, never
  in the repository, which is public.

## 7. Changes to the web app

The web app keeps its rules: no framework, no runtime dependencies, no
`innerHTML`, all strings in the three i18n files.

### 7.1 Storage adapter

`js/state.js` today reads and writes `localStorage`. It becomes one of two
stores with the same functions:

| Store | Used when | Behaviour |
|---|---|---|
| `localStore` | Guest mode (GitHub Pages, or "Continue without account") | Exactly today's behaviour |
| `apiStore` | Logged in | Reads from the API; writes go to `localStorage` first (instant, works with poor signal in the shop), then to the API; failed writes are queued and retried when the connection comes back |

`js/main.js` keeps the "state → render" pattern; it only calls the store.
The API client is a new small module, `js/api.js`, using `fetch` with
relative URLs.

### 7.2 New screens and controls

- **Login / sign-up screen**: email, password, (name and invite code when
  arriving from an invite link), "Continue without account" (guest).
- **Account menu**: name, change password, export my data, delete my
  account, log out.
- **Usual list**:
  - a star on each product row, or in its edit menu: "In my usual list";
  - a button above the checklist: "Add my usual items" (with a count);
  - "Save current list as usual" in the list panel.
- **Admin page** (owner only): create invite link, list users, create reset
  link.

### 7.3 First login on a device that already has data

If `localStorage` holds a catalogue or ticked items when someone logs in
for the first time, the app offers: "Bring the products and list from this
device into your account?". Yes sends them to `catalogue/import` (merge)
and to the current list. User products (`user-…` ids) become user
products; default products missing from the saved catalogue become hidden.
No leaves the account as it is. Either way, guest data stays on the device
until the person logs out.

## 8. Repository layout and deployment

```
llistacompra/
├── index.html, css/, js/, i18n/, data/   # web app (unchanged; also Pages)
├── server/                               # new: the Worker
│   ├── src/
│   │   ├── index.js        # routing: static files, api/v1/*
│   │   ├── routes/         # auth, me, catalogue, products, lists, admin
│   │   ├── auth/           # password hashing, sessions, rate limits
│   │   ├── db/             # one module per collection; indexes setup
│   │   └── validate.js     # request validation (reuses js/catalogue.js)
│   ├── scripts/            # create-admin, setup-indexes
│   ├── test/
│   ├── wrangler.jsonc      # Worker config (no secrets)
│   └── package.json        # mongodb (runtime), wrangler (dev)
├── .assetsignore           # keeps server/, tests/, docs/ out of the served files
└── docs/ALPHA_BACKEND_PLAN.md
```

- `server/` code follows the same rules as the app: ES modules, JSDoc
  types, pure functions where possible, 79-character section headers.
- **Dependencies**: the Worker needs `mongodb` (the official driver) and
  `wrangler` (Cloudflare's tool, development only). They live in
  `server/package.json`; the web app stays dependency-free. AGENTS.md asks
  for the owner's approval for this (open question 8).
- **Deploy**: a GitHub Action deploys the Worker when the `alpha` branch
  changes (or `wrangler deploy` by hand at first). Production on Pages
  keeps deploying from `main`.
- **Tests**: route handlers receive the database as a parameter, so unit
  tests use a small in-memory fake and run with `npm test` (Node's own
  runner, no install). A short end-to-end check runs against a separate
  `llistacompra_test` database on the same Atlas cluster.
- **Backups**: the free M0 cluster has no automatic backups. A weekly
  Worker cron job writes a JSON export of every account to a private
  Cloudflare R2 bucket (free tier), keeping the last 8.
- **Keeping the cluster awake**: Atlas pauses a free cluster after 30 days
  with no connections; the health check and the weekly backup prevent that.

## 9. Phases

Each phase ends with something that works and can be tried.

| Phase | Delivers | Done when |
|---|---|---|
| 0. Decisions and accounts | Answers to section 11; Cloudflare and Atlas accounts (EU region); secrets set | The owner signs off this plan |
| 1. Skeleton | Worker serving the app at the alpha address; `health`; MongoDB connection; indexes script; test setup; deploy Action | The alpha address shows today's app, and `health` says the database is reachable |
| 2. Accounts | Invites, register, login, logout, sessions, rate limits, change password, admin reset link, login screen, guest option | The owner and one invited person can log in on a phone; wrong passwords are limited |
| 3. Products per user | `GET catalogue` merge, add / edit / hide products, variants, restore defaults, import from this device, prefs saved | A product added on the phone shows on the laptop |
| 4. Lists | Current list synced per item, offline queue, usual list with star, "Add my usual items", "Save as usual" | Ticking on the phone shows on the laptop after a refresh; the usual list fills a new list in one tap |
| 5. Alpha release | Export / delete account, admin page, weekly backup, i18n review, check on iPhone and Android, short "how to join" note | 5 to 10 invited people use it for two weeks |

Rough size: phases 1 and 2 are the largest (about half the work); 3 and 4
reuse most of today's logic.

After the alpha, in no fixed order: shared household lists, history of sent
lists, password-reset emails, custom domain, then the MCP / Claude part from
the earlier plan, added to the same Worker.

## 10. Privacy

- Data kept: email, display name, password hash, products, lists, settings.
  Nothing else; no analytics, no tracking.
- Atlas cluster in the EU. Cloudflare serves from its global network.
- Anyone can export their data and delete their account from the app.
- A short privacy note (a few lines, in three languages) on the login
  screen says what is stored and who can see it (the owner, as admin).

## 11. Open questions for the owner

1. **Stack**: Cloudflare Worker + MongoDB Atlas (recommended), or Firebase
   (less to build, but more lock-in and a big SDK in the app)?
2. **"Default list"**: this plan reads it as a *usual list* of items (with
   quantity and variant) that can be added to a new list in one tap. Did
   you mean that, or "the products shown in my checklist" (which this plan
   also stores per person)?
3. **Sharing**: should two people in the same home share one current list
   in the alpha, or is one list per person
   enough for now? Sharing adds a `households` collection and an invite
   to a household; the data model above can take it by making `ownerId`
   point to a household.
4. **Sign-up**: invite links only (recommended), open sign-up, or the owner
   creates every account?
5. **Forgotten passwords**: is a reset link sent by the owner on WhatsApp
   fine for the alpha?
6. **Default catalogue updates**: today a saved catalogue never changes when
   `data/products.json` changes. With accounts, improvements to the default
   list would reach everyone (their own changes stay). OK?
7. **Guest mode**: keep the public GitHub Pages app without accounts while
   the alpha runs (recommended)?
8. **Dependencies**: OK to add `mongodb` and `wrangler` in `server/` only?
9. **Address**: free `…workers.dev` address for the alpha, or buy a domain?
