/**
 * Data access shared by the API routes: households, products, lists and
 * accounts. Every function takes the database as its first parameter, so
 * routes and tests can pass the real driver or the in-memory one.
 *
 * Rule from the plan (section 4): household data is always looked up with
 * the `householdId` stored on the logged-in user, never with an id taken
 * from the request.
 * @module server/store
 */

import { buildHouseholdCatalogue } from "../../js/catalogue.js";
import { SUPPORTED_LANGUAGES } from "../../js/i18n.js";
import { lineKey, lineSuffix, productIdOfLine, rekeyLines } from "../../js/shopping-list.js";
import { COLLECTIONS } from "./db/indexes.js";
import { randomId, randomKey, sha256Hex } from "./crypto.js";
import { HttpError } from "./http.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../../js/catalogue.js").Product} Product */
/** @typedef {import("../../js/catalogue.js").Category} Category */
/** @typedef {import("../../js/i18n.js").Language} Language */
/** @typedef {Record<string, any>} Doc */

/**
 * The database: anything with the driver's `collection(name)` method.
 * @typedef {{ collection: (name: string) => any }} Db
 */

/**
 * Personal settings of a user (they stay personal in a shared household).
 * @typedef {object} Prefs
 * @property {Language | null} uiLanguage - Interface language.
 * @property {Language | null} listLanguage - List text language.
 * @property {boolean} groupByCategory - Category headings in the text.
 * @property {string[]} foldedCategories - Folded category ids.
 */

// Constants ------------------------------------------------------------------

/** Most people in one household (plan, 4.2). */
export const MAX_HOUSEHOLD_MEMBERS = 6;

/** Longest display name of a person or household. */
export const MAX_DISPLAY_NAME_LENGTH = 40;

/** @type {Readonly<Prefs>} */
export const DEFAULT_PREFS = Object.freeze({
  uiLanguage: null,
  listLanguage: null,
  groupByCategory: true,
  foldedCategories: [],
});

// Collections ----------------------------------------------------------------

/**
 * Shortcut to a collection.
 * @param {Db} db - Database.
 * @param {keyof typeof COLLECTIONS} name - Collection key.
 * @returns {any} The collection.
 */
export function col(db, name) {
  return db.collection(COLLECTIONS[name]);
}

// Product shapes -------------------------------------------------------------

/**
 * Turn a stored product into the app's catalogue format (SPEC.md 7.1), so
 * the app's pure functions work on it unchanged.
 * @param {Doc} doc - Stored product.
 * @returns {Product} Product in the catalogue format.
 */
export function toAppProduct(doc) {
  /** @type {Product} */
  const product = { id: doc._id, categoryId: doc.categoryId, name: doc.name };
  if (doc.createdIn) {
    product.createdIn = doc.createdIn;
  }
  if (Array.isArray(doc.variants) && doc.variants.length > 0) {
    product.variants = doc.variants.map((/** @type {Doc} */ variant) => ({
      id: variant.id,
      name: variant.name,
    }));
  }
  return product;
}

/**
 * Turn a stored category into the catalogue format.
 * @param {Doc} doc - Stored category.
 * @returns {Category} Category.
 */
export function toAppCategory(doc) {
  return { id: doc._id, name: doc.name };
}

/**
 * Check a product id is safe as a key of `lists.items` (MongoDB field
 * names must not contain "." or start with "$").
 * @param {unknown} id - Untrusted id.
 * @returns {id is string} True when safe.
 */
export function isSafeProductId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 80 && !id.includes(".") && !id.startsWith("$");
}

/**
 * Check the key of a list line (a product id, or product and variant ids)
 * the same way. It can be longer: it holds two ids.
 * @param {unknown} key - Untrusted key.
 * @returns {key is string} True when safe.
 */
export function isSafeLineKey(key) {
  return typeof key === "string" && isSafeProductId(productIdOfLine(key)) && key.length <= 200 && !key.includes(".");
}

// Catalogue ------------------------------------------------------------------

/**
 * All categories, in display order.
 * @param {Db} db - Database.
 * @returns {Promise<Category[]>} Categories.
 */
export async function loadCategories(db) {
  const docs = await col(db, "categories").find({}, { sort: { position: 1 } }).toArray();
  return docs.map(toAppCategory);
}

/**
 * Filter for the products a household can see: public ones plus its own
 * suggested (not yet reviewed) ones.
 * @param {string} householdId - Household id.
 * @returns {Doc} MongoDB filter.
 */
