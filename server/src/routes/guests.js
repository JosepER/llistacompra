/**
 * Guest accounts and their invite links. The admin creates "guest1",
 * "guest2"… with one click; the guest types their own name on first open
 * and can invite one more person, who gets a new account in the same
 * household. Unlike a sharing link (`#link=`), an invite link (`#invite=`)
 * needs no account: it makes one.
 * @module server/routes/guests
 */

import { randomKey, sha256Hex } from "../crypto.js";
import { HttpError } from "../http.js";
import { cleanDisplayName, col, createAccount, MAX_HOUSEHOLD_MEMBERS } from "../store.js";
import { checkLoginRate, startSession } from "./auth.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** People a guest created by the admin may invite. */
export const GUEST_INVITES = 1;

/** Invite links work for 7 days: long enough to reach a busy friend. */
export const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

// Helpers --------------------------------------------------------------------

/**
 * Take the next guest number. A counter, rather than counting accounts, so
 * a deleted "guest2" is never handed out again to someone else.
 * @param {import("../store.js").Db} db - Database.
 * @returns {Promise<number>} Number for the next "guest{n}".
 */
export async function nextGuestNumber(db) {
  await col(db, "counters").updateOne({ _id: "guestNumber" }, { $inc: { value: 1 } }, { upsert: true });
  const counter = await col(db, "counters").findOne({ _id: "guestNumber" });
  return counter.value;
}

/**
 * Create a guest account named "guest{n}" until they type their name.
 * @param {Context} ctx - Request context.
 * @param {object} options - Account details.
 * @param {string | null} options.householdId - Household to join, or null
 *   for a new one.
 * @param {number} options.invitesLeft - People this guest may invite.
 * @param {string | null} options.invitedBy - Who invited them, if anyone.
 * @returns {Promise<{ userId: string, householdId: string, link: string, key: string, username: string }>}
 *   The new account.
 */
async function createGuest(ctx, { householdId, invitesLeft, invitedBy }) {
  const number = await nextGuestNumber(ctx.db);
  const username = `guest${number}`;
  const account = await createAccount(ctx.db, {
    displayName: username,
    role: "member",
    householdId,
    origin: ctx.origin,
    now: ctx.now,
    extra: { guest: true, guestNumber: number, username, needsName: true, invitesLeft, invitedBy },
  });
  return { ...account, username };
}

// Handlers -------------------------------------------------------------------

/**
 * `POST admin/guests`: create the next guest account, with its own
 * household and one invite, and return its personal link.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} 201-style `{ id, username, householdId, link }`.
 */
async function createGuestByAdmin(ctx) {
  const guest = await createGuest(ctx, { householdId: null, invitesLeft: GUEST_INVITES, invitedBy: null });
  return { id: guest.userId, username: guest.username, householdId: guest.householdId, link: guest.link };
}

/**
 * `POST guests/invite`: make this guest's invite link. Making a new one
 * replaces an unused older one, so only one is ever out there.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ link, expiresAt }`.
 */
async function createInvite(ctx) {
  const user = currentUser(ctx);
  if (!user.guest || !(user.invitesLeft > 0)) {
    throw new HttpError(403, "no_invites", "This account cannot invite anyone");
  }
  await col(ctx.db, "invites").deleteMany({ createdBy: user._id, usedAt: null });
  const code = randomKey();
  const expiresAt = new Date(ctx.now.getTime() + INVITE_LIFETIME_MS);
  await col(ctx.db, "invites").insertOne({
    _id: await sha256Hex(code),
    householdId: user.householdId,
    createdBy: user._id,
    createdAt: ctx.now,
    expiresAt,
    usedAt: null,
  });
  // After `#`, like personal links, so the code never reaches server logs.
  return { link: `${ctx.origin}/#invite=${code}`, expiresAt };
}

/**
 * `POST auth/invite`: open an invite link. Creates a guest account in the
 * inviter's household, logs this device in and returns the new personal
 * link, the only way back in from another device.
 * @param {Context} ctx - Request context; body `{ code }`.
 * @returns {Promise<object>} `{ displayName, link }`, with the session
 *   cookie.
 */
async function acceptInvite(ctx) {
  await checkLoginRate(ctx);
  const code = typeof ctx.body.code === "string" ? ctx.body.code : "";
  const invite = code.length >= 20 && code.length <= 100
    ? await col(ctx.db, "invites").findOne({ _id: await sha256Hex(code), usedAt: null, expiresAt: { $gt: ctx.now } })
    : null;
  const inviter = invite ? await col(ctx.db, "users").findOne({ _id: invite.createdBy }) : null;
  // The inviter may have been deleted, used their invite or moved since.
  if (!invite || !inviter || !(inviter.invitesLeft > 0) || inviter.householdId !== invite.householdId) {
    throw new HttpError(404, "bad_invite", "This invite link is not valid any more");
  }
  const household = await col(ctx.db, "households").findOne({ _id: invite.householdId });
  if (!household || household.memberIds.length >= MAX_HOUSEHOLD_MEMBERS) {
    throw new HttpError(409, "household_full", "This list is shared by too many people");
  }
  // Use the invite before creating the account, so the same link opened
  // twice at once cannot make two accounts.
  const used = await col(ctx.db, "invites").updateOne({ _id: invite._id, usedAt: null }, { $set: { usedAt: ctx.now } });
  if (used.modifiedCount === 0) {
    throw new HttpError(404, "bad_invite", "This invite link is not valid any more");
  }
  await col(ctx.db, "users").updateOne({ _id: inviter._id }, { $inc: { invitesLeft: -1 } });
  const guest = await createGuest(ctx, { householdId: invite.householdId, invitesLeft: 0, invitedBy: inviter._id });
  await col(ctx.db, "invites").updateOne({ _id: invite._id }, { $set: { usedBy: guest.userId } });
  const user = await col(ctx.db, "users").findOne({ _id: guest.userId });
  await startSession(ctx, user);
  return { displayName: user.displayName, link: guest.link };
}

/**
 * `POST me/name`: set the name others in the household see. A guest must
 * do this once before using the app.
 * @param {Context} ctx - Request context; body `{ displayName }`.
 * @returns {Promise<object>} `{ displayName }`.
 */
async function setName(ctx) {
  const user = currentUser(ctx);
  const displayName = cleanDisplayName(ctx.body.displayName);
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { displayName, needsName: false } });
  return { displayName };
}

/** @type {Route[]} */
export const guestRoutes = [
  { method: "POST", path: "admin/guests", access: "admin", handler: createGuestByAdmin },
  { method: "POST", path: "guests/invite", access: "user", handler: createInvite },
  { method: "POST", path: "auth/invite", access: "public", handler: acceptInvite },
  { method: "POST", path: "me/name", access: "user", handler: setName },
];
