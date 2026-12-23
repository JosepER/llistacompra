/**
 * End-to-end tests of the alpha API on the in-memory database: personal
 * links and sessions, the shared catalogue and household checklists,
 * suggested products and their review, the synced list and linked
 * accounts. Run with `npm test` in server/ (no install needed).
 * @module server/test/api
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, createAlpha, createPerson, ORIGIN } from "./helpers.js";
import { handleApi } from "../src/app.js";

// Auth -----------------------------------------------------------------------

test("a personal link logs in, and a wrong key does not", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const me = await anna.client.call("GET", "me");
  assert.equal(me.status, 200);
  assert.equal(me.body.displayName, "Anna");
  assert.equal(me.body.devices.length, 1);
  assert.equal(me.body.devices[0].current, true);

  const stranger = new Client(alpha);
  const bad = await stranger.call("POST", "auth/key", { key: "x".repeat(43) });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error, "bad_key");
  assert.equal((await stranger.call("GET", "me")).status, 401);
});

test("only hashes of keys and session tokens are stored", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const key = new URL(anna.link).hash.replace("#key=", "");
  const user = await alpha.db.collection("users").findOne({ _id: anna.userId });
  assert.notEqual(user.accessKey.hash, key);
  const token = anna.client.cookie?.split("=")[1];
  assert.equal(await alpha.db.collection("sessions").findOne({ _id: token }), null);
});

test("login attempts are limited per IP address", async () => {
  const alpha = await createAlpha();
  const flood = new Client(alpha);
  const statuses = [];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    statuses.push((await flood.call("POST", "auth/key", { key: "y".repeat(43) })).status);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[11], 429);
});

test("cross-site and non-JSON writes are refused", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const crossSite = await anna.client.call("DELETE", "list/items", {}, { origin: "https://evil.example" });
  assert.equal(crossSite.status, 403);

  const form = await handleApi(
    new Request(`${ORIGIN}/api/v1/list/items`, {
      method: "DELETE",
      headers: { cookie: anna.client.cookie ?? "", "content-type": "application/x-www-form-urlencoded" },
    }),
    { db: alpha.db, now: alpha.clock.now },
  );
  assert.equal(form.status, 403);
});

test("a new link logs out every device and the old link stops working", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const laptop = new Client(alpha);
  await laptop.login(anna.link);

  const renewed = await admin.client.call("POST", `admin/users/${anna.userId}/new-link`);
  assert.equal(renewed.status, 200);
  assert.match(renewed.body.link, /^https:\/\/alpha\.example\/#key=/);
  assert.equal((await anna.client.call("GET", "me")).status, 401);
  assert.equal((await laptop.call("GET", "me")).status, 401);
  await assert.rejects(new Client(alpha).login(anna.link));
  await new Client(alpha).login(renewed.body.link);
});

test("logging out one device keeps the others", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const laptop = new Client(alpha);
  await laptop.login(anna.link);
  const devices = (await anna.client.call("GET", "me")).body.devices;
  const laptopDevice = devices.find((/** @type {any} */ device) => !device.current);
  assert.equal((await anna.client.call("DELETE", `me/sessions/${laptopDevice.id}`)).status, 200);
  assert.equal((await laptop.call("GET", "me")).status, 401);
  assert.equal((await anna.client.call("GET", "me")).status, 200);
  assert.equal((await anna.client.call("POST", "auth/logout")).status, 200);
  assert.equal((await anna.client.call("GET", "me")).status, 401);
});

test("only the admin can use the admin API", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  assert.equal((await anna.client.call("GET", "admin/users")).status, 403);
});

// Catalogue ------------------------------------------------------------------

test("a new household starts with the starter products, as a catalogue file", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const { body } = await anna.client.call("GET", "catalogue");
  assert.equal(body.catalogue.app, "llistacompra");
  assert.equal(body.catalogue.schemaVersion, 2);
  assert.ok(body.catalogue.products.some((/** @type {any} */ product) => product.id === "milk-brick"));
  const milk = body.catalogue.products.find((/** @type {any} */ product) => product.id === "milk-brick");
  assert.ok(milk.variants.length > 0);
  assert.equal(body.newProductCount, 0);
});

