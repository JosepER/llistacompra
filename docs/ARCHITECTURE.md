# Technical architecture

How llistacompra is built and deployed, in Mermaid diagrams. GitHub and
most Markdown viewers draw them. For behaviour see [SPEC.md](../SPEC.md);
for the reasons behind the choices see
[ALPHA_BACKEND_PLAN.md](ALPHA_BACKEND_PLAN.md) and
[CATALOGUE_AGENTS_PLAN.md](CATALOGUE_AGENTS_PLAN.md). Words follow the
Terminology table in [AGENTS.md](../AGENTS.md).

## 1. Deployments

One repository, three places the app runs. The same static files are
served everywhere; only the alpha and the pre-deployment have the API and a
database behind them.

```mermaid
flowchart LR
  subgraph Dev ["GitHub: JosepER/llistacompra"]
    BR["Branch<br/>claude/* or other"]
    MAIN["main"]
    WF["Alpha workflow<br/>.github/workflows/alpha.yml<br/>test, guard, deploy,<br/>setup-indexes, seed,<br/>add-new-products, copy-alpha,<br/>voice-check"]
    BR -- "pull request, merge" --> MAIN
  end

  subgraph Pages ["GitHub Pages"]
    STATIC["Static pre-alpha deployment<br/>joseper.github.io/llistacompra<br/>no API, data in localStorage"]
  end

  subgraph CF ["Cloudflare (Workers)"]
    ALPHA["Worker llistacompra-alpha<br/>static files + api/v1"]
    PRE["Worker llistacompra-pre-deployment<br/>static files + api/v1"]
    AI["Workers AI<br/>Whisper large v3 turbo"]
    LOGS["Workers Logs<br/>(observability)"]
  end

  subgraph Atlas ["MongoDB Atlas M0, EU (Cluster0)"]
    DBA[("db llistacompra")]
    DBP[("db llistacompra-pre-deployment")]
  end

  ANT["Anthropic Messages API<br/>Claude Opus 5.5"]

  MAIN -- "every push" --> STATIC
  MAIN -- "push touching app or server/" --> WF
  WF -- "deploy (main only)" --> ALPHA
  WF -- "manual run, any branch" --> PRE
  WF -. "copy-alpha (no sessions)" .-> DBP

  ALPHA --> DBA
  PRE --> DBP
  ALPHA --> AI
  PRE --> AI
  ALPHA --> ANT
  PRE --> ANT
  ALPHA --> LOGS
  PRE --> LOGS
```

- Secrets (`MONGODB_URI`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
  optional `ANTHROPIC_API_KEY`) live in GitHub repository secrets and
  Worker secrets, never in the repository, which is public.
- The workflow writes the version tag into `js/build-info.js` just before
  each deploy. It never runs `create-admin` or `new-admin-link`, because
  workflow logs are public.
- Configuration: [server/wrangler.jsonc](../server/wrangler.jsonc). The
  pre-deployment is the wrangler environment `pre-deployment`, with its own
  rate-limit counter and database name.

## 2. Inside a Worker

Static files are served straight from Cloudflare's asset store; only
`/api/*` runs the Worker code. The browser app is the same code on every
deployment and decides at start whether it has an API.

```mermaid
flowchart TB
  subgraph Browser ["Browser (phone or laptop)"]
    direction TB
    MAINJS["js/main.js<br/>state and events"]
    RENDER["js/render*.js<br/>DOM only"]
    PURE["Pure logic<br/>catalogue.js, shopping-list.js,<br/>i18n.js, voice.js, curation.js,<br/>saved-lists.js"]
    API["js/api.js<br/>fetch api/v1, skipped on github.io"]
    SYNC["js/sync.js<br/>offline queue in localStorage,<br/>poll every 30 s"]
    LS[("localStorage<br/>guest state, queue")]
    MIC["voice-input.js<br/>microphone recording"]
    ADMIN["admin.html + js/admin.js<br/>admin only"]
    MAINJS --> RENDER
    MAINJS --> PURE
    MAINJS --> SYNC --> API
    MAINJS --> LS
    MAINJS --> MIC --> API
    ADMIN --> API
  end

  subgraph Worker ["Cloudflare Worker (server/src)"]
    direction TB
    IDX["index.js<br/>fetch handler"]
    ASSETS["ASSETS binding<br/>index.html, css, js, i18n, data"]
    APP["app.js<br/>router, sessions, errors"]
    RL["AUTH_LIMITER<br/>10 logins / min / IP"]
    ROUTES["routes/<br/>auth, me, catalogue, list,<br/>household, guests, saved-lists,<br/>admin, voice, curation, logs"]
    STORE["store.js, log.js, seed.js"]
    VOICE["voice/whisper.js<br/>voice/claude.js"]
    CUR["curation/<br/>promote, review, apply, prompt"]
    CL["claude.js<br/>Messages API, structured outputs"]
    DBMOD["db/mongo.js<br/>(db/memory.js in tests)"]
    IDX -- "/api/v1/*" --> APP
    IDX -- "everything else" --> ASSETS
    APP --> RL
    APP --> ROUTES
    ROUTES --> STORE --> DBMOD
    ROUTES --> VOICE
    ROUTES --> CUR
    VOICE --> CL
    CUR --> CL
  end

  API -- "HTTPS, session cookie" --> APP
  Browser -- "HTTPS" --> ASSETS
  DBMOD --> MDB[("MongoDB Atlas")]
  VOICE -- "AI binding" --> WAI["Workers AI Whisper"]
  CL --> ANT["api.anthropic.com"]
  ROUTES -. "imports the same pure logic" .-> PURE
```

