/**
 * Copy the alpha's database into the pre-deployment's, so changes can be
 * tried on real data without touching the alpha (server/README.md,
 * "Pre-deployment"). Run by `npm run copy-alpha` (scripts/setup-db.js).
 * @module server/db/copy
 */

import { COLLECTIONS, ensureIndexes } from "./indexes.js";
import { DEFAULT_DB_NAME } from "./mongo.js";

// Copy -----------------------------------------------------------------------

/**
 * Collections emptied but not copied: logins belong to one address, and a
 * copied session would let a browser logged in on the alpha skip the
 * personal link on the pre-deployment (and the other way round).
 */
export const NOT_COPIED = Object.freeze([COLLECTIONS.sessions, COLLECTIONS.linkCodes, COLLECTIONS.invites]);

/**
 * Refuse a copy that would overwrite the alpha.
 * @param {string} sourceName - Database copied from.
 * @param {string} targetName - Database overwritten.
 * @returns {void}
 * @throws {Error} When the target is the alpha's database or the source.
 */
export function checkCopyTarget(sourceName, targetName) {
  if (!targetName || targetName === DEFAULT_DB_NAME || targetName === sourceName) {
    throw new Error(
      `Refusing to overwrite "${targetName || DEFAULT_DB_NAME}": set MONGODB_DB to the pre-deployment's database.`,
    );
  }
}

/**
 * Replace every collection of the target with the source's documents, then
 * create the indexes. Accounts, households, lists and the catalogue come
 * across with their ids, so the same personal links work on both.
 * @param {{ collection: (name: string) => any }} source - Alpha database.
 * @param {{ collection: (name: string) => any }} target - Pre-deployment
 *   database; its old contents are deleted.
 * @returns {Promise<Record<string, number>>} Documents copied per
 *   collection.
 */
export async function copyDatabase(source, target) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const name of Object.values(COLLECTIONS)) {
    await target.collection(name).deleteMany({});
    if (NOT_COPIED.includes(name)) {
      continue;
    }
    const docs = await source.collection(name).find({}).toArray();
    if (docs.length > 0) {
      await target.collection(name).insertMany(docs);
    }
    counts[name] = docs.length;
  }
  await ensureIndexes(target);
  return counts;
}