test("removing a product hides it only for that household", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc");
  assert.equal((await anna.client.call("DELETE", "checklist/chicken")).status, 200);
  const annaIds = (await anna.client.call("GET", "catalogue")).body.catalogue.products.map((/** @type {any} */ p) => p.id);
  const marcIds = (await marc.client.call("GET", "catalogue")).body.catalogue.products.map((/** @type {any} */ p) => p.id);
  assert.ok(!annaIds.includes("chicken"));
  assert.ok(marcIds.includes("chicken"));
  assert.equal((await anna.client.call("POST", "checklist/chicken")).status, 200);
});

test("search finds products in any language", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  for (const query of ["llet", "leche", "milk"]) {
    const { body } = await anna.client.call("GET", `products?q=${query}`);
    assert.ok(body.products.some((/** @type {any} */ product) => product.id === "milk-brick"), query);
  }
});

test("choosing products sets the checklist; tags help leave out meat and fish", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const { body } = await anna.client.call("GET", "products");
  const vegetarian = body.products
    .filter((/** @type {any} */ product) => !product.tags.includes("meat") && !product.tags.includes("fish"))
    .map((/** @type {any} */ product) => product.id);
  const chosen = await anna.client.call("POST", "checklist/choose", { productIds: [...vegetarian, "not-a-product"] });
  const ids = chosen.body.catalogue.products.map((/** @type {any} */ product) => product.id);
  assert.ok(!ids.includes("chicken") && !ids.includes("salmon"));
  assert.ok(ids.includes("tofu"));
  assert.ok(!ids.includes("not-a-product"));
});

// Suggested products ---------------------------------------------------------

test("a suggested product is private to its household until the admin publishes it", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc");

  const created = await anna.client.call("POST", "products", {
    categoryId: "drinks",
    name: { ca: "Llet de civada" },
    createdIn: "ca",
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.existing, false);
  const id = created.body.product.id;
  assert.match(id, /^p-/);

  const annaIds = (await anna.client.call("GET", "catalogue")).body.catalogue.products.map((/** @type {any} */ p) => p.id);
  assert.ok(annaIds.includes(id));
  assert.equal((await marc.client.call("GET", "products?q=civada")).body.products.length, 0);
  assert.equal((await marc.client.call("POST", `checklist/${id}`)).status, 404);

  const queue = await admin.client.call("GET", "admin/products");
  const queued = queue.body.products.find((/** @type {any} */ product) => product.id === id);
  assert.deepEqual(queued.suggestedBy, ["Anna"]);

  const incomplete = await admin.client.call("PATCH", `admin/products/${id}`, { status: "public" });
  assert.equal(incomplete.status, 400);
  assert.equal(incomplete.body.error, "translations_missing");

  alpha.advance(60_000);
  const published = await admin.client.call("PATCH", `admin/products/${id}`, {
    name: { en: "Oat milk", ca: "Llet de civada", es: "Leche de avena" },
    tags: ["organic"],
    status: "public",
  });
  assert.equal(published.status, 200);

  // Marc is offered it as a new product, but it is not added on its own.
  const marcCatalogue = await marc.client.call("GET", "catalogue");
  assert.equal(marcCatalogue.body.newProductCount, 1);
  assert.ok(!marcCatalogue.body.catalogue.products.some((/** @type {any} */ p) => p.id === id));
  const fresh = await marc.client.call("GET", "products/new");
  assert.deepEqual(fresh.body.products.map((/** @type {any} */ p) => p.id), [id]);
  await marc.client.call("POST", "products/new/seen");
  assert.equal((await marc.client.call("GET", "catalogue")).body.newProductCount, 0);

  // Anna's checklist now shows the admin's translations (fixes reach her).
  const annaProduct = (await anna.client.call("GET", "catalogue")).body.catalogue.products.find(
    (/** @type {any} */ p) => p.id === id,
  );
  assert.equal(annaProduct.name.en, "Oat milk");
});