export function visibleProductsFilter(householdId) {
  return {
    $or: [{ status: "public" }, { status: "suggested", createdByHousehold: householdId }],
  };
}

/**
 * Stored products a household can see, in catalogue order.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @returns {Promise<Doc[]>} Product documents.
 */
export async function loadVisibleProducts(db, householdId) {
  return col(db, "products")
    .find(visibleProductsFilter(householdId), { sort: { position: 1, createdAt: 1 } })
    .toArray();
}

/**
 * One product, if the household can see it.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @param {string} productId - Product id.
 * @returns {Promise<Doc | null>} The product, or null.
 */
export async function findVisibleProduct(db, householdId, productId) {
  return col(db, "products").findOne({ _id: productId, ...visibleProductsFilter(householdId) });
}

/**
 * Ids of the products in a household's checklist.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @returns {Promise<Set<string>>} Product ids.
 */
export async function loadChecklistIds(db, householdId) {
  const refs = await col(db, "householdProducts").find({ householdId }).toArray();
  return new Set(refs.map((/** @type {Doc} */ ref) => ref.productId));
}

/**
 * Add products to a household's checklist (ids already there are skipped).
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @param {Iterable<string>} productIds - Products to add.
 * @param {string | null} userId - Who added them.
 * @param {Date} now - Current time.
 * @returns {Promise<void>}
 */
export async function addToChecklist(db, householdId, productIds, userId, now) {
  const existing = await loadChecklistIds(db, householdId);
  const docs = [...new Set(productIds)]
    .filter((productId) => !existing.has(productId))
    .map((productId) => ({ _id: randomId(), householdId, productId, addedBy: userId, addedAt: now }));
  if (docs.length > 0) {
    await col(db, "householdProducts").insertMany(docs);
  }
}

/**
 * A household's checklist in the catalogue file format (plan, 4.4).
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @returns {Promise<import("../../js/catalogue.js").Catalogue>} Catalogue.
 */
export async function loadHouseholdCatalogue(db, householdId) {
  const [categories, products, productIds] = await Promise.all([
    loadCategories(db),
    loadVisibleProducts(db, householdId),
    loadChecklistIds(db, householdId),
  ]);
  return buildHouseholdCatalogue({ categories, products: products.map(toAppProduct), productIds });
}

// Lists ----------------------------------------------------------------------

/**
 * The household's current list, created empty when missing.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @param {Date} now - Current time.
 * @returns {Promise<Doc>} The list document.
 */
export async function loadCurrentList(db, householdId, now) {
  const filter = { householdId, kind: "current" };
  const list = await col(db, "lists").findOne(filter);
  if (list) {
    return moveLinesToTheirKeys(db, list, now);
  }
  await col(db, "lists").updateOne(
    filter,
    { $setOnInsert: { _id: randomId(), items: {}, version: 0, updatedAt: now } },
    { upsert: true },
  );
  return col(db, "lists").findOne(filter);
}

/**
 * Lists written before a product could have several lines keep a chosen
 * variant under the product id alone. Move those lines to their own key
 * the first time the list is used, so later changes find them there.
 * @param {Db} db - Database.
 * @param {Doc} list - List document.
 * @param {Date} now - Current time.
 * @returns {Promise<Doc>} The list, up to date.
 */
async function moveLinesToTheirKeys(db, list, now) {
  const items = list.items ?? {};
  // "Unticked" markers have no variant: they stay under the key they are for.
  const active = Object.entries(items).filter(([, item]) => !item.removed);
  const oldKeys = active.filter(([key, item]) => lineKey(productIdOfLine(key), item.variantId ?? "", lineSuffix(key)) !== key).map(([key]) => key);
  if (oldKeys.length === 0) {
    return list;
  }
  /** @type {Doc} */
  const update = { $unset: {}, $set: { updatedAt: now }, $inc: { version: 1 } };
  for (const key of oldKeys) {
    const newKey = lineKey(productIdOfLine(key), items[key].variantId, lineSuffix(key));
    update.$unset[`items.${key}`] = "";
    if (!(newKey in items)) {
      update.$set[`items.${newKey}`] = items[key];
    }
  }
  // Only if nobody changed the list meanwhile; the next read tries again.
  await col(db, "lists").updateOne({ _id: list._id, version: list.version }, update);
  return col(db, "lists").findOne({ _id: list._id });
}

/**
 * Ticked items of a list, without the "unticked" markers.
 * @param {Doc} list - List document.
 * @returns {Record<string, Doc>} Items by line key.
 */
