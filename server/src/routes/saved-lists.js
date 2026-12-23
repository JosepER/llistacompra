/**
 * Saved lists of the household: named sets of items, such as "Weekly
 * basics", that load into the current list in one tap (SPEC.md, 6.5).
 *
 * Loading happens in the app: it ticks the items with the same per-item
 * writes as ticking by hand, so loading works offline and syncs like any
 * other change. The server only keeps the lists.
 * @module server/routes/saved-lists
 */

import { randomId } from "../crypto.js";
import { HttpError } from "../http.js";
import { col, isSafeLineKey } from "../store.js";
import { currentUser } from "./me.js";
import {
  cleanSavedListName,
  findSavedListByName,
  MAX_SAVED_LISTS,
  sanitizeSavedListItems,
  savedListNameKey,
  sortSavedLists,
} from "../../../js/saved-lists.js";
import { lineKey, lineSuffix, productIdOfLine } from "../../../js/shopping-list.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {import("../../../js/saved-lists.js").SavedList} SavedList */
/** @typedef {import("../../../js/shopping-list.js").TickedItems} TickedItems */
/** @typedef {Record<string, any>} Doc */

// Helpers --------------------------------------------------------------------

/**
 * Items sent by the app, cleaned; ids that could not be MongoDB field names
 * are dropped.
 * @param {unknown} raw - Items from the request.
 * @returns {TickedItems} Valid items.
 */
function cleanItems(raw) {
  return Object.fromEntries(
    Object.entries(sanitizeSavedListItems(raw)).filter(([key]) => isSafeLineKey(key)),
  );
}

/**
 * A stored saved list as sent to the app.
 * @param {Doc} doc - Stored saved list.
 * @returns {SavedList} Saved list.
 */
export function toAppSavedList(doc) {
  return {
    id: doc._id,
    name: doc.name,
    items: sanitizeSavedListItems(doc.items),
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : String(doc.updatedAt ?? ""),
  };
}

/**
 * The household's saved lists, sorted by name.
 * @param {import("../store.js").Db} db - Database.
 * @param {string} householdId - Household id.
 * @returns {Promise<SavedList[]>} Saved lists.
 */
export async function loadSavedLists(db, householdId) {
  const docs = await col(db, "savedLists").find({ householdId }).toArray();
  return sortSavedLists(docs.map(toAppSavedList));
}

/**
 * Find one of the household's saved lists, or fail with 404.
 * @param {Context} ctx - Request context.
 * @returns {Promise<Doc>} Stored saved list.
 */
async function findOwnList(ctx) {
  const doc = await col(ctx.db, "savedLists").findOne({ _id: ctx.params.id, householdId: currentUser(ctx).householdId });
  if (!doc) {
    throw new HttpError(404, "not_found", "Saved list not found");
  }
  return doc;
}

// Handlers -------------------------------------------------------------------

/**
 * `GET saved-lists`: the household's saved lists.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ savedLists: SavedList[] }>} Saved lists.
 */
async function getSavedLists(ctx) {
  return { savedLists: await loadSavedLists(ctx.db, currentUser(ctx).householdId) };
}

/**
 * `POST saved-lists`: save items under a name. A list with the same name
 * (ignoring case and accents) is updated instead of doubled.
 * @param {Context} ctx - Request context; body `{ name, items }`.
 * @returns {Promise<object>} `{ saved, replaced, savedLists }`.
 */
async function createSavedList(ctx) {
  const user = currentUser(ctx);
  const name = cleanSavedListName(ctx.body.name);
  if (name === "") {
    throw new HttpError(400, "bad_request", "A saved list needs a name");
  }
  const items = cleanItems(ctx.body.items);
  const current = await loadSavedLists(ctx.db, user.householdId);
  const existing = findSavedListByName(current, name);
  if (existing) {
    await col(ctx.db, "savedLists").updateOne(
      { _id: existing.id, householdId: user.householdId },
      { $set: { name, items, updatedAt: ctx.now, updatedBy: user._id } },
    );
  } else {
    if (current.length >= MAX_SAVED_LISTS) {
      throw new HttpError(409, "too_many", `At most ${MAX_SAVED_LISTS} saved lists`);
    }
    await col(ctx.db, "savedLists").insertOne({
      _id: randomId(),
      householdId: user.householdId,
      name,
      items,
      createdBy: user._id,
      createdAt: ctx.now,
      updatedBy: user._id,
      updatedAt: ctx.now,
    });
  }
  const savedLists = await loadSavedLists(ctx.db, user.householdId);
  const saved = /** @type {SavedList} */ (findSavedListByName(savedLists, name));
  return { saved, replaced: existing !== null, savedLists };
}