test("adding a product that exists reuses the shared one", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("DELETE", "checklist/tofu");
  const reused = await anna.client.call("POST", "products", { categoryId: "other", name: { es: "Tofu" }, createdIn: "es" });
  assert.equal(reused.status, 201);
  assert.equal(reused.body.existing, true);
  assert.equal(reused.body.product.id, "tofu");
  const duplicate = await anna.client.call("POST", "products", { categoryId: "other", name: { en: "tofu" }, createdIn: "en" });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.productId, "tofu");
});

test("a household can edit its own suggestion but not shared products", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const created = await anna.client.call("POST", "products", { categoryId: "pantry", name: { en: "Oregno" }, createdIn: "en" });
  const fixed = await anna.client.call("PATCH", `products/${created.body.product.id}`, { name: { en: "Oregano" } });
  assert.equal(fixed.body.product.name.en, "Oregano");
  assert.equal((await anna.client.call("PATCH", "products/tofu", { name: { en: "Tofoo" } })).status, 404);
});

test("merging a duplicate moves every household and its ticks", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const created = await anna.client.call("POST", "products", { categoryId: "fruit-veg", name: { en: "Spuds" }, createdIn: "en" });
  const spuds = created.body.product.id;
  await anna.client.call("DELETE", "checklist/potatoes");
  await anna.client.call("PUT", `list/items/${spuds}`, { quantity: 2, variantId: "", comment: "big", updatedAt: alpha.clock.now.toISOString() });

  const merged = await admin.client.call("POST", `admin/products/${spuds}/merge`, { intoId: "potatoes" });
  assert.equal(merged.status, 200);
  const ids = (await anna.client.call("GET", "catalogue")).body.catalogue.products.map((/** @type {any} */ p) => p.id);
  assert.ok(ids.includes("potatoes"));
  assert.ok(!ids.includes(spuds));
  const list = await anna.client.call("GET", "list");
  assert.equal(list.body.items.potatoes.quantity, 2);
  assert.equal(list.body.items.potatoes.comment, "big");
  assert.equal(list.body.items[spuds], undefined);
});

test("merging a duplicate moves each of its kinds", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const updatedAt = alpha.clock.now.toISOString();
  const put = (/** @type {string} */ key, /** @type {object} */ item) =>
    anna.client.call("PUT", `list/items/${key}`, { comment: "", updatedAt, ...item });
  await put("skyr~natural", { quantity: 2, variantId: "natural" });
  await put("skyr~flavoured", { quantity: 1, variantId: "flavoured" });
  await put("yoghurt~natural", { quantity: 5, variantId: "natural" });
  assert.equal((await admin.client.call("POST", "admin/products/skyr/merge", { intoId: "yoghurt" })).status, 200);
  const { items } = (await anna.client.call("GET", "list")).body;
  assert.deepEqual(Object.entries(items).map(([key, item]) => [key, /** @type {any} */ (item).quantity]).sort(),
    [["yoghurt~flavoured", 1], ["yoghurt~natural", 5]]);
});

test("importing a device's catalogue keeps known products and suggests the rest", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const file = {
    app: "llistacompra",
    schemaVersion: 2,
    categories: [{ id: "fruit-veg", name: { en: "Fruit" } }, { id: "mine", name: { en: "Mine" } }],
    products: [
      { id: "carrots", categoryId: "fruit-veg", name: { en: "Carrots" } },
      { id: "user-1", categoryId: "mine", name: { ca: "Calçots" }, createdIn: "ca" },
      { id: "user-2", categoryId: "fruit-veg", name: { en: "Lemons" } },
    ],
  };
  const imported = await anna.client.call("POST", "catalogue/import", { file, mode: "replace" });
  assert.equal(imported.status, 200);
  assert.equal(imported.body.idMap.carrots, "carrots");
  assert.equal(imported.body.idMap["user-2"], "lemons");
  assert.match(imported.body.idMap["user-1"], /^p-/);
  const products = imported.body.catalogue.products;
  assert.equal(products.length, 3);
  assert.equal(products.find((/** @type {any} */ p) => p.id === imported.body.idMap["user-1"]).categoryId, "other");
});

// List -----------------------------------------------------------------------

