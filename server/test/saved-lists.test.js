/**
 * Tests of the saved-lists API: per household, shared by linked accounts,
 * kept through merges, joining and leaving.
 * @module server/test/saved-lists
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, createPerson } from "./helpers.js";

// Helpers --------------------------------------------------------------------

const WEEKLY = {
  eggs: { quantity: 12, variantId: "", comment: "" },
  "milk-brick~whole": { quantity: 6, variantId: "whole", comment: "" },
};

// Tests ----------------------------------------------------------------------

test("a saved list is shared by the household and private to it", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc", { householdId: anna.householdId });
  const carla = await createPerson(alpha, "Carla");

  const created = await anna.client.call("POST", "saved-lists", { name: " Weekly  basics ", items: WEEKLY });
  assert.equal(created.status, 200);
  assert.equal(created.body.saved.name, "Weekly basics");
  assert.equal(created.body.replaced, false);

  const seen = await marc.client.call("GET", "saved-lists");
  assert.deepEqual(seen.body.savedLists[0].items, WEEKLY);
  assert.deepEqual((await carla.client.call("GET", "saved-lists")).body.savedLists, []);
  const id = created.body.saved.id;
  assert.equal((await carla.client.call("DELETE", `saved-lists/${id}`)).status, 404);
  assert.equal((await carla.client.call("PATCH", `saved-lists/${id}`, { name: "Mine" })).status, 404);
});

test("saving under the same name updates; renames and deletes work", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const first = await anna.client.call("POST", "saved-lists", { name: "Bonpreu", items: WEEKLY });
  const again = await anna.client.call("POST", "saved-lists", { name: "bonpreu", items: { bread: { quantity: 1 } } });
  assert.equal(again.body.replaced, true);
  assert.equal(again.body.saved.id, first.body.saved.id);
  assert.deepEqual(Object.keys(again.body.saved.items), ["bread"]);

  await anna.client.call("POST", "saved-lists", { name: "Mercadona", items: {} });
  const clash = await anna.client.call("PATCH", `saved-lists/${first.body.saved.id}`, { name: "MERCADONA" });
  assert.equal(clash.status, 409);
  const renamed = await anna.client.call("PATCH", `saved-lists/${first.body.saved.id}`, { name: "Lidl" });
  assert.deepEqual(renamed.body.savedLists.map((/** @type {any} */ list) => list.name), ["Lidl", "Mercadona"]);

  const deleted = await anna.client.call("DELETE", `saved-lists/${first.body.saved.id}`);
  assert.deepEqual(deleted.body.savedLists.map((/** @type {any} */ list) => list.name), ["Mercadona"]);
});

test("a household keeps at most ten saved lists and unsafe ids are dropped", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  for (let index = 0; index < 10; index += 1) {
    await anna.client.call("POST", "saved-lists", { name: `List ${index}`, items: {} });
  }
  const eleventh = await anna.client.call("POST", "saved-lists", { name: "One more", items: {} });
  assert.equal(eleventh.status, 409);
  assert.equal(eleventh.body.error, "too_many");

  const odd = await anna.client.call("POST", "saved-lists", { name: "List 1", items: { "$where": { quantity: 1 }, "a.b": { quantity: 1 }, eggs: { quantity: 2 } } });
  assert.deepEqual(Object.keys(odd.body.saved.items), ["eggs"]);
  assert.equal((await anna.client.call("POST", "saved-lists", { name: "  " })).status, 400);
});

test("merging a duplicate product updates saved lists", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const created = await anna.client.call("POST", "products", { categoryId: "fruit-veg", name: { en: "Spuds" }, createdIn: "en" });
  const spuds = created.body.product.id;
  await anna.client.call("POST", "saved-lists", { name: "Weekly", items: { [spuds]: { quantity: 3, comment: "big" } } });

  await admin.client.call("POST", `admin/products/${spuds}/merge`, { intoId: "potatoes" });
  const { body } = await anna.client.call("GET", "saved-lists");
  assert.deepEqual(body.savedLists[0].items, { potatoes: { quantity: 3, variantId: "", comment: "big" } });
});

test("joining brings saved lists along; leaving takes a copy", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc");
  await anna.client.call("POST", "saved-lists", { name: "Weekly", items: WEEKLY });
  await marc.client.call("POST", "saved-lists", { name: "weekly", items: {} });
  await marc.client.call("POST", "saved-lists", { name: "Lidl", items: {} });

  const { body } = await anna.client.call("POST", "household/link-codes");
  const code = new URL(body.link).hash.replace("#link=", "");
  await marc.client.call("POST", "household/join", { code });
  const shared = await anna.client.call("GET", "saved-lists");
  assert.deepEqual(shared.body.savedLists.map((/** @type {any} */ list) => list.name), ["Lidl", "Weekly", "weekly (Marc)"]);

  await marc.client.call("POST", "household/leave");
  const marcLists = await marc.client.call("GET", "saved-lists");
  const annaLists = await anna.client.call("GET", "saved-lists");
  assert.equal(marcLists.body.savedLists.length, 3);
  assert.equal(annaLists.body.savedLists.length, 3);
  assert.notEqual(marcLists.body.savedLists[0].id, annaLists.body.savedLists[0].id);
});

test("the export includes saved lists", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("POST", "saved-lists", { name: "Weekly", items: WEEKLY });
  const exported = await anna.client.call("GET", "me/export");
  assert.equal(exported.body.savedLists[0].name, "Weekly");
});
