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

Without a computer, use the GitHub workflow instead (see "From GitHub,
without a laptop" below): add the three secrets, then run `deploy`.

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

- **App or server changes**: merging to `main` deploys them (see "From
  GitHub, without a laptop"); `npm run deploy` from `server/` does the same
  from a computer. Production on GitHub Pages is not affected.
- **Default products** (`data/products.json`): `npm run seed` again, or the
  `seed` task from GitHub. Names, categories and variants of existing
  products are updated for every household; tags, "starter" and products the admin published stay as
  they are.

## From GitHub, without a laptop

The workflow [.github/workflows/alpha.yml](../.github/workflows/alpha.yml)
does the deploy, the indexes and the seed on GitHub's machines:

- **Every push to `main`** that changes the app or the server runs the
  tests and then deploys the Worker. Merging a pull request counts.
- **By hand**: the "Run workflow" button, with a choice of `deploy`,
  `setup-indexes` or `seed`.

It never creates the admin account or a new admin link: the repository is
public, so the workflow's logs are public, and a personal link in a log
would let anyone in. Those two still run from a computer (or a GitHub
Codespace) as in step 4.

### One-time setup: three repository secrets

Secrets are stored encrypted by GitHub; workflows can use them, but nobody
can read them back, and GitHub hides them in the logs. The workflow also
hides the parts of the connection string (user, password, cluster name).

1. **Cloudflare API token.** In the Cloudflare dashboard: the person icon
   (top right) → **Profile** → **API Tokens** → **Create Token** → next to
   **Edit Cloudflare Workers**, **Use template**. Under *Account
   Resources* choose *Include* → your account; under *Zone Resources*
   leave *All zones*. **Continue to summary** → **Create Token**. Copy the
   token now: Cloudflare shows it only once.
2. **Cloudflare account ID.** Open **Workers & Pages**: the *Account ID* is
   in the right-hand column (on a phone, further down the page). It is
   also the long code right after `dash.cloudflare.com/` in the address
   bar.
3. **MongoDB connection string.** The same `mongodb+srv://...` string as
   in step 1 of the setup, with your password in it.
4. Open <https://github.com/JosepER/llistacompra/settings/secrets/actions/new>
   (in a browser; the GitHub app has no settings). Add three secrets, one
   at a time, with these exact names:

   | Name | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the token from 1 |
   | `CLOUDFLARE_ACCOUNT_ID` | the ID from 2 |
   | `MONGODB_URI` | the connection string from 3 |

   The path by hand: the repository → **Settings** → **Secrets and
   variables** → **Actions** → **New repository secret**.

The deploy also sends `MONGODB_URI` to the Worker each time, so there is no
need to run `wrangler secret put`: to change the connection string, update
the GitHub secret and deploy again.

### Running a task by hand

1. Open <https://github.com/JosepER/llistacompra/actions/workflows/alpha.yml>
   (or, in the GitHub app: the repository → **Actions** → **Alpha**).
2. **Run workflow** → choose the task → **Run workflow**.
3. The run appears in the list after a few seconds; a green tick means it
   worked. Tap it to see the steps.

The button only appears once the workflow file is on `main`.

| Task | When |
|---|---|
| `deploy` | Publish again without a code change, e.g. after changing a secret |
| `setup-indexes` | Once, or after an update that adds indexes; safe to run again |
| `add-new-products` | After adding products to `data/products.json`: adds only the ones the database lacks and changes nothing else, so edits made on the admin page stay; households get "New products to look at" |
| `seed` | After changing `data/products.json` (see step 5); safe to run again |
| `copy-alpha` | Pre-deployment only: replace its data with the alpha's (see "Pre-deployment") |
| `voice-check` | Before merging a change to voice: says about 20 phrases to the real Claude (about $0.15) and fails when a list does not end up as expected. Reads only the shared catalogue and changes nothing |

*Where* chooses the alpha or the pre-deployment (below); it starts on
`pre-deployment`, so choose `alpha` for the tasks above.

If a run fails at "Check the secrets", the message names the secret that is
missing.

## Pre-deployment

A second Worker, `llistacompra-pre-deployment`, with its own address
(`https://llistacompra-pre-deployment.<subdomain>.workers.dev`) and its own
database (`llistacompra-pre-deployment`) in the same Atlas cluster. Use it
to try a branch, such as an open pull request, before merging it into
`main` (which deploys the alpha). It needs **no new secrets or accounts**:
it uses the same three repository secrets (and the Claude key, when set).

The version tag at the top right says which one you are on: a quiet
"Alpha · v2026.12.12 · 39e7746" or a red "Pre-deployment · …".

**Try a branch** (from a phone too):

1. <https://github.com/JosepER/llistacompra/actions/workflows/alpha.yml> →
   **Run workflow**.
2. *Use workflow from*: the branch. *Where*: `pre-deployment`. *What to
   run*: `deploy`. **Run workflow**.
3. Open the pre-deployment address. The tag's commit is the branch's
   latest one.

**First time, and whenever you want fresh data**, run *What to run*:
`copy-alpha` with *Where*: `pre-deployment`. It replaces the
pre-deployment's data with a copy of the alpha's (accounts, households,
lists, catalogue), so **your usual personal link works there**: open it
and change the address from `llistacompra-alpha` to
`llistacompra-pre-deployment`, keeping the `#key=…` part. Logins are not
copied, so each address asks for the link once. Changes made on the
pre-deployment never reach the alpha.

Rules the workflow enforces:

- *Where* defaults to `pre-deployment`; the `alpha` choice only runs from
  `main` (any other branch fails at "Check the target").
- `copy-alpha` only writes into the pre-deployment (and the script refuses
  to overwrite the alpha's database even when run by hand).
- One branch at a time: the pre-deployment shows whatever was deployed
  last.
- A branch made before the pre-deployment existed has an older copy of
  the workflow; merge `main` into it first.

From a computer: `npx wrangler deploy --env pre-deployment`, and
`MONGODB_DB=llistacompra-pre-deployment npm run copy-alpha`.

## Claude key for voice suggestions

"Use voice" turns speech into text with Workers AI (no key). The next
step, suggested changes, uses Claude through the Claude API, which needs
its own account and key. A Claude.ai subscription (Pro or Max) does
**not** include API use: the API is billed separately, with prepaid
credits.

1. Go to <https://console.anthropic.com> and sign up (the same email as
   Claude.ai is fine; billing is separate).
2. **Billing**: add a card and buy credits. The minimum (about $5) lasts a
   long time at alpha size.
3. **Limits**: set a monthly spend limit, e.g. $10.
4. **API keys → Create key**, name it `llistacompra-alpha`, and copy it:
   it is shown only once.
5. On GitHub: the repository → **Settings → Secrets and variables →
   Actions → New repository secret**, name `ANTHROPIC_API_KEY`, paste the
   key. The deploy passes it to the Worker.
6. Deploy: Actions → Alpha → **Run workflow** → `deploy` (or merge any
   change to `main`).

Never paste the key in a file, an issue or a chat: the repository and its
logs are public. Without the key, "Use voice" still shows the text, with
"Suggestions are not set up on the server yet." `VOICE_MODEL` in
`wrangler.jsonc` chooses the model; `VOICE_ENABLED = "false"` (a Worker
variable) switches voice off.

The same key runs the **catalogue agents** ("Proposals from Claude" on
the admin page). `CURATION_MODEL` chooses their model,
`CURATION_MAX_RUNS_PER_DAY` caps the runs a day (10 by default) and
`CURATION_ENABLED = "false"` switches them off. They store proposals,
runs and an activity log in three new collections: after deploying, run
Actions → Alpha → **Run workflow** → `setup-indexes` once.

Locally, `ANTHROPIC_API_KEY=... npm run dev:local` lets
`POST voice/interpret` call Claude for real (real cost); recordings still
need Workers AI, so the app's "Use voice" only works fully on Cloudflare.

## Limits and costs

- Speech to text ("Use voice"): Whisper on Workers AI, through the `ai`
  binding in `wrangler.jsonc`. Nothing to sign up for and no key; the free
  daily allowance covers roughly 200 minutes of audio, and each person can
  send 30 recordings a day. It only works on Cloudflare (the local
  `npm run dev:local` server answers "not available").
- Suggestions after "Use voice": one Claude request each, about 2 to 4
  cents with Claude Opus 5.5; 30 per person per day. Needs the
  `ANTHROPIC_API_KEY` secret (below).

- Cloudflare free plan: 100,000 API requests a day (static files do not
  count). Two people with the app open for an hour make about 240.
- Atlas M0: 0.5 GB. A household uses a few KB.
- Atlas pauses a free cluster after 30 days without connections; using the
  app keeps it awake.
- No automatic backups on M0. Each person can export their data from the
  account card; a weekly backup job is planned for phase 6.

## Layout

| Path | What |
|---|---|
| `src/index.js` | Worker entry: static files, or the API with a database connection per request |
| `src/app.js` | API routing, sessions, error handling |
| `src/routes/` | `auth`, `me`, `catalogue` (checklist, search, suggestions, import), `list`, `household`, `admin`, `voice` (speech to text) |
| `src/voice/` | Whisper (Workers AI) and Claude (suggestions) clients |
| `src/store.js` | Shared data functions (households, accounts, checklists) |
| `src/db/` | `mongo.js` (Atlas), `memory.js` (in-memory, for tests and local), `indexes.js`, `copy.js` (alpha → pre-deployment) |
| `src/seed.js`, `seed/tags.json` | Loading `data/products.json` and the first tags |
| `scripts/` | `dev-server.js` (local alpha), `setup-db.js` (indexes, seed, admin), `ci-secrets.js` (secret check for the GitHub workflow), `build-info.js` (version tag, written before each deploy) |
| `test/` | API tests and in-memory database tests |
| `wrangler.jsonc` | Worker config (no secrets) |