test("people in one household share the list and see who ticked what", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc", { householdId: anna.householdId });

  const ticked = await anna.client.call("PUT", "list/items/milk-brick", {
    quantity: 2,
    variantId: "whole",
    comment: "",
    updatedAt: alpha.clock.now.toISOString(),
  });
  assert.equal(ticked.body.applied, true);
  const list = await marc.client.call("GET", "list");
  assert.equal(list.body.items["milk-brick~whole"].quantity, 2);
  assert.equal(list.body.items["milk-brick~whole"].variantId, "whole");
  assert.equal(list.body.items["milk-brick~whole"].updatedBy, anna.userId);

  const notModified = await marc.client.call("GET", `list?since=${list.body.version}`);
  assert.equal(notModified.status, 304);

  const me = await marc.client.call("GET", "me");
  assert.deepEqual(me.body.household.members.map((/** @type {any} */ m) => m.displayName), ["Anna", "Marc"]);
});

test("two people adding different kinds of a product keep both lines", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc", { householdId: anna.householdId });
  const updatedAt = alpha.clock.now.toISOString();
  const bags = (/** @type {string} */ variantId, quantity = 1) => ({ quantity, variantId, comment: "", updatedAt });
  await anna.client.call("PUT", "list/items/garbage-bags~normal", bags("normal"));
  const both = await marc.client.call("PUT", "list/items/garbage-bags~compost", bags("compost", 2));
  assert.deepEqual(Object.keys(both.body.items), ["garbage-bags~normal", "garbage-bags~compost"]);
  assert.equal(both.body.items["garbage-bags~compost"].quantity, 2);

  const one = await anna.client.call("DELETE", "list/items/garbage-bags~normal", { updatedAt });
  assert.deepEqual(Object.keys(one.body.items), ["garbage-bags~compost"]);
  await anna.client.call("DELETE", "checklist/garbage-bags");
  assert.deepEqual((await marc.client.call("GET", "list")).body.items, {});
});

test("a product is on the list again with another comment, and merging keeps both", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const updatedAt = alpha.clock.now.toISOString();
  const put = (/** @type {string} */ key, /** @type {string} */ comment, variantId = "") =>
    anna.client.call("PUT", `list/items/${key}`, { quantity: 1, variantId, comment, updatedAt });
  await put("skyr", "for Anna");
  await put("skyr~~1x2y", "for Marc");
  await put("skyr~natural~3z", "big", "natural");
  await put("yoghurt", "For Marc");
  const { items } = (await anna.client.call("GET", "list")).body;
  assert.deepEqual(Object.keys(items).sort(), ["skyr", "skyr~natural~3z", "skyr~~1x2y", "yoghurt"]);

  // What both products had with the same comment stays one line.
  assert.equal((await admin.client.call("POST", "admin/products/skyr/merge", { intoId: "yoghurt" })).status, 200);
  const merged = (await anna.client.call("GET", "list")).body.items;
  assert.deepEqual(Object.values(merged).map((/** @type {any} */ item) => [item.variantId, item.comment]).sort(),
    [["", "For Marc"], ["", "for Anna"], ["natural", "big"]]);
  assert.ok(Object.keys(merged).every((key) => key.startsWith("yoghurt")));

  await anna.client.call("DELETE", "checklist/yoghurt");
  assert.deepEqual((await anna.client.call("GET", "list")).body.items, {});
});

test("joining a household keeps lines with different comments", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc");
  const updatedAt = alpha.clock.now.toISOString();
  const bread = (/** @type {string} */ comment) => ({ quantity: 1, variantId: "", comment, updatedAt });
  await anna.client.call("PUT", "list/items/bread", bread("sliced"));
  await marc.client.call("PUT", "list/items/bread", bread("rye"));
  await marc.client.call("PUT", "list/items/bread~~ab", bread("Sliced"));
  const { body } = await anna.client.call("POST", "household/link-codes");
  await marc.client.call("POST", "household/join", { code: new URL(body.link).hash.replace("#link=", "") });
  const { items } = (await anna.client.call("GET", "list")).body;
  assert.deepEqual(Object.values(items).map((/** @type {any} */ item) => item.comment).sort(), ["rye", "sliced"]);
});