export function activeItems(list) {
  return rekeyLines(Object.fromEntries(
    Object.entries(list.items ?? {}).filter(([, item]) => !item.removed),
  ));
}

// Households -----------------------------------------------------------------

/**
 * Create a household with one member, its starter checklist (or a given
 * one) and an empty current list.
 * @param {Db} db - Database.
 * @param {object} options - Household details.
 * @param {string} options.userId - First member.
 * @param {string} options.name - Household name.
 * @param {Iterable<string> | null} options.productIds - Checklist to start
 *   with; null means the starter products.
 * @param {Date} options.now - Current time.
 * @returns {Promise<string>} The new household id.
 */
export async function createHousehold(db, { userId, name, productIds, now }) {
  const householdId = randomId();
  await col(db, "households").insertOne({
    _id: householdId,
    name,
    memberIds: [userId],
    productsSeenAt: now,
    createdAt: now,
  });
  const ids = productIds ?? (await col(db, "products").find({ status: "public", starter: true }).toArray())
    .map((/** @type {Doc} */ product) => product._id);
  await addToChecklist(db, householdId, ids, userId, now);
  await loadCurrentList(db, householdId, now);
  return householdId;
}

/**
 * Delete a household and everything that only belongs to it: checklist,
 * lists, link codes and its suggested products.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @returns {Promise<void>}
 */
export async function deleteHouseholdData(db, householdId) {
  await col(db, "householdProducts").deleteMany({ householdId });
  await col(db, "lists").deleteMany({ householdId });
  await col(db, "savedLists").deleteMany({ householdId });
  await col(db, "linkCodes").deleteMany({ householdId });
  await col(db, "invites").deleteMany({ householdId });
  await col(db, "products").deleteMany({ status: "suggested", createdByHousehold: householdId });
  await col(db, "households").deleteOne({ _id: householdId });
}

/**
 * Members of a household, for display.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @returns {Promise<{ id: string, displayName: string }[]>} Members.
 */
export async function loadMembers(db, householdId) {
  const users = await col(db, "users").find({ householdId }, { sort: { createdAt: 1 } }).toArray();
  return users.map((/** @type {Doc} */ user) => ({ id: user._id, displayName: user.displayName }));
}

// Accounts -------------------------------------------------------------------

/**
 * Clean a display name typed by the owner.
 * @param {unknown} value - Untrusted name.
 * @returns {string} Trimmed name.
 * @throws {HttpError} 400 when empty or not a string.
 */
export function cleanDisplayName(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, "name_required", "A name is required");
  }
  return value.trim().slice(0, MAX_DISPLAY_NAME_LENGTH);
}

/**
 * The personal link of a key: the key goes after `#`, which browsers never
 * send to the server or write in its logs (plan, 6.1).
 * @param {string} origin - Alpha address, e.g. `https://….workers.dev`.
 * @param {string} key - Personal key.
 * @returns {string} The link.
 */
export function personalLink(origin, key) {
  return `${origin}/#key=${key}`;
}

/**
 * Create an account with its own household (or in an existing one) and
 * return its personal link.
 * @param {Db} db - Database.
 * @param {object} options - Account details.
 * @param {string} options.displayName - Name, e.g. "Anna".
 * @param {"member" | "admin"} options.role - Role.
 * @param {string | null} options.householdId - Existing household to join,
 *   or null for a new one.
 * @param {string} options.origin - Alpha address, for the link.
 * @param {Date} options.now - Current time.
 * @param {Record<string, any>} [options.extra] - More fields for the user
 *   document, e.g. those of a guest account.
 * @returns {Promise<{ userId: string, householdId: string, link: string, key: string }>}
 *   The new account (the key only so the caller can log in with it).
 * @throws {HttpError} 404 or 409 when the household is missing or full.
 */
export async function createAccount(db, { displayName, role, householdId, origin, now, extra = {} }) {
  const name = cleanDisplayName(displayName);
  const userId = randomId();
  const key = randomKey();

  let targetHouseholdId = householdId;
  if (targetHouseholdId) {
    const household = await col(db, "households").findOne({ _id: targetHouseholdId });
    if (!household) {
      throw new HttpError(404, "not_found", "Household not found");
    }
    if (household.memberIds.length >= MAX_HOUSEHOLD_MEMBERS) {
      throw new HttpError(409, "household_full", "The household is full");
    }
    await col(db, "households").updateOne({ _id: targetHouseholdId }, { $addToSet: { memberIds: userId } });
  } else {
    targetHouseholdId = await createHousehold(db, { userId, name, productIds: null, now });
  }

  await col(db, "users").insertOne({
    _id: userId,
    displayName: name,
    accessKey: { hash: await sha256Hex(key), createdAt: now },
    role,
    householdId: targetHouseholdId,
    prefs: { ...DEFAULT_PREFS },
    createdAt: now,
    lastSeenAt: null,
    ...extra,
  });
  return { userId, householdId: targetHouseholdId, link: personalLink(origin, key), key };
}

