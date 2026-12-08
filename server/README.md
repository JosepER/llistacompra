# llistacompra alpha server

The backend of the alpha described in
[docs/ALPHA_BACKEND_PLAN.md](../docs/ALPHA_BACKEND_PLAN.md): one Cloudflare
Worker that serves the app's files and a JSON API under `/api/v1/`, with
MongoDB Atlas as the database. The public app on GitHub Pages does not use
any of this and keeps working without accounts.

## Try it on your computer (no accounts needed)

Needs Node 20 or newer. Nothing to install.

```sh
cd server
npm run dev:local
```

It starts the alpha on <http://localhost:8787> with an in-memory database
(emptied when you stop it) and prints three personal links: Josep (admin),
and Anna and Marc, who share one list. Open two of them in different
browsers, or one in a private window, to see ticks travel between them
(within 30 seconds, or at once when you switch back to the tab).

The admin page is at <http://localhost:8787/admin.html> once you have opened
Josep's link.

## Tests

From the repository root, `npm test` runs the app's tests and the server's
(API tests run against the in-memory database; no install needed).

## Setting up the real alpha (one time, about 30 minutes)

You need: a Cloudflare account, a MongoDB Atlas account, and Node 20+ on
your computer. Both accounts are free for this size.

### 1. MongoDB Atlas

1. Sign up at <https://www.mongodb.com/cloud/atlas/register>.
2. Create a cluster: choose **M0 (Free)**, provider AWS, region **Frankfurt
   (eu-central-1)** or another EU region. Any name works (e.g. the default
   `Cluster0`): the app keeps its data in a database called `llistacompra`
   inside it, created by `npm run setup-indexes`.
3. **Database Access** → Add a database user, e.g. `llistacompra-worker`,
   with a generated password and the role "Read and write to any
   database". Copy the password.
4. **Network Access** → Add IP address → `0.0.0.0/0` (allow from anywhere).
   Cloudflare Workers have no fixed IP address, so this is needed; the
   password protects the database.
5. **Connect** → Drivers → copy the connection string. It looks like
   `mongodb+srv://llistacompra-worker:<password>@llistacompra.xxxxx.mongodb.net/`.
   Put your password in place of `<password>`.

Keep this string secret: anyone with it can read and change the data.

### 2. Cloudflare

1. Sign up at <https://dash.cloudflare.com/sign-up>.
2. Workers & Pages → pick your free `workers.dev` subdomain when asked
   (e.g. `josep`). The subdomain is for the whole account; the Worker's name
   (`llistacompra-alpha`, in `wrangler.jsonc`) goes in front of it, so the
   alpha will live at `https://llistacompra-alpha.<subdomain>.workers.dev`.
3. Do **not** create an application in the dashboard: `npm run deploy`
   (step 3 below) creates the Worker.

### 3. Deploy

On your computer, in a clone of the repository:

```sh
cd server
npm install                      # mongodb and wrangler, only in server/
npx wrangler login               # opens the browser to allow access
npx wrangler secret put MONGODB_URI   # paste the connection string
npm run deploy
```

`deploy` prints the alpha's address. Opening it shows the welcome screen.

### 4. Database setup and your admin link

`setup-indexes` and `seed` only need `MONGODB_URI`, so they can run before
the Cloudflare steps; `create-admin` also needs `ALPHA_URL`, the address
that `npm run deploy` prints. Run these once, with the connection string and the address from step 3
(on Windows PowerShell use `$env:MONGODB_URI="..."` instead of `export`):

```sh
export MONGODB_URI='mongodb+srv://...'
export ALPHA_URL='https://llistacompra-alpha.<subdomain>.workers.dev'
npm run setup-indexes
npm run seed
npm run create-admin -- "Josep"
```

`create-admin` prints your personal link. Open it on your phone: you are
logged in, and the account card at the bottom has a link to the admin page,
where you add people and get their links to send on WhatsApp.

If you lose your own link: `npm run new-admin-link` (with the same two
variables) makes a new one and logs out your old devices.

### 5. Updating

- **App or server changes**: `npm run deploy` from `server/` publishes the
  current files. Production on GitHub Pages is not affected.
- **Default products** (`data/products.json`): `npm run seed` again. Names,
  categories and variants of existing products are updated for every
  household; tags, "starter" and products the admin published stay as
  they are.

### 6. Voice requests (optional)

Voice (SPEC.md section 17) needs two services:

- **Speech to text**: Workers AI, already set up by the `ai` binding in
  `wrangler.jsonc`. Nothing to sign up for; the free daily allowance
  covers about 200 minutes of audio.
- **Claude**: an Anthropic API key. A Claude.ai subscription (Pro or Max)
  does **not** include API use: the API is a separate account with its own
  prepaid credits.
  1. Sign up at <https://console.anthropic.com> (Claude Console). You can
     use the same email as Claude.ai, but billing is separate.
  2. **Settings → Billing**: add a card and buy credits (the minimum,
     about $5, lasts a long time at alpha size).
  3. **Settings → Limits**: set a monthly spend limit, e.g. $10.
  4. **Settings → API keys → Create key**, name it `llistacompra-alpha`,
     and copy it (it is shown once).
  5. Store it as a Worker secret, from `server/`:
     `npx wrangler secret put ANTHROPIC_API_KEY` and paste it, or in the
     Cloudflare dashboard: Workers & Pages → llistacompra-alpha → Settings
     → Variables and secrets → Add → type Secret. Never put it in a file:
     the repository is public.
  6. If the deploy runs from GitHub Actions, also add it as a repository
     secret named `ANTHROPIC_API_KEY` so the deploy can pass it on.

Without the key, voice answers "Voice is not set up on the server yet".
The admin has voice straight away; switch it on for others on the admin
page. `VOICE_MODEL` in `wrangler.jsonc` chooses the Claude model and
`VOICE_ENABLED = "false"` (a variable) switches voice off.

Locally, `ANTHROPIC_API_KEY=... npm run dev:local` makes typed requests
work (real Claude calls, real cost); recordings need Workers AI, so only
`npm run dev` or the deployed alpha can transcribe them.

## Limits and costs

- Cloudflare free plan: 100,000 API requests a day (static files do not
  count). Two people with the app open for an hour make about 240.
- Atlas M0: 0.5 GB. A household uses a few KB.
- Atlas pauses a free cluster after 30 days without connections; using the
  app keeps it awake.
- Voice: about 2 to 4 cents per request with Claude Opus 5.5 (the
  Anthropic console shows the real figure); speech to text stays inside
  Workers AI's free allowance. Each person has 30 requests a day.
- No automatic backups on M0. Each person can export their data from the
  account card; a weekly backup job is planned for phase 6.

## Layout

| Path | What |
|---|---|
| `src/index.js` | Worker entry: static files, or the API with a database connection per request |
| `src/app.js` | API routing, sessions, error handling |
| `src/routes/` | `auth`, `me`, `catalogue` (checklist, search, suggestions, import), `list`, `household`, `admin`, `voice` |
| `src/voice/` | Whisper (speech to text) and Claude (what to change) clients |
| `src/store.js` | Shared data functions (households, accounts, checklists) |
| `src/db/` | `mongo.js` (Atlas), `memory.js` (in-memory, for tests and local), `indexes.js` |
| `src/seed.js`, `seed/tags.json` | Loading `data/products.json` and the first tags |
| `scripts/` | `dev-server.js` (local alpha), `setup-db.js` (indexes, seed, admin) |
| `test/` | API tests and in-memory database tests |
| `wrangler.jsonc` | Worker config (no secrets) |
