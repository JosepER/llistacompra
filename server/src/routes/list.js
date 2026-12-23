/**
 * The household's current list: ticks, quantities, variants and comments,
 * synced per item (plan, 4.5 and 5.3).
 *
 * Each write carries the time the device made the change. The server keeps
 * the newest change per item ("last change wins"), so two people ticking
 * different products never overwrite each other, and a change queued
 * offline does not undo a newer one when it arrives late. Unticking keeps a
 * small `removed` marker for the same reason. An item is one line of the
 * list: a product with a kind and a comment (`lineKey` in js/shopping-list.js).
 * @module server/routes/list
 */

import { findVariant } from "../../../js/catalogue.js";
import { clampQuantity, lineKey, lineSuffix, MAX_COMMENT_LENGTH, productIdOfLine } from "../../../js/shopping-list.js";
import { HttpError, json } from "../http.js";
import { activeItems, col, isSafeLineKey, loadCurrentList, toAppProduct } from "../store.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** Device clocks ahead of the server by more than this are not trusted. */
const MAX_CLOCK_AHEAD_MS = 60_000;

// Helpers --------------------------------------------------------------------

/**
 * The time a change was made on the device, clamped so a phone whose clock
 * runs ahead cannot win every conflict.
 * @param {unknown} raw - `updatedAt` from the request.
 * @param {Date} now - Server time.
 * @returns {Date} Time of the change.
 */
export function changeTime(raw, now) {
  const time = typeof raw === "string" ? new Date(raw) : null;
  if (!time || Number.isNaN(time.getTime()) || time.getTime() > now.getTime() + MAX_CLOCK_AHEAD_MS) {
    return now;
  }
  return time;
}

/**
 * The list as sent to the app.
 * @param {Doc} list - List document.
 * @returns {object} `{ version, items }`; items carry `updatedBy` so the
 *   app can show who ticked what.
 */
function toAppList(list) {
  return { version: list.version, items: activeItems(list) };
}

/**
 * Filter that only matches the list when the stored change to this item is
 * not newer than `time`, and the list was not emptied after it.
 * @param {string} householdId - Household id.
 * @param {string} key - Line key.
 * @param {Date} time - Time of the incoming change.
 * @returns {Doc} MongoDB filter.
 */
function olderThanFilter(householdId, key, time) {
  const field = `items.${key}`;
  return {
    householdId,
    kind: "current",
    $and: [
      { $or: [{ [field]: { $exists: false } }, { [`${field}.updatedAt`]: { $lte: time } }] },
      { $or: [{ clearedAt: { $exists: false } }, { clearedAt: { $lte: time } }] },
    ],
  };
}

/**
 * Write one item (or its "removed" marker) if the change is the newest.
 * @param {Context} ctx - Request context.
 * @param {string} key - Line key.
 * @param {Doc} item - Item to store.
 * @returns {Promise<object>} `{ applied, version, items }`.
 */
async function writeItem(ctx, key, item) {
  const user = currentUser(ctx);
  await loadCurrentList(ctx.db, user.householdId, ctx.now);
  const result = await col(ctx.db, "lists").updateOne(
    olderThanFilter(user.householdId, key, item.updatedAt),
    { $set: { [`items.${key}`]: item, updatedAt: ctx.now }, $inc: { version: 1 } },
  );
  const list = await loadCurrentList(ctx.db, user.householdId, ctx.now);
  return { applied: result.matchedCount === 1, ...toAppList(list) };
}

// Handlers -------------------------------------------------------------------

/**
 * `GET list?since=<version>`: the current list, or 304 when nothing changed
 * since that version (the app asks every 30 seconds, plan 7.4).
 * @param {Context} ctx - Request context.
 * @returns {Promise<Response | object>} `{ version, items }`.
 */
async function getList(ctx) {
  const list = await loadCurrentList(ctx.db, currentUser(ctx).householdId, ctx.now);
  const since = ctx.url.searchParams.get("since");
  if (since !== null && Number(since) === list.version) {
    return new Response(null, { status: 304, headers: { "cache-control": "no-store" } });
  }
  return toAppList(list);
}

/**
 * `PUT list/items/:key`: tick a product (or one kind of it) or change its
 * details. The variant in the body decides the line it is written to; when
 * that is not the one in the path (an app opened before lines had keys, or
 * a variant the product lost), the line in the path goes.
 * @param {Context} ctx - Request context; body `{ quantity, variantId,
 *   comment, updatedAt }`.
 * @returns {Promise<object>} `{ applied, version, items }`.
 */
async function putItem(ctx) {
  const user = currentUser(ctx);
  const { key } = ctx.params;
  if (!isSafeLineKey(key)) {
    throw new HttpError(400, "bad_request", "Invalid product id");
  }
  const productId = productIdOfLine(key);
  const inChecklist = await col(ctx.db, "householdProducts").findOne({ householdId: user.householdId, productId });
  const product = inChecklist ? await col(ctx.db, "products").findOne({ _id: productId }) : null;
  if (!product) {
    throw new HttpError(404, "not_found", "Product not in the checklist");
  }
  const variantId = typeof ctx.body.variantId === "string" ? ctx.body.variantId : "";
  const item = {
    quantity: clampQuantity(ctx.body.quantity),
    // A variant the product does not have (any more) means "Any type".
    variantId: findVariant(toAppProduct(product), variantId) ? variantId : "",
    comment: typeof ctx.body.comment === "string" ? ctx.body.comment.slice(0, MAX_COMMENT_LENGTH) : "",
    updatedAt: changeTime(ctx.body.updatedAt, ctx.now),
    updatedBy: user._id,
  };
  const ownKey = lineKey(productId, item.variantId, lineSuffix(key));
  if (ownKey !== key) {
    await writeItem(ctx, key, { removed: true, updatedAt: item.updatedAt, updatedBy: item.updatedBy });
  }
  return writeItem(ctx, ownKey, item);
}

/**
 * `DELETE list/items/:key`: untick a product, or one kind of it.
 * @param {Context} ctx - Request context; body `{ updatedAt }`.
 * @returns {Promise<object>} `{ applied, version, items }`.
 */
async function deleteItem(ctx) {
  const { key } = ctx.params;
  if (!isSafeLineKey(key)) {
    throw new HttpError(400, "bad_request", "Invalid product id");
  }
  return writeItem(ctx, key, {
    removed: true,
    updatedAt: changeTime(ctx.body.updatedAt, ctx.now),
    updatedBy: currentUser(ctx)._id,
  });
}

/**
 * `DELETE list/items`: empty the list (e.g. after shopping). Changes made
 * before this moment and sent later are ignored.
 * @param {Context} ctx - Request context.
 * @returns {Promise<Response>} `{ applied, version, items }`.
 */
async function clearList(ctx) {
  const user = currentUser(ctx);
  await loadCurrentList(ctx.db, user.householdId, ctx.now);
  await col(ctx.db, "lists").updateOne(
    { householdId: user.householdId, kind: "current" },
    { $set: { items: {}, clearedAt: ctx.now, updatedAt: ctx.now }, $inc: { version: 1 } },
  );
  const list = await loadCurrentList(ctx.db, user.householdId, ctx.now);
  return json({ applied: true, ...toAppList(list) });
}

/** @type {Route[]} */
export const listRoutes = [
  { method: "GET", path: "list", access: "user", handler: getList },
  { method: "DELETE", path: "list/items", access: "user", handler: clearList },
  { method: "PUT", path: "list/items/:key", access: "user", handler: putItem },
  { method: "DELETE", path: "list/items/:key", access: "user", handler: deleteItem },
];