/**
 * Give a user a new personal link: the old link stops working and every
 * device of that person is logged out (plan, 6.2).
 * @param {Db} db - Database.
 * @param {string} userId - User id.
 * @param {string} origin - Alpha address, for the link.
 * @param {Date} now - Current time.
 * @returns {Promise<string>} The new link.
 * @throws {HttpError} 404 when the user does not exist.
 */
export async function renewAccessKey(db, userId, origin, now) {
  const key = randomKey();
  const result = await col(db, "users").updateOne(
    { _id: userId },
    { $set: { accessKey: { hash: await sha256Hex(key), createdAt: now } } },
  );
  if (result.matchedCount === 0) {
    throw new HttpError(404, "not_found", "User not found");
  }
  await col(db, "sessions").deleteMany({ userId });
  return personalLink(origin, key);
}

/**
 * Delete an account; its household's data goes too when nobody else is
 * left in it.
 * @param {Db} db - Database.
 * @param {string} userId - User id.
 * @returns {Promise<void>}
 * @throws {HttpError} 404 when the user does not exist.
 */
export async function deleteAccount(db, userId) {
  const user = await col(db, "users").findOne({ _id: userId });
  if (!user) {
    throw new HttpError(404, "not_found", "User not found");
  }
  await col(db, "sessions").deleteMany({ userId });
  await col(db, "users").deleteOne({ _id: userId });
  await removeFromHousehold(db, user.householdId, userId);
}

/**
 * Take a user out of a household, deleting the household when it becomes
 * empty.
 * @param {Db} db - Database.
 * @param {string} householdId - Household id.
 * @param {string} userId - User id.
 * @returns {Promise<void>}
 */
export async function removeFromHousehold(db, householdId, userId) {
  await col(db, "households").updateOne({ _id: householdId }, { $pull: { memberIds: userId } });
  const household = await col(db, "households").findOne({ _id: householdId });
  if (household && household.memberIds.length === 0) {
    await deleteHouseholdData(db, householdId);
  }
}

// Preferences ----------------------------------------------------------------

/**
 * Validate a partial preferences update and merge it into the current
 * preferences.
 * @param {Prefs} current - Stored preferences.
 * @param {unknown} raw - Untrusted update.
 * @returns {Prefs} New preferences.
 * @throws {HttpError} 400 for invalid values.
 */
export function mergePrefs(current, raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new HttpError(400, "bad_prefs", "prefs must be an object");
  }
  const update = /** @type {Record<string, unknown>} */ (raw);
  /** @type {Prefs} */
  const prefs = { ...DEFAULT_PREFS, ...current };
  const isLanguage = (/** @type {unknown} */ value) =>
    SUPPORTED_LANGUAGES.includes(/** @type {Language} */ (value));

  if ("uiLanguage" in update) {
    if (!isLanguage(update.uiLanguage)) throw new HttpError(400, "bad_prefs", "Bad uiLanguage");
    prefs.uiLanguage = /** @type {Language} */ (update.uiLanguage);
  }
  if ("listLanguage" in update) {
    if (update.listLanguage !== null && !isLanguage(update.listLanguage)) {
      throw new HttpError(400, "bad_prefs", "Bad listLanguage");
    }
    prefs.listLanguage = /** @type {Language | null} */ (update.listLanguage);
  }
  if ("groupByCategory" in update) {
    if (typeof update.groupByCategory !== "boolean") throw new HttpError(400, "bad_prefs", "Bad groupByCategory");
    prefs.groupByCategory = update.groupByCategory;
  }
  if ("foldedCategories" in update) {
    const folded = update.foldedCategories;
    if (!Array.isArray(folded) || folded.length > 100 || !folded.every((id) => typeof id === "string")) {
      throw new HttpError(400, "bad_prefs", "Bad foldedCategories");
    }
    prefs.foldedCategories = folded.map((id) => id.slice(0, 80));
  }
  return prefs;
}