test("a list from before line keys is moved, and an app still open from then works", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("GET", "list");
  const updatedAt = new Date(alpha.clock.now.getTime() - 1000);
  await alpha.db.collection("lists").updateOne(
    { householdId: anna.householdId, kind: "current" },
    { $set: { "items.milk-brick": { quantity: 2, variantId: "whole", comment: "", updatedAt, updatedBy: anna.userId } } },
  );
  assert.equal((await anna.client.call("GET", "list")).body.items["milk-brick~whole"].quantity, 2);
  const gone = await anna.client.call("DELETE", "list/items/milk-brick~whole", { updatedAt: alpha.clock.now.toISOString() });
  assert.deepEqual(gone.body.items, {});

  // The old app writes the kind under the product id, over its "Any type".
  const now = alpha.clock.now.toISOString();
  await anna.client.call("PUT", "list/items/bread", { quantity: 1, variantId: "", comment: "", updatedAt: now });
  const old = await anna.client.call("PUT", "list/items/bread", { quantity: 1, variantId: "white", comment: "", updatedAt: now });
  assert.deepEqual(Object.keys(old.body.items), ["bread~white"]);
});

test("the newest change of an item wins, and late offline changes do not undo it", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc", { householdId: anna.householdId });
  const early = new Date(alpha.clock.now.getTime() - 60_000).toISOString();
  const late = alpha.clock.now.toISOString();

  await anna.client.call("DELETE", "list/items/eggs", { updatedAt: late });
  const stale = await marc.client.call("PUT", "list/items/eggs", { quantity: 6, variantId: "", comment: "", updatedAt: early });
  assert.equal(stale.body.applied, false);
  assert.equal(stale.body.items.eggs, undefined);

  await anna.client.call("PUT", "list/items/bread", { quantity: 1, variantId: "nope", comment: "x".repeat(200), updatedAt: late });
  const bread = (await marc.client.call("GET", "list")).body.items.bread;
  assert.equal(bread.variantId, "");
  assert.equal(bread.comment.length, 80);
});

test("emptying the list ignores changes made before it", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const before = alpha.clock.now.toISOString();
  await anna.client.call("PUT", "list/items/bread", { quantity: 1, variantId: "", comment: "", updatedAt: before });
  alpha.advance(1000);
  const cleared = await anna.client.call("DELETE", "list/items");
  assert.deepEqual(cleared.body.items, {});
  const late = await anna.client.call("PUT", "list/items/eggs", { quantity: 1, variantId: "", comment: "", updatedAt: before });
  assert.equal(late.body.applied, false);
});

test("products outside the checklist cannot be ticked", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("DELETE", "checklist/eggs");
  const response = await anna.client.call("PUT", "list/items/eggs", { quantity: 1 });
  assert.equal(response.status, 404);
  assert.equal((await anna.client.call("PUT", "list/items/a.b", { quantity: 1 })).status, 400);
});

// Linked accounts ------------------------------------------------------------

test("joining with a sharing link brings suggestions and ticks along", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc");
  const created = await marc.client.call("POST", "products", { categoryId: "pantry", name: { en: "Saffron" }, createdIn: "en" });
  await marc.client.call("PUT", "list/items/eggs", { quantity: 12, variantId: "", comment: "", updatedAt: alpha.clock.now.toISOString() });

  const { body } = await anna.client.call("POST", "household/link-codes");
  assert.match(body.link, /#link=/);
  const code = new URL(body.link).hash.replace("#link=", "");

  const joined = await marc.client.call("POST", "household/join", { code });
  assert.equal(joined.status, 200);
  assert.deepEqual(joined.body.members.map((/** @type {any} */ m) => m.displayName), ["Anna", "Marc"]);

  const annaIds = (await anna.client.call("GET", "catalogue")).body.catalogue.products.map((/** @type {any} */ p) => p.id);
  assert.ok(annaIds.includes(created.body.product.id));
  assert.equal((await anna.client.call("GET", "list")).body.items.eggs.quantity, 12);
  assert.equal(await alpha.db.collection("households").countDocuments({}), 1);

  // A code works once.
  const carla = await createPerson(alpha, "Carla");
  assert.equal((await carla.client.call("POST", "household/join", { code })).status, 404);
});

