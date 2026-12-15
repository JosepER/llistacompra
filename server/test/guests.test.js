/**
 * Tests of guest accounts and invite links: the admin creates "guest{n}",
 * the guest names themselves and invites one person into their household.
 * @module server/test/guests
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, createAlpha, createPerson } from "./helpers.js";
import { INVITE_LIFETIME_MS } from "../src/routes/guests.js";

// Helpers --------------------------------------------------------------------

/**
 * The code of an invite link.
 * @param {string} link - `…/#invite=…`.
 * @returns {string} The code.
 */
function inviteCode(link) {
  return new URL(link).hash.replace("#invite=", "");
}

/**
 * An alpha with an admin and one logged-in guest made by the admin.
 * @returns {Promise<{ alpha: any, admin: any, guest: Client, created: any }>}
 *   The setup.
 */
async function withGuest() {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const created = (await admin.client.call("POST", "admin/guests")).body;
  const guest = new Client(alpha);
  await guest.login(created.link);
  return { alpha, admin, guest, created };
}

// Tests ----------------------------------------------------------------------

test("the admin creates numbered guest accounts that must choose a name", async () => {
  const { admin, guest, created } = await withGuest();
  assert.equal(created.username, "guest1");
  assert.equal((await admin.client.call("POST", "admin/guests")).body.username, "guest2");

  const me = (await guest.call("GET", "me")).body;
  assert.equal(me.displayName, "guest1");
  assert.equal(me.guest, true);
  assert.equal(me.needsName, true);
  assert.equal(me.invitesLeft, 1);

  assert.equal((await guest.call("POST", "me/name", { displayName: "  " })).status, 400);
  assert.equal((await guest.call("POST", "me/name", { displayName: " Laia " })).body.displayName, "Laia");
  const named = (await guest.call("GET", "me")).body;
  assert.equal(named.displayName, "Laia");
  assert.equal(named.needsName, false);

  const users = (await admin.client.call("GET", "admin/users")).body.users;
  assert.equal(users.find((/** @type {any} */ user) => user.username === "guest1").displayName, "Laia");
});

test("a deleted guest's number is not given out again", async () => {
  const { admin, created } = await withGuest();
  await admin.client.call("DELETE", `admin/users/${created.id}`);
  assert.equal((await admin.client.call("POST", "admin/guests")).body.username, "guest2");
});

test("only the admin creates guests, and only guests invite", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  assert.equal((await anna.client.call("POST", "admin/guests")).status, 403);
  assert.equal((await anna.client.call("POST", "guests/invite")).status, 403);
});

test("an invite link makes a new account in the guest's household", async () => {
  const { admin, guest } = await withGuest();
  await guest.call("POST", "me/name", { displayName: "Laia" });
  const invite = await guest.call("POST", "guests/invite");
  assert.equal(invite.status, 200);
  assert.match(invite.body.link, /^https:\/\/alpha\.example\/#invite=[\w-]{43}$/);

  const friend = new Client(admin.client.alpha);
  const accepted = await friend.call("POST", "auth/invite", { code: inviteCode(invite.body.link) });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.displayName, "guest2");
  assert.match(accepted.body.link, /#key=/);

  const friendMe = (await friend.call("GET", "me")).body;
  assert.equal(friendMe.needsName, true);
  assert.equal(friendMe.invitesLeft, 0);
  assert.deepEqual(friendMe.household.members.map((/** @type {any} */ member) => member.displayName), ["Laia", "guest2"]);

  // They share one list.
  const ticked = await guest.call("PUT", "list/items/milk-brick", {
    quantity: 2,
    variantId: null,
    comment: "",
    updatedAt: admin.client.alpha.clock.now.toISOString(),
  });
  assert.equal(ticked.body.applied, true);
  assert.equal((await friend.call("GET", "list")).body.items["milk-brick"].quantity, 2);

  // The personal link works on another device too.
  const otherDevice = new Client(admin.client.alpha);
  await otherDevice.login(accepted.body.link);

  // The invite is used up, and the invited person cannot invite.
  assert.equal((await new Client(admin.client.alpha).call("POST", "auth/invite", { code: inviteCode(invite.body.link) })).status, 404);
  assert.equal((await guest.call("GET", "me")).body.invitesLeft, 0);
  assert.equal((await guest.call("POST", "guests/invite")).status, 403);
  assert.equal((await friend.call("POST", "guests/invite")).status, 403);
});

test("a new invite link replaces the old one, and links expire", async () => {
  const { alpha, guest } = await withGuest();
  const first = (await guest.call("POST", "guests/invite")).body.link;
  const second = (await guest.call("POST", "guests/invite")).body.link;
  assert.equal((await new Client(alpha).call("POST", "auth/invite", { code: inviteCode(first) })).status, 404);

  alpha.advance(INVITE_LIFETIME_MS + 1000);
  assert.equal((await new Client(alpha).call("POST", "auth/invite", { code: inviteCode(second) })).status, 404);
  assert.equal((await new Client(alpha).call("POST", "auth/invite", { code: "short" })).status, 404);
  assert.equal((await guest.call("GET", "me")).body.invitesLeft, 1);
});

test("an invite stops working when the guest leaves or is deleted", async () => {
  const { alpha, admin, guest, created } = await withGuest();
  const link = (await guest.call("POST", "guests/invite")).body.link;
  await admin.client.call("DELETE", `admin/users/${created.id}`);
  assert.equal((await new Client(alpha).call("POST", "auth/invite", { code: inviteCode(link) })).status, 404);
});
