/**
 * Linked accounts: sharing one checklist and one current list with other
 * people (plan, 4.6 and 5.4).
 * @module server/routes/household
 */

import { randomId, randomKey, sha256Hex } from "../crypto.js";
import { findSameLine, keyForItem, lineSuffix, productIdOfLine } from "../../../js/shopping-list.js";
import { HttpError } from "../http.js";
import { audit } from "../log.js";
import {
  activeItems,
  addToChecklist,
  col,
  createHousehold,
  deleteHouseholdData,
  loadChecklistIds,
  loadCurrentList,
  loadMembers,
  MAX_HOUSEHOLD_MEMBERS,
  removeFromHousehold,
} from "../store.js";
import { currentUser } from "./me.js";
import { copySavedLists, moveSavedLists } from "./saved-lists.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** Sharing links work for 48 hours (plan, 4.6). */
export const LINK_CODE_LIFETIME_MS = 48 * 60 * 60 * 1000;

// Handlers -------------------------------------------------------------------

/**
 * `GET household`: who shares the list.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ id, name, members }`.
 */
async function getHousehold(ctx) {
  const user = currentUser(ctx);
  const household = await col(ctx.db, "households").findOne({ _id: user.householdId });
  return { id: user.householdId, name: household?.name ?? "", members: await loadMembers(ctx.db, user.householdId) };
}

/**
 * `POST household/link-codes`: make a sharing link to send to someone who
 * should join this household. Like the personal link, the code goes after
 * `#` so it never reaches server logs.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ link, expiresAt }`.
 */
async function createLinkCode(ctx) {
  const user = currentUser(ctx);
  const code = randomKey();
  const expiresAt = new Date(ctx.now.getTime() + LINK_CODE_LIFETIME_MS);
  await col(ctx.db, "linkCodes").insertOne({
    _id: await sha256Hex(code),
    householdId: user.householdId,
    createdBy: user._id,
    expiresAt,
    usedAt: null,
  });
  return { link: `${ctx.origin}/#link=${code}`, expiresAt };
}

/**
 * `POST household/join`: join the household of a sharing link. The
 * products this person suggested join the shared checklist and their ticks
 * join the shared list; the rest of their old checklist is dropped
 * (plan, 4.6).
 * @param {Context} ctx - Request context; body `{ code }`.
 * @returns {Promise<object>} The joined household, as `GET household`.
 */
async function joinHousehold(ctx) {
  const user = currentUser(ctx);
  const code = typeof ctx.body.code === "string" ? ctx.body.code : "";
  const linkCode = code
    ? await col(ctx.db, "linkCodes").findOne({ _id: await sha256Hex(code), usedAt: null, expiresAt: { $gt: ctx.now } })
    : null;
  if (!linkCode) {
    throw new HttpError(404, "bad_link_code", "This sharing link is not valid any more");
  }
  const targetId = linkCode.householdId;
  const oldId = user.householdId;
  if (targetId === oldId) {
    throw new HttpError(409, "already_member", "You already share this list");
  }
  const target = await col(ctx.db, "households").findOne({ _id: targetId });
  if (!target) {
    throw new HttpError(404, "bad_link_code", "This sharing link is not valid any more");
  }
  if (target.memberIds.length >= MAX_HOUSEHOLD_MEMBERS) {
    throw new HttpError(409, "household_full", "This list is shared by too many people");
  }

  await col(ctx.db, "linkCodes").updateOne({ _id: linkCode._id }, { $set: { usedAt: ctx.now } });
  const oldHousehold = await col(ctx.db, "households").findOne({ _id: oldId });
  const isAlone = !oldHousehold || oldHousehold.memberIds.length <= 1;

  // Only someone alone in their household brings things along: otherwise
  // the products and list belong to the people who stay.
  if (isAlone) {
    const ownProducts = await col(ctx.db, "products").find({ status: "suggested", createdByHousehold: oldId }).toArray();
    const ownIds = ownProducts.map((/** @type {Doc} */ product) => product._id);
    if (ownIds.length > 0) {
      await col(ctx.db, "products").updateMany({ _id: { $in: ownIds } }, { $set: { createdByHousehold: targetId } });
      await addToChecklist(ctx.db, targetId, ownIds, user._id, ctx.now);
    }
    await mergeTicks(ctx, oldId, targetId);
    await moveSavedLists(ctx.db, oldId, targetId, user.displayName);
  }

  await col(ctx.db, "households").updateOne({ _id: targetId }, { $addToSet: { memberIds: user._id } });
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { householdId: targetId } });
  await audit(ctx.db, ctx.now, "household.join", { user: user._id, householdId: targetId });
  if (isAlone) {
    await deleteHouseholdData(ctx.db, oldId);
  } else {
    await removeFromHousehold(ctx.db, oldId, user._id);
  }
  ctx.user = { ...user, householdId: targetId };
  return getHousehold(ctx);
}