test("sharing links expire after 48 hours", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc");
  const { body } = await anna.client.call("POST", "household/link-codes");
  alpha.advance(49 * 60 * 60 * 1000);
  const code = new URL(body.link).hash.replace("#link=", "");
  assert.equal((await marc.client.call("POST", "household/join", { code })).status, 404);
});

test("leaving takes a copy of the checklist and an empty list", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const marc = await createPerson(alpha, "Marc", { householdId: anna.householdId });
  const created = await anna.client.call("POST", "products", { categoryId: "pantry", name: { en: "Saffron" }, createdIn: "en" });
  await anna.client.call("DELETE", "checklist/chicken");
  await anna.client.call("PUT", "list/items/eggs", { quantity: 1, variantId: "", comment: "", updatedAt: alpha.clock.now.toISOString() });

  const left = await marc.client.call("POST", "household/leave");
  assert.equal(left.status, 200);
  assert.deepEqual(left.body.members.map((/** @type {any} */ m) => m.displayName), ["Marc"]);
  const marcProducts = (await marc.client.call("GET", "catalogue")).body.catalogue.products;
  assert.ok(!marcProducts.some((/** @type {any} */ p) => p.id === "chicken"));
  const saffronCopy = marcProducts.find((/** @type {any} */ p) => p.name.en === "Saffron");
  assert.ok(saffronCopy && saffronCopy.id !== created.body.product.id);
  assert.deepEqual((await marc.client.call("GET", "list")).body.items, {});
  assert.equal((await anna.client.call("GET", "list")).body.items.eggs.quantity, 1);
  assert.equal((await anna.client.call("POST", "household/leave")).status, 409);
});

// Account --------------------------------------------------------------------

test("preferences are validated and saved per person", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  const saved = await anna.client.call("PATCH", "me", { prefs: { uiLanguage: "ca", listLanguage: null, foldedCategories: ["drinks"] } });
  assert.equal(saved.status, 200);
  assert.equal((await anna.client.call("GET", "me")).body.prefs.uiLanguage, "ca");
  assert.equal((await anna.client.call("PATCH", "me", { prefs: { uiLanguage: "fr" } })).status, 400);
});

test("export and account deletion", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const exported = await anna.client.call("GET", "me/export");
  assert.equal(exported.body.account.displayName, "Anna");
  assert.ok(exported.body.catalogue.products.length > 0);

  assert.equal((await anna.client.call("DELETE", "me", {})).status, 400);
  assert.equal((await anna.client.call("DELETE", "me", { confirm: true })).status, 200);
  assert.equal(await alpha.db.collection("households").countDocuments({ _id: anna.householdId }), 0);
  assert.equal(await alpha.db.collection("householdProducts").countDocuments({ householdId: anna.householdId }), 0);
  const users = (await admin.client.call("GET", "admin/users")).body.users;
  assert.deepEqual(users.map((/** @type {any} */ user) => user.displayName), ["Josep"]);
  assert.equal((await admin.client.call("DELETE", `admin/users/${admin.userId}`)).status, 409);
});

test("the admin can put a new person straight into a household", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const created = await admin.client.call("POST", "admin/users", { displayName: "Marc", householdId: anna.householdId });
  assert.equal(created.status, 201);
  const marc = new Client(alpha);
  await marc.login(created.body.link);
  assert.equal((await marc.call("GET", "household")).body.members.length, 2);
  assert.equal((await admin.client.call("POST", "admin/users", { displayName: " " })).status, 400);
});

test("admin tags", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const saved = await admin.client.call("POST", "admin/tags", {
    id: "gluten-free",
    kind: "diet",
    name: { en: "gluten-free", ca: "sense gluten", es: "sin gluten" },
  });
  assert.equal(saved.status, 200);
  const tags = (await admin.client.call("GET", "tags")).body.tags.map((/** @type {any} */ tag) => tag.id);
  assert.ok(tags.includes("gluten-free"));
  assert.equal((await admin.client.call("POST", "admin/tags", { id: "Bad Id", kind: "diet", name: { en: "x" } })).status, 400);
});
