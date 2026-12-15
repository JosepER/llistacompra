/**
 * Collection names and the indexes the server relies on
 * (docs/ALPHA_BACKEND_PLAN.md, section 4). `npm run setup-indexes` creates
 * them in Atlas once; tests create them in the in-memory database so the
 * unique ones are enforced there too.
 * @module server/db/indexes
 */

// Collections ----------------------------------------------------------------

/** Names of the MongoDB collections. */
export const COLLECTIONS = Object.freeze({
  users: "users",
  households: "households",
  categories: "categories",
  products: "products",
  tags: "tags",
  householdProducts: "householdProducts",
  lists: "lists",
  savedLists: "savedLists",
  sessions: "sessions",
  linkCodes: "linkCodes",
  // Invite links of guest accounts: each makes a new account.
  invites: "invites",
  // Running numbers, e.g. the last "guest{n}" given.
  counters: "counters",
  // Catalogue agents (docs/CATALOGUE_AGENTS_PLAN.md, section 6).
  catalogueProposals: "catalogueProposals",
  curationRuns: "curationRuns",
  auditLog: "auditLog",
  // Logging (docs/NEXT_STAGES_PLAN.md, stage 6).
  errorLog: "errorLog",
  voiceLogs: "voiceLogs",
  voiceDaily: "voiceDaily",
});

const DAY_SECONDS = 24 * 60 * 60;

// Indexes --------------------------------------------------------------------

/**
 * One index to create.
 * @typedef {object} IndexSpec
 * @property {string} collection - Collection name.
 * @property {Record<string, 1 | -1>} keys - Indexed fields.
 * @property {{ unique?: boolean, expireAfterSeconds?: number }} options -
 *   Index options.
 */

/** @type {readonly IndexSpec[]} */
export const INDEXES = Object.freeze([
  { collection: COLLECTIONS.users, keys: { "accessKey.hash": 1 }, options: { unique: true } },
  { collection: COLLECTIONS.users, keys: { householdId: 1 }, options: {} },
  { collection: COLLECTIONS.householdProducts, keys: { householdId: 1, productId: 1 }, options: { unique: true } },
  { collection: COLLECTIONS.householdProducts, keys: { productId: 1 }, options: {} },
  { collection: COLLECTIONS.lists, keys: { householdId: 1, kind: 1 }, options: { unique: true } },
  { collection: COLLECTIONS.products, keys: { status: 1, createdByHousehold: 1 }, options: {} },
  { collection: COLLECTIONS.savedLists, keys: { householdId: 1 }, options: {} },
  // TTL indexes: MongoDB deletes the documents once `expiresAt` has passed.
  { collection: COLLECTIONS.sessions, keys: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  { collection: COLLECTIONS.sessions, keys: { userId: 1 }, options: {} },
  { collection: COLLECTIONS.linkCodes, keys: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  { collection: COLLECTIONS.invites, keys: { expiresAt: 1 }, options: { expireAfterSeconds: 0 } },
  { collection: COLLECTIONS.catalogueProposals, keys: { status: 1, createdAt: -1 }, options: {} },
  { collection: COLLECTIONS.catalogueProposals, keys: { productIds: 1, status: 1 }, options: {} },
  // Decided proposals are kept a year; pending ones have no `decidedAt`,
  // which a TTL index leaves alone.
  { collection: COLLECTIONS.catalogueProposals, keys: { decidedAt: 1 }, options: { expireAfterSeconds: 365 * DAY_SECONDS } },
  { collection: COLLECTIONS.curationRuns, keys: { startedAt: 1 }, options: { expireAfterSeconds: 90 * DAY_SECONDS } },
  { collection: COLLECTIONS.auditLog, keys: { at: 1 }, options: { expireAfterSeconds: 365 * DAY_SECONDS } },
  { collection: COLLECTIONS.auditLog, keys: { productId: 1, at: -1 }, options: {} },
  { collection: COLLECTIONS.auditLog, keys: { kind: 1, at: -1 }, options: {} },
  { collection: COLLECTIONS.auditLog, keys: { user: 1, at: -1 }, options: {} },
  { collection: COLLECTIONS.errorLog, keys: { at: 1 }, options: { expireAfterSeconds: 30 * DAY_SECONDS } },
  // Voice entries hold what was said: kept two weeks. Their daily totals
  // (voiceDaily, one tiny document a day) are kept for the monthly cost.
  { collection: COLLECTIONS.voiceLogs, keys: { at: 1 }, options: { expireAfterSeconds: 14 * DAY_SECONDS } },
]);

/**
 * Create every index (safe to run again: existing indexes are kept).
 * @param {{ collection: (name: string) => any }} db - Database.
 * @returns {Promise<void>}
 */
export async function ensureIndexes(db) {
  for (const index of INDEXES) {
    await db.collection(index.collection).createIndex(index.keys, index.options);
  }
}
