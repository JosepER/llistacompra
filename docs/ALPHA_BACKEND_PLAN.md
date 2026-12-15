# Plan: alpha with a backend (accounts, products and lists per user)

Status: final, agreed with the owner on 2026-12-06 and 07 (section 11).
Phases 1 to 5 are built (section 12 lists what differs from this plan and
what is left); the owner still has to create the Cloudflare and Atlas
accounts and deploy, following [server/README.md](../server/README.md). The
live app on GitHub Pages (`main`) is not affected: it never calls the API.

This plan replaces, for now, the earlier
[backend + MCP plan](https://github.com/JosepER/llistacompra/blob/production-agent/docs/PRODUCTION_AGENT_PLAN.md)
on branch `production-agent`. It keeps what fits (Cloudflare Workers, the
`server/` folder, local-first sync, reuse of the pure modules, rate limits)
and changes three things: **no agent / MCP part yet**, a **NoSQL document
database** instead of SQL, and **a personal access link per member**
instead of passwords.

## 1. Goal

An alpha for the owner, family and friends (roughly 5 to 30 people):

1. **Accounts without passwords**: the owner creates an account for each
   person and sends them a **personal link**. Opening the link logs them
   in. No email, no password (section 6).
2. **One shared product catalogue**: all products live once in the
   database, with their translations, variants and attributes (organic,
   health labels...), so nobody has to type or translate the same product
   twice.
3. **Each person's own checklist**: a subset of the shared catalogue.
   Everyone starts from the starter products and shapes them into their own
   default list: remove what they never buy (a vegetarian leaves out meat,
   someone who never buys ice cream removes it), add more from the
   catalogue, or create a product that is missing. The checklist only shows
   their products, on every device.
4. **Linked accounts share a list**: two or more people (e.g. a couple) can
   link their accounts. They then share one checklist and one current list,
   so when one person ticks products at home, the person at the supermarket
   sees them.
5. **The current list follows them**: ticks, quantities, variants and
   comments are saved in the account, so the phone and the laptop show the
   same list.

Out of scope for the alpha: the MCP server / Claude agent, voice input,
several supermarkets, live (instant) updates between phones; the alpha
refreshes every 30 seconds instead (section 7.4).

## 2. Recommended stack

| Piece | Choice | Cost for a small group |
|---|---|---|
| Backend | **One Cloudflare Worker** (JavaScript ES modules + JSDoc, like the app) that serves both the app's static files and a JSON API under `api/v1/` | Free plan (about 100,000 Worker requests a day; static file requests are free and do not count) |
| Database | **MongoDB Atlas, free M0 cluster**, in an EU region (e.g. Frankfurt or Paris) | Free: 0.5 GB storage, 100 operations a second, 500 connections |
| Auth | A personal access link per member, checked by the Worker (section 6); sessions in MongoDB | Free |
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
| **Workers + MongoDB Atlas M0** | Own API (ready for MCP later), real document DB with a UI, free | Two accounts (Cloudflare, Atlas); first request after a pause opens a new DB connection (about 0.3 s) | **Recommended** |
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
    AU["Auth: personal links,<br/>sessions, rate limits"]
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
  mode exactly as today. On the alpha address, without a session, it shows a
  welcome screen (section 7.2).
- Pure logic (`js/catalogue.js`, `js/shopping-list.js`, `js/i18n.js`) is
  imported by the Worker as well, so validation, name matching and list
  text are the same on both sides.

## 4. Data model (MongoDB collections)

Ids: the app's own string ids for products and categories (`carrots`,
`p-<uuid>` for new ones); MongoDB `ObjectId` for users, households and
lists. Times are stored as dates (UTC).

**Products live once, in a shared catalogue.** All products, with their
translations, variants and attributes (organic, health labels...), are in
one `products` collection that every household uses. A household's
checklist is only a **subset**: a list of references to products in that
collection (section 4.4). A product is translated and described once, and
every household that picks it gets the same names and attributes.

**Everything else belongs to a household, not to a user.** Every user is in exactly
one household. When the account is created it is a household of one; linking accounts
(section 4.6) puts two or more users in the same household. The
household's product subset and current list carry `householdId`, and **every
query filters on the `householdId` of the logged-in user, read from the
database, never from the request**. Personal things (access link, languages,
folded categories) stay on the user.