/**
 * `PATCH saved-lists/:id`: rename it or replace its items.
 * @param {Context} ctx - Request context; body `{ name?, items? }`.
 * @returns {Promise<{ savedLists: SavedList[] }>} Saved lists.
 */
async function patchSavedList(ctx) {
  const user = currentUser(ctx);
  const doc = await findOwnList(ctx);
  /** @type {Doc} */
  const changes = { updatedAt: ctx.now, updatedBy: user._id };
  if (ctx.body.name !== undefined) {
    const name = cleanSavedListName(ctx.body.name);
    if (name === "") {
      throw new HttpError(400, "bad_request", "A saved list needs a name");
    }
    const clash = findSavedListByName(await loadSavedLists(ctx.db, user.householdId), name);
    if (clash && clash.id !== doc._id) {
      throw new HttpError(409, "name_taken", "Another saved list has that name");
    }
    changes.name = name;
  }
  if (ctx.body.items !== undefined) {
    changes.items = cleanItems(ctx.body.items);
  }
  await col(ctx.db, "savedLists").updateOne({ _id: doc._id, householdId: user.householdId }, { $set: changes });
  return { savedLists: await loadSavedLists(ctx.db, user.householdId) };
}

/**
 * `DELETE saved-lists/:id`: delete it.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ savedLists: SavedList[] }>} Saved lists left.
 */
async function deleteSavedList(ctx) {
  const user = currentUser(ctx);
  const doc = await findOwnList(ctx);
  await col(ctx.db, "savedLists").deleteOne({ _id: doc._id, householdId: user.householdId });
  return { savedLists: await loadSavedLists(ctx.db, user.householdId) };
}

// Households -----------------------------------------------------------------

/**
 * Give one household's saved lists to another, when someone alone joins
 * a shared household. A name the other household already uses gets the
 * person's name added: "Weekly (Marc)".
 * @param {import("../store.js").Db} db - Database.
 * @param {string} fromId - Household being left (and deleted).
 * @param {string} toId - Household joined.
 * @param {string} personName - Display name of the person joining.
 * @returns {Promise<void>}
 */
export async function moveSavedLists(db, fromId, toId, personName) {
  const theirs = await col(db, "savedLists").find({ householdId: fromId }).toArray();
  const taken = new Set((await loadSavedLists(db, toId)).map((list) => savedListNameKey(list.name)));
  for (const doc of theirs) {
    const name = taken.has(savedListNameKey(doc.name)) ? cleanSavedListName(`${doc.name} (${personName})`) : doc.name;
    await col(db, "savedLists").updateOne({ _id: doc._id }, { $set: { householdId: toId, name } });
    taken.add(savedListNameKey(name));
  }
}

/**
 * Give someone leaving a household a copy of its saved lists, as they get
 * a copy of its checklist.
 * @param {import("../store.js").Db} db - Database.
 * @param {string} fromId - Household left (keeps its lists).
 * @param {string} toId - The leaver's new household.
 * @param {Record<string, string>} idMap - Product ids that changed in the
 *   copy (suggested products are copied with new ids).
 * @param {Date} now - Current time.
 * @returns {Promise<void>}
 */
export async function copySavedLists(db, fromId, toId, idMap, now) {
  const docs = await col(db, "savedLists").find({ householdId: fromId }).toArray();
  for (const doc of docs) {
    const items = Object.fromEntries(
      Object.entries(sanitizeSavedListItems(doc.items)).map(([key, item]) => {
        const productId = productIdOfLine(key);
        return [lineKey(idMap[productId] ?? productId, item.variantId, lineSuffix(key)), item];
      }),
    );
    await col(db, "savedLists").insertOne({ ...doc, _id: randomId(), householdId: toId, items, createdAt: now, updatedAt: now });
  }
}

/** @type {Route[]} */
export const savedListRoutes = [
  { method: "GET", path: "saved-lists", access: "user", handler: getSavedLists },
  { method: "POST", path: "saved-lists", access: "user", handler: createSavedList },
  { method: "PATCH", path: "saved-lists/:id", access: "user", handler: patchSavedList },
  { method: "DELETE", path: "saved-lists/:id", access: "user", handler: deleteSavedList },
];