/**
 * Add the ticked items of one household's list to another's, for products
 * the other household has. A line it already has stays as it is.
 * @param {Context} ctx - Request context.
 * @param {string} fromId - Household leaving.
 * @param {string} toId - Household joined.
 * @returns {Promise<void>}
 */
async function mergeTicks(ctx, fromId, toId) {
  const fromList = await col(ctx.db, "lists").findOne({ householdId: fromId, kind: "current" });
  if (!fromList) {
    return;
  }
  const toList = await loadCurrentList(ctx.db, toId, ctx.now);
  const checklist = await loadChecklistIds(ctx.db, toId);
  const toItems = activeItems(toList);
  /** @type {Record<string, Doc>} */
  const additions = {};
  for (const [key, item] of Object.entries(activeItems(fromList))) {
    const productId = productIdOfLine(key);
    if (checklist.has(productId) && findSameLine(toItems, productId, item) === null) {
      const newKey = keyForItem(toItems, productId, item, lineSuffix(key));
      toItems[newKey] = item;
      additions[`items.${newKey}`] = item;
    }
  }
  if (Object.keys(additions).length > 0) {
    await col(ctx.db, "lists").updateOne(
      { _id: toList._id },
      { $set: { ...additions, updatedAt: ctx.now }, $inc: { version: 1 } },
    );
  }
}

/**
 * `POST household/leave`: stop sharing. The person leaves with a copy of
 * the checklist (suggested products are copied too) and an empty list;
 * the others keep everything (plan, 4.6).
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} The new household, as `GET household`.
 */
async function leaveHousehold(ctx) {
  const user = currentUser(ctx);
  const household = await col(ctx.db, "households").findOne({ _id: user.householdId });
  if (!household || household.memberIds.length <= 1) {
    throw new HttpError(409, "not_shared", "This list is not shared");
  }
  const checklistIds = await loadChecklistIds(ctx.db, household._id);
  const ownProducts = await col(ctx.db, "products")
    .find({ status: "suggested", createdByHousehold: household._id, _id: { $in: [...checklistIds] } })
    .toArray();
  const ownIds = new Set(ownProducts.map((/** @type {Doc} */ product) => product._id));
  const sharedIds = [...checklistIds].filter((id) => !ownIds.has(id));

  const newId = await createHousehold(ctx.db, { userId: user._id, name: user.displayName, productIds: sharedIds, now: ctx.now });
  // Suggestions are private to a household, so the leaver gets copies.
  const copies = ownProducts.map((/** @type {Doc} */ product) => ({
    ...product,
    _id: `p-${randomId()}`,
    createdByHousehold: newId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  }));
  if (copies.length > 0) {
    await col(ctx.db, "products").insertMany(copies);
    await addToChecklist(ctx.db, newId, copies.map((copy) => copy._id), user._id, ctx.now);
  }
  const idMap = Object.fromEntries(ownProducts.map((/** @type {Doc} */ product, index) => [product._id, copies[index]._id]));
  await copySavedLists(ctx.db, household._id, newId, idMap, ctx.now);

  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { householdId: newId } });
  await removeFromHousehold(ctx.db, household._id, user._id);
  await audit(ctx.db, ctx.now, "household.leave", { user: user._id, householdId: household._id });
  ctx.user = { ...user, householdId: newId };
  return getHousehold(ctx);
}

/** @type {Route[]} */
export const householdRoutes = [
  { method: "GET", path: "household", access: "user", handler: getHousehold },
  { method: "POST", path: "household/link-codes", access: "user", handler: createLinkCode },
  { method: "POST", path: "household/join", access: "user", handler: joinHousehold },
  { method: "POST", path: "household/leave", access: "user", handler: leaveHousehold },
];