`data/products.json` becomes the **seed** of the shared catalogue: a
script loads its categories and products into MongoDB once, and from then
on the database is the source of truth (the file stays for guest mode on
GitHub Pages, and can be regenerated from the database).

### 4.1 `users`

```json
{
  "_id": "ObjectId",
  "displayName": "Anna",
  "accessKey": {
    "hash": "sha256 of the key in the personal link",
    "createdAt": "date"
  },
  "role": "member",
  "householdId": "ObjectId",
  "prefs": {
    "uiLanguage": "ca",
    "listLanguage": "ca",
    "groupByCategory": true,
    "foldedCategories": ["household"]
  },
  "createdAt": "date",
  "lastSeenAt": "date"
}
```

- No email and no password: the account is the person's name plus the
  hash of the key in their personal link. `accessKey.hash` has a unique
  index. The key itself is never stored, so a database leak does not give
  working links.
- `displayName` only needs to be clear to the owner ("Anna", "Marc
  (cousin)"); it is shown to linked members.
- `role` is `member` or `admin` (the owner), for creating accounts and
  new links.
- `prefs` replaces the `llistacompra.uiLanguage`, `listLanguage`,
  `settings` and `foldedCategories` keys in `localStorage`. They stay
  personal when accounts are linked: each person keeps their own languages.

### 4.2 `households`

```json
{
  "_id": "ObjectId",
  "name": "Casa",
  "memberIds": ["ObjectId", "ObjectId"],
  "createdAt": "date"
}
```

Created with the account, with one member. At most 6 members.

### 4.3 Shared catalogue: `categories`, `products`, `tags`

**`categories`**: the aisles, in display order.

```json
{ "_id": "dairy-eggs", "position": 2,
  "name": { "en": "Dairy and eggs", "ca": "Làctics i ous", "es": "Lácteos y huevos" } }
```

**`products`**: every product, once.

```json
{
  "_id": "milk-brick",
  "categoryId": "dairy-eggs",
  "name": { "en": "Milk (brick)", "ca": "Llet (brick)", "es": "Leche (brick)" },
  "variants": [
    { "id": "whole", "name": { "en": "whole", "ca": "sencera", "es": "entera" } },
    { "id": "semi", "name": { "en": "semi-skimmed", "ca": "semidesnatada", "es": "semidesnatada" },
      "tags": ["lactose-free"] }
  ],
  "tags": ["dairy", "vegetarian"],
  "starter": true,
  "status": "public",
  "createdBy": null,
  "createdByHousehold": null,
  "createdIn": null,
  "createdAt": "date",
  "updatedAt": "date"
}
```

- `name` and `variants` use the same shapes as the catalogue file (SPEC.md
  7.1, schema version 2), so the app's existing pure functions keep
  working on them.
- `tags`: attributes of the product, from the `tags` collection below. A
  variant can have its own tags (e.g. an organic or lactose-free kind).
- `starter: true` marks the products a new household starts with (today's
  default list). Other public products are available to add but not
  pre-selected.
- `status`:
  - `public`: reviewed and translated; every household can find and add it.
  - `suggested`: a temporary product a household created (section 4.4),
    a suggestion for the shared catalogue, visible only to
    that household (`createdByHousehold`) until the admin reviews it.
  - `merged`: a duplicate the admin folded into another product;
    `mergedInto` holds the other id, and references are moved over.
- Text index on all `name` fields (and variant names), so the "add
  product" search finds "llet", "leche" and "milk" alike.

**`tags`**: the attribute vocabulary, translated once.

```json
{ "_id": "organic", "kind": "label",
  "name": { "en": "organic", "ca": "ecològic", "es": "ecológico" } }
```

`kind` groups tags: `label` (organic, fair trade), `diet` (vegetarian,
vegan, gluten-free, lactose-free), `contains` (meat, fish, dairy, nuts),
`health` (e.g. a Nutri-Score grade, where known). The alpha seeds a small
set; the admin adds more. Tags make "Choose your products" smarter ("I am
vegetarian" leaves out everything tagged `contains: meat` or `fish`) and
can later filter or badge products in the checklist.

### 4.4 `householdProducts` (each household's subset)

One small document per product in a household's checklist.

```json
{
  "_id": "ObjectId",
  "householdId": "ObjectId",
  "productId": "milk-brick",
  "addedBy": "ObjectId of the user",
  "addedAt": "date"
}
```

- This **is** the household's default list: the products its checklist
  shows. Removing a product from the checklist deletes this document; the
  product itself stays in the shared catalogue.
- A new household gets one document per `starter` product, minus what the
  person leaves out in "Choose your products".
- Unique index on `{ householdId, productId }`.
- **Adding a product** (edit mode): the person types a name; the app
  searches the shared catalogue in all three languages and offers matches
  first ("Oat milk – add to my list"). Only if nothing fits do they create
  a new product: it goes into `products` with `status: "suggested"`, their
  household as `createdByHousehold`, the language it was typed in as
  `createdIn`, and is added to their subset. "Remember the products they
  introduced" is exactly these.
- **The admin's review queue**: suggested products appear on the admin page,
  where the owner can add translations and tags and make them `public`, or
  merge them into an existing product (the household's references and list
  items move to the existing id). This is how the shared catalogue grows
  without everyone typing the same things.
- What reaches households automatically: fixed translations, new variants
  and new tags on products they already have. What does not: new products.
  They are offered instead ("12 new products – have a look"), never added to
  someone's checklist without asking.

The checklist a household sees = its `householdProducts`, joined with
`products` and `categories`, in the catalogue file format. This is a pure
function in `js/catalogue.js` (`buildHouseholdCatalogue(categories,
products, productIds)`), used by the Worker.

### 4.5 `lists` (the current list)

```json
{
  "_id": "ObjectId",
  "householdId": "ObjectId",
  "kind": "current",
  "items": {
    "milk-brick": {
      "quantity": 2,
      "variantId": "whole",
      "comment": "",
      "updatedAt": "date",
      "updatedBy": "ObjectId of the user"
    },
    "courgettes": {
      "quantity": 3,
      "variantId": "",
      "comment": "",
      "updatedAt": "date",
      "updatedBy": "ObjectId of the user"
    }
  },
  "version": 42,
  "updatedAt": "date"
}
```

- One `current` list per household (unique index on `{ householdId, kind
  }`), shared by all its members.
- `items` has the same shape as `llistacompra.ticked` today, keyed by
  product id, with `variantId` (`""` means "Any type"), a per-item
  `updatedAt` and `updatedBy`, so the app can show who ticked what ("A" next
  to the item ticked by Anna).
- Keying by product id lets the API change one item with a single `$set` on
  `items.<productId>`, so two people ticking different products at the same
  time never overwrite each other. Product ids must not contain `.` or
  start with `$` (the validator already limits them).
- `version` goes up by one on every change; the app uses it to ask "anything
  new?" cheaply (section 7.4).
- An item whose product no longer exists, or whose `variantId` the product
  no longer has, is ignored when shown and dropped on the next write, as the
  app does today.
- Later, `kind: "sent"` documents can keep the history of sent lists (with
  names copied in at send time), without changing this shape.

### 4.6 Linking accounts

Linking moves a user into another user's household:

1. Anna opens "Share my list" and gets a sharing link (valid 48 hours, not
   the same as her personal link), which she sends to Marc by WhatsApp.
2. Marc opens the sharing link on a device where he is logged in. The app
   says what will happen: "You will share Anna's checklist and current
   list. Products you created will be added to it." Marc confirms.
3. The suggested products Marc's household created move to Anna's household
   and join its checklist, his ticked items are added to the shared current
   list, and his old household is deleted. The rest of his checklist is not
   carried over: the shared checklist is the one Anna's household already
   had.

Any member can then add or remove products for everyone, so the checklist
is the household's, not one person's.

**Unlinking** ("Stop sharing"): the person leaves with a copy of the
household's checklist (the same references) in a new household of their
own, and an empty current list. Suggested (not yet reviewed) products in it
are copied as suggested products of the new household. The others keep
everything. A household whose
last member leaves is deleted.

Link codes live in their own small collection (section 4.8).

### 4.7 `sessions`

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

### 4.8 `linkCodes` (for linking accounts)

```json
{ "_id": "sha256 of the code", "householdId": "ObjectId",
  "createdBy": "ObjectId", "expiresAt": "date", "usedAt": null }
```

TTL index on `expiresAt`. (No invite or password-reset collections: the
personal link replaces both.)

### 4.9 Size check

A household's subset (about 60 references) and a 30-item list use well
under 20 KB. A shared catalogue of a few thousand products with three
languages and variants is a few MB. 30 people fit in the free 0.5 GB many
times over.

## 5. API

JSON over HTTPS, all under `api/v1/` on the same origin as the app. Every
route except `auth/*` and `health` needs a valid session cookie. Errors
look like `{ "error": "code", "message": "text" }` with a matching HTTP
status; the app translates `error` codes through the i18n files.

### 5.1 Auth and account

| Method and path | Body | Does |
|---|---|---|
| `POST auth/key` | `{ key }` | Checks the key from a personal link and sets the session cookie |
| `POST auth/logout` | | Deletes this device's session |
| `GET me` | | `{ displayName, role, prefs, devices }` (`devices`: sessions with "iPhone, last used today") |
| `PATCH me` | `{ prefs? }` | Saves languages, grouping, folded categories |
| `DELETE me/sessions/:id` | | Logs out another device |
| `GET me/export` | | Everything of this person as JSON (catalogue file + lists + prefs) |
| `DELETE me` | `{ confirm: true }` | Deletes the account; also deletes its household's data unless other linked members remain |

### 5.2 Catalogue and products

| Method and path | Body | Does |
|---|---|---|
| `GET catalogue` | | The household's checklist (its subset of the shared catalogue), in the catalogue file format, schema version 2 |
| `GET products/search` | `?q=llet` | Searches the shared catalogue (public products plus the household's suggested ones), in all three languages; marks which are already in the checklist |
| `GET products/new` | `?since=<date>` | Public products added since a date that the household does not have, for "new products – have a look" |
| `GET tags` | | The tag vocabulary, translated |
| `POST checklist/:productId` | | Adds an existing product to the household's checklist |
| `DELETE checklist/:productId` | | Removes it from the checklist (the product stays in the shared catalogue) |
| `POST checklist/choose` | `{ productIds }` | Sets the whole subset at once ("Choose your products") |
| `POST products` | `{ categoryId, name, variants? }` | Suggests a new product: creates it as a temporary product visible only to this household and adds it to the checklist; refuses with the match when a product with the same name exists |
| `PATCH products/:productId` | `{ name?, categoryId?, variants? }` | Edits a suggested product of this household (public products are edited by the admin only) |
| `POST catalogue/import` | `{ file, mode: "replace" \| "merge" }` | Imports a catalogue file: products whose id exists in the shared catalogue are added to the checklist; unknown ones become suggested products |

### 5.3 Lists

| Method and path | Body | Does |
|---|---|---|
| `GET list` | `?since=<version>` | The current list's items, with who changed each and when; answers `304 Not Modified` when nothing changed since that version |
| `PUT list/items/:productId` | `{ quantity, variantId, comment, updatedAt }` | Ticks or changes one item |
| `DELETE list/items/:productId` | `{ updatedAt }` | Unticks one item |
| `DELETE list/items` | | Empties the list (e.g. after shopping) |

Conflicts: each item write carries the `updatedAt` the device saw. The
server keeps the newer of the two (last change wins per item). That is
enough for a couple: two people rarely change the same product in the same
few seconds, and changes to different products never clash.

Saved lists (added 2026-12-15, SPEC.md 6.5), collection `savedLists`
(`{ _id, householdId, name, items, createdBy, createdAt, updatedBy,
updatedAt }`, index on `householdId`):

| Method and path | Body | Does |
|---|---|---|
| `GET saved-lists` | | The household's saved lists, by name |
| `POST saved-lists` | `{ name, items }` | Saves a list; the same name (ignoring case and accents) updates that one. `409 too_many` past 10 |
| `PATCH saved-lists/:id` | `{ name?, items? }` | Renames (`409 name_taken`) or replaces its items |
| `DELETE saved-lists/:id` | | Deletes it |

Loading a saved list has no route: the app ticks the items with the
per-item writes above, so it works offline like ticking by hand.

### 5.4 Linked accounts

| Method and path | Body | Does |
|---|---|---|
| `GET household` | | Members (names only) |
| `POST household/link-codes` | | Creates a link code valid 48 hours; returns a link `…/?link=<code>` |
| `POST household/join` | `{ linkCode }` | Joins that household (section 4.6) |
| `POST household/leave` | | Stops sharing; leaves with a copy of the products |

### 5.5 Admin (owner only)

| Method and path | Does |
|---|---|
| `POST admin/users` | `{ displayName }`: creates the account and its household; returns the personal link `…/#key=<key>` to send on WhatsApp |
| `GET admin/users` | Lists accounts (name, household, created, last seen, number of devices) |
| `POST admin/users/:id/new-link` | Makes a new personal link; the old link stops working and every device of that person is logged out |
| `DELETE admin/users/:id` | Deletes an account (as `DELETE me`) |
| `GET admin/products/review` | Suggested products waiting for review, with the household that made them |
| `PATCH admin/products/:id` | Edits any product: names, category, variants, tags, `starter`, `status: "public"` |
| `POST admin/products/:id/merge` | `{ intoId }`: folds a duplicate into another product, moving every household's reference and list item |
| `POST admin/tags` | Adds a tag with its translations |

### 5.6 Other

`GET health` returns `{ ok: true }` and checks the database connection
(used for monitoring and by the app to detect the backend).

## 6. Authentication: personal links

For the alpha there is no email and no password. Each member has a
**personal link** that works like a house key: whoever opens it is logged
in as that person. This keeps the alpha simple to build and to use, and
collects no email addresses. Email + password can be added later on top of
the same accounts (section 9).

### 6.1 How it works

1. The owner creates the account on the admin page ("Anna") and gets a link
   such as `https://llistacompra-alpha.<account>.workers.dev/#key=Xb3…`.
   The key is 32 random bytes (43 characters), so it cannot be guessed.
2. The owner sends the link to Anna by WhatsApp.
3. Anna opens it. The app reads the key from the part after `#` (which
   browsers never send to servers or put in logs), posts it to
   `auth/key`, and removes it from the address bar right away, so it does
   not stay in the history or get copied by accident.
4. The Worker finds the user by the key's SHA-256 hash and sets a session
   cookie: a different random 32-byte token, `HttpOnly; Secure;
   SameSite=Lax; Path=/`, valid one year and renewed on use. The database
   keeps only its hash.
5. From then on that browser stays logged in. Anna does not need the link
   again on that device.

The link keeps working, so Anna can open it on her laptop too. Each opening
creates a separate session, listed under "My devices" in the account menu,
where she can log out a device.

### 6.2 Changing phone, losing the link, a stolen phone

| Situation | What to do |
|---|---|
| New phone, or a second device | Open the same personal link on it (it is still in the WhatsApp chat). The account, checklist and list are all there |
| Cleared the browser data, or "Add to Home Screen" app not logged in | Same: open the link again, or paste it into the welcome screen's "Paste your personal link" field (the iPhone home-screen app keeps its own cookies, so it may need this once) |
| Link lost (WhatsApp chat deleted) | Ask the owner. The owner taps "New link" for that person and sends it. Nothing is lost: the data belongs to the account, not to the link |
| Phone lost or stolen, or the link was forwarded to someone else | The owner taps "New link". The old link stops working and **every** device of that person is logged out; the person opens the new link on their devices |
| The owner loses their own link | The `npm run new-admin-link` script in `server/` makes a new one (needs the database secret, so only the owner can run it) |

### 6.3 Protections

- **Only the owner creates accounts**: there is no sign-up page. The first
  admin account and its link are made with `npm run create-admin`.
- **Guessing limits**: keys cannot be guessed, but `auth/key` is still
  limited (for example 10 attempts a minute per IP, with Cloudflare's
  rate-limiting binding) so nobody can flood it.
- **CSRF**: `SameSite=Lax` plus a check that every non-GET request has
  `Content-Type: application/json` and an `Origin` header equal to the
  alpha address.
- **The weak point is the WhatsApp message**: anyone who can read it can log
  in as that person. That is acceptable for a shopping list among family
  and friends, and "New link" fixes it in one tap. The welcome screen says
  "Do not forward your personal link".
- Secrets (MongoDB connection string) live in Wrangler secrets, never in
  the repository, which is public.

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

- **Welcome screen** (no session yet): "Open your personal link to start",
  a "Paste your personal link" field, and "Continue without account"
  (guest).
- **Account menu**: name, my devices (log out one), export my data, delete
  my account, log out.
- **"Choose your products" on first use** (and later from the account
  menu): quick diet switches from the tags ("I am vegetarian", "vegan"),
  one switch per category ("I buy meat and fish"), then the starter
  products of the categories kept on, all ticked; untick what you never
  buy. Skippable: all starter products stay on.
- **Edit mode**: today's "delete" becomes "Remove from my list" (with
  undo). "Add product" searches the shared catalogue first and only then
  offers "Create new product". A "Browse all products" screen shows the
  public products not in the checklist, by category, with an "Add" button
  each, and a "New" badge on recently added ones.
- **Share my list** (account menu): shows who is linked, creates a link to
  send by WhatsApp, and "Stop sharing".
- **Who ticked it**: in a shared list, a small initial next to items ticked
  by someone else on another device ("A" for Anna). Only when the household
  has more than one member.
- **Admin page** (owner only): add a person (gives their personal link,
  with a "Share on WhatsApp" button), list people, "New link", delete; and
  the **catalogue**: review queue of suggested products (translate, tag,
  make public, merge duplicates), edit any product, manage tags.

### 7.3 First time on a device that already has data

If `localStorage` holds a catalogue or ticked items when someone opens
their personal link for the first time, the app offers: "Bring the products and list from this
device into your account?". Yes sends them to `catalogue/import` (replace)
and to the current list. The products in the saved catalogue become the
household's subset: known ids point to the shared catalogue, and
user-added products (`user-…` ids) become suggested products.
No leaves the account as it is. Either way, guest data stays on the device
until the person logs out.

### 7.4 Seeing what the other person ticked

The alpha does not need instant updates. While the app is open and visible,
it asks `GET list?since=<version>` every 30 seconds, and right away when the
page comes back to the screen (e.g. Marc unlocks his phone in the shop).
Most answers are an empty `304`, so this stays far below the free limits:
two people with the app open for an hour make about 240 requests. When
something changed, only the list is redrawn; a row being edited on this
device is not touched until the edit ends. Live updates (WebSocket) can come
after the alpha if 30 seconds feels slow.

## 8. Repository layout and deployment

```
llistacompra/
├── index.html, css/, js/, i18n/, data/   # web app (unchanged; also Pages)
├── server/                               # new: the Worker
│   ├── src/
│   │   ├── index.js        # routing: static files, api/v1/*
│   │   ├── routes/         # auth, me, catalogue, products, lists, admin
│   │   ├── auth/           # personal keys, sessions, rate limits
│   │   ├── db/             # one module per collection; indexes setup
│   │   └── validate.js     # request validation (reuses js/catalogue.js)
│   ├── scripts/            # create-admin, new-admin-link, setup-indexes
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
| 0. Decisions and accounts | Decisions done (section 11); Cloudflare and Atlas accounts (EU region); secrets set | The accounts exist and the secrets are set |
| 1. Skeleton | Worker serving the app at the alpha address; `health`; MongoDB connection; indexes script; test setup; deploy Action | The alpha address shows today's app, and `health` says the database is reachable |
| 2. Accounts | Personal links, `auth/key`, sessions, my devices, admin page (add person, new link), welcome screen, guest option, rate limits | The owner and one other person are logged in on their phones from their links; "New link" logs the old devices out |
| 3. Shared catalogue and own checklist | Seed script from `data/products.json` (plus first tags), households, `householdProducts`, `GET catalogue`, search, add / remove from checklist, create suggested products, "Choose your products", import from this device, prefs saved | A vegetarian test account sees no meat, on phone and laptop; a product created by one household is not visible to another |
| 3b. Catalogue admin | Review queue, make public, merge duplicates, edit products and tags, "new products" | A suggested product, once made public, can be found and added by another household |
| 4. Lists | Current list synced per item, offline queue, refresh every 30 seconds | Ticking on the phone shows on the laptop within 30 seconds |
| 5. Linked accounts | Link codes, join, leave, who-ticked initials | Two linked phones: one ticks at home, the other sees it in the shop |
| 6. Alpha release | Export / delete account, admin page, weekly backup, i18n review, check on iPhone and Android, short "how to join" note | 5 to 10 invited people use it for two weeks |

Rough size: phases 1 and 2 are the largest (about half the work); 3 and 4
reuse most of today's logic; 5 is small because the data already belongs to
households from phase 3.

After the alpha, in no fixed order: email + password login (if the group
grows beyond people the owner knows), live updates, history of sent lists,
custom domain, then the MCP / Claude part from
the earlier plan, added to the same Worker.

## 10. Privacy

- Data kept: a display name, the hash of the personal key, products,
  lists, settings, and for each device a short description ("iPhone").
  No email, no password, no analytics, no tracking.
- Atlas cluster in the EU. Cloudflare serves from its global network.
- Anyone can export their data and delete their account from the app.
- A short privacy note (a few lines, in three languages) on the welcome
  screen says what is stored and who can see it (the owner, as admin, and
  the people a person links their account with).

## 11. Owner decisions

Decided on 2026-12-06 and 2026-12-07:

| Topic | Decision |
|---|---|
| Default list | Each person's own set of products shown in the checklist (hide what you never buy) |
| Sharing | Linked accounts share one checklist and one current list |
| Stack | Cloudflare Worker + MongoDB Atlas M0 (EU) |
| Products | One shared catalogue in MongoDB (names, translations, variants, tags stored once); each household's checklist is a subset of it (section 4.3–4.4) |
| New products | Households suggest them: a suggested product is temporary and seen only by that household until the admin reviews it (makes it public, edits it or merges it into an existing one) |
| Who makes products public | Only the owner, as admin |
| Catalogue updates | Fixes to products a household already has (translations, variants, tags) reach it automatically; new public products are only offered, never added on their own |
| Accounts | No email or password in the alpha: the owner creates each account and sends a personal link (section 6) |
| Recovery | The owner makes a new personal link; the old one and its devices stop working |
| Guest mode | The public GitHub Pages app stays, without accounts |
| Dependencies | `mongodb` and `wrangler`, in `server/` only |
| Address | Free `…workers.dev` address for the alpha |

Nothing is open for the alpha. Left for later:

- **Health labels** (e.g. Nutri-Score): not in the alpha. The `tags`
  collection can take them later; brand-level data fits better on
  variants.

## 12. What was built, and what differs

Built (phases 1 to 5 and most of 6): the Worker (`server/`), every route of
section 5, the admin page (`admin.html`), and in the app the welcome screen,
the account card, "Choose your products", sharing links, who-ticked
initials, the offline queue and the 30-second refresh. `npm test` runs 61
tests, 31 of them through the API on an in-memory database that behaves
like MongoDB for the queries used. `npm run dev:local` in `server/` runs the
whole alpha locally without any account.

Differences from the plan above:

- **Ids**: users, households, lists and sessions use random UUID strings
  instead of `ObjectId`, so the same code runs on the in-memory database
  and Atlas. Products created by households are `p-<uuid>`.
- **Sharing link**: `…/#link=<code>` instead of `?link=`, so the code never
  reaches server logs (like the personal link). Codes work once.
- **Search and browse**: one route, `GET products?q=`, lists everything a
  household can add (with `inChecklist`, `isNew` and tags); `POST
  products/new/seen` marks the new products as looked at.
- **Adding a product** that exists in the shared catalogue with the same
  name (any language, accents ignored) adds the shared one instead of
  creating a copy; the admin merges near-duplicates ("Leche" vs "Milk
  (brick)").
- **Admin can put a new person straight into a household** (useful for
  couples), besides sharing links.
- **Bringing device data** into a shared household merges instead of
  replacing, so it does not undo the other members' choices.
- **Rate limit**: Cloudflare's rate-limiting binding (10 logins a minute per
  IP), with an in-memory fallback locally.
- **Database connection**: one per API request, closed after the response
  (Cloudflare's recommended pattern; about 0.3 s on the first request).

Not built yet: the weekly backup to R2, the GitHub Action that deploys the
`alpha` branch (deploy is `npm run deploy` by hand), live updates, and
editing variants from the app (the admin page can).
