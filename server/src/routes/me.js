/**
 * The logged-in person: profile, preferences, devices, export and account
 * deletion (plan, 5.1).
 * @module server/routes/me
 */

import { HttpError, sessionCookie } from "../http.js";
import { audit } from "../log.js";
import { activeItems, col, deleteAccount, loadCurrentList, loadHouseholdCatalogue, loadMembers, mergePrefs } from "../store.js";
import { loadSavedLists } from "./saved-lists.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Helpers --------------------------------------------------------------------

/**
 * The logged-in user (routes with `access: "user"` always have one).
 * @param {Context} ctx - Request context.
 * @returns {Doc} User document.
 */
export function currentUser(ctx) {
  if (!ctx.user) {
    throw new HttpError(401, "not_logged_in", "No session");
  }
  return ctx.user;
}

/**
 * This person's devices (sessions), newest first.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object[]>} `{ id, device, createdAt, lastUsedAt,
 *   current }` per session.
 */
async function loadDevices(ctx) {
  const user = currentUser(ctx);
  const sessions = await col(ctx.db, "sessions")
    .find({ userId: user._id, expiresAt: { $gt: ctx.now } }, { sort: { lastUsedAt: -1 } })
    .toArray();
  return sessions.map((/** @type {Doc} */ session) => ({
    id: session.deviceId,
    device: session.userAgent,
    createdAt: session.createdAt,
    lastUsedAt: session.lastUsedAt,
    current: session._id === ctx.session?._id,
  }));
}

// Handlers -------------------------------------------------------------------

/**
 * `GET me`: who is logged in, their settings, household and devices.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} Profile.
 */
async function getMe(ctx) {
  const user = currentUser(ctx);
  const household = await col(ctx.db, "households").findOne({ _id: user.householdId });
  return {
    id: user._id,
    displayName: user.displayName,
    role: user.role,
    guest: Boolean(user.guest),
    needsName: Boolean(user.needsName),
    invitesLeft: user.invitesLeft ?? 0,
    prefs: user.prefs,
    household: {
      id: user.householdId,
      name: household?.name ?? "",
      members: await loadMembers(ctx.db, user.householdId),
    },
    devices: await loadDevices(ctx),
  };
}

/**
 * `PATCH me`: save languages, grouping and folded categories.
 * @param {Context} ctx - Request context; body `{ prefs }`.
 * @returns {Promise<{ prefs: object }>} Saved preferences.
 */
async function patchMe(ctx) {
  const user = currentUser(ctx);
  const prefs = mergePrefs(user.prefs, ctx.body.prefs);
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { prefs } });
  return { prefs };
}

/**
 * `DELETE me/sessions/:id`: log out one of this person's devices.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ ok: true }>} Done.
 */
async function deleteDevice(ctx) {
  const user = currentUser(ctx);
  const result = await col(ctx.db, "sessions").deleteOne({ userId: user._id, deviceId: ctx.params.id });
  if (result.deletedCount === 0) {
    throw new HttpError(404, "not_found", "Device not found");
  }
  return { ok: true };
}

/**
 * `GET me/export`: everything of this person, as one JSON file.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} Export.
 */
async function exportMe(ctx) {
  const user = currentUser(ctx);
  const list = await loadCurrentList(ctx.db, user.householdId, ctx.now);
  return {
    exportedAt: ctx.now.toISOString(),
    account: { displayName: user.displayName, createdAt: user.createdAt, prefs: user.prefs },
    household: { members: (await loadMembers(ctx.db, user.householdId)).map((member) => member.displayName) },
    catalogue: await loadHouseholdCatalogue(ctx.db, user.householdId),
    list: activeItems(list),
    savedLists: await loadSavedLists(ctx.db, user.householdId),
    // The person's own entries in the activity log (what, when, which
    // product), as the privacy note promises.
    activity: (await col(ctx.db, "auditLog").find({ user: user._id }, { sort: { at: -1 }, limit: 1000 }).toArray()).map(
      (/** @type {Record<string, any>} */ entry) => ({ at: entry.at, event: entry.event, productId: entry.productId ?? null }),
    ),
  };
}

/**
 * `DELETE me`: delete this account (and the household's data when nobody
 * else is in it).
 * @param {Context} ctx - Request context; body `{ confirm: true }`.
 * @returns {Promise<{ ok: true }>} Done.
 */
async function deleteMe(ctx) {
  if (ctx.body.confirm !== true) {
    throw new HttpError(400, "confirm_required", "Send { confirm: true }");
  }
  await deleteAccount(ctx.db, currentUser(ctx)._id);
  await audit(ctx.db, ctx.now, "account.delete", { user: currentUser(ctx)._id, targetUser: currentUser(ctx)._id });
  ctx.setCookies.push(sessionCookie(ctx.request, "", 0));
  return { ok: true };
}

/** @type {Route[]} */
export const meRoutes = [
  { method: "GET", path: "me", access: "user", handler: getMe },
  { method: "PATCH", path: "me", access: "user", handler: patchMe },
  { method: "DELETE", path: "me/sessions/:id", access: "user", handler: deleteDevice },
  { method: "GET", path: "me/export", access: "user", handler: exportMe },
  { method: "DELETE", path: "me", access: "user", handler: deleteMe },
];