- The Worker imports the browser's pure modules (for example
  `js/catalogue.js`, `js/voice.js`, `js/curation.js`), so validation,
  name matching and list text are the same on both sides.
- No runtime dependencies in the app. The server's only dependencies are
  `mongodb` and `wrangler` (`server/package.json`).

## 3. Data model (MongoDB collections)

Products and categories live once, in the shared **catalogue**. Everything
else belongs to a **household**. Index list:
[server/src/db/indexes.js](../server/src/db/indexes.js).

```mermaid
erDiagram
  households ||--|{ users : "has members"
  households ||--o{ householdProducts : "checklist"
  households ||--|| lists : "current list (kind current)"
  households ||--o{ savedLists : "saved lists"
  households ||--o{ linkCodes : "sharing links"
  households ||--o{ invites : "guest invite links"
  households ||--o{ products : "creates suggested"
  users ||--o{ sessions : "logged in on"
  categories ||--|{ products : "groups"
  products ||--o{ householdProducts : "picked by"
  products }o--o{ tags : "tagged"
  products }o--o{ catalogueProposals : "about"
  curationRuns ||--o{ catalogueProposals : "produces"
  products ||--o{ auditLog : "history"
  users ||--o{ voiceLogs : "spoke"

  users {
    ObjectId _id
    string name
    string role "admin, member or guest"
    ObjectId householdId
    string accessKey_hash "personal link, hash only"
  }
  households {
    ObjectId _id
    string name
  }
  products {
    string _id "e.g. carrots or p-uuid"
    string categoryId
    object name "en, ca, es"
    array variants
    array tags
    string status "public or suggested"
    ObjectId createdByHousehold
  }
  categories {
    string _id
    object name "en, ca, es"
  }
  tags {
    string _id
    string kind
    object name
  }
  householdProducts {
    ObjectId householdId
    string productId
  }
  lists {
    ObjectId householdId
    string kind "current"
    object items "productId~variantId: quantity, variant, comment"
  }
  savedLists {
    ObjectId householdId
    string name
    object items
  }
  sessions {
    ObjectId userId
    date expiresAt "TTL"
  }
  linkCodes {
    date expiresAt "TTL"
  }
  invites {
    date expiresAt "TTL"
  }
  catalogueProposals {
    string agent "promote or review"
    string kind
    array productIds
    string status "pending, applied, rejected, superseded"
    date decidedAt "TTL 1 year"
  }
  curationRuns {
    date startedAt "TTL 90 days"
  }
  auditLog {
    string event
    string productId
    date at "TTL 1 year"
  }
  errorLog {
    date at "TTL 30 days"
  }
  voiceLogs {
    string transcript
    object[] lines "what was suggested"
    object feedback "if reported as misunderstood"
    date at "TTL 14 days"
  }
  voiceDaily {
    string day
  }
  counters {
    string _id "e.g. guest"
    int value
  }
```

- Fields shown are the ones that join collections or explain them, not
  every field.
- `voiceDaily` keeps one small total a day for the monthly cost, after
  the voice entries themselves expire. `counters` gives the next
  `guest{n}` name.

## 4. Logging in

There are no passwords. A personal link carries a secret key in the URL
fragment, which the browser never sends to the server by itself.

```mermaid
sequenceDiagram
  actor P as Person
  participant B as Browser app
  participant W as Worker (auth routes)
  participant D as MongoDB

  P->>B: opens #35;key=... (personal link)
  B->>B: reads the key from the fragment, removes it from the address bar
  B->>W: POST api/v1/auth/key {key}
  W->>W: AUTH_LIMITER (10 a minute per IP)
  W->>D: find users by accessKey.hash
  D-->>W: user
  W->>D: insert sessions {userId, expiresAt}
  W-->>B: Set-Cookie session (HttpOnly)
  B->>W: GET api/v1/me (cookie)
  W-->>B: who is logged in, household
```

The admin's "New link" replaces the key hash and deletes the old
sessions. Guest invite links (`#invite=`) and sharing links (`#link=`) go
through the same routes with their own short-lived codes.

## 5. Voice and the catalogue agents

Both call outside AI services from the Worker only; the browser never
holds a key.

```mermaid
flowchart LR
  subgraph Voice ["Voice on the current list"]
    REC["Browser records audio"] --> WH["Workers AI Whisper<br/>speech to text"]
    WH --> INT["Claude interprets<br/>against checklist, then catalogue"]
    INT --> CHK["Code checks<br/>js/voice.js"]
    CHK --> SHEET["Person sees changes,<br/>taps Apply changes"]
    SHEET --> LIST[("lists")]
    WH -. "transcript, 14 days" .-> VL[("voiceLogs")]
  end

  subgraph Agents ["Catalogue agents (admin starts them)"]
    ADM["Admin page:<br/>Promote or Review"] --> RUN[("curationRuns")]
    RUN --> CLA["Claude Opus 5.5<br/>structured outputs"]
    CLA --> CHK2["Code checks<br/>js/curation.js"]
    CHK2 --> PROP[("catalogueProposals<br/>pending")]
    PROP --> DEC{"Admin approves?"}
    DEC -- "yes" --> APPLY["curation/apply.js<br/>publish, merge, rename"]
    APPLY --> PRODS[("products, categories, tags")]
    APPLY --> AUD[("auditLog")]
    DEC -- "no" --> REJ["rejected, kept 1 year"]
  end
```
