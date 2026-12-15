/**
 * Unit tests for the pure helpers the alpha added to the app: the shared
 * catalogue functions, household initials, the sync queue, link parsing
 * and the admin page's variant text format.
 * Run with `npm test` (Node's built-in test runner, no dependencies).
 * @module tests/alpha
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildHouseholdCatalogue,
  countChosenInCategory,
  findProductByName,
  leaveOutTagged,
  productMatches,
  setCategoryChosen,
  validateProduct,
} from "../js/catalogue.js";
import { memberInitials } from "../js/household.js";
import { enqueueChange, pendingProductIds } from "../js/sync.js";
import { keyFromPastedLink, readHashParams } from "../js/api.js";
import { variantsFromText, variantsToText } from "../js/render-admin.js";

// Fixtures -------------------------------------------------------------------

const milk = {
  id: "milk",
  categoryId: "dairy",
  name: { en: "Milk", ca: "Llet", es: "Leche" },
  variants: [{ id: "whole", name: { en: "whole", ca: "sencera", es: "entera" } }],
};
const bread = { id: "bread", categoryId: "bakery", name: { en: "Bread", ca: "Pa", es: "Pan" } };

// Catalogue ------------------------------------------------------------------

test("buildHouseholdCatalogue keeps only the household's products", () => {
  const catalogue = buildHouseholdCatalogue({
    categories: [{ id: "dairy", name: { en: "Dairy" } }],
    products: [milk, bread],
    productIds: ["bread", "gone"],
  });
  assert.equal(catalogue.app, "llistacompra");
  assert.deepEqual(catalogue.products.map((product) => product.id), ["bread"]);
});

test("countChosenInCategory counts chosen products of one category", () => {
  const yogurt = { id: "yogurt", categoryId: "dairy", name: { en: "Yogurt" } };
  const products = [milk, yogurt, bread];
  assert.deepEqual(countChosenInCategory(products, "dairy", new Set(["milk", "bread"])), { chosen: 1, total: 2 });
  assert.deepEqual(countChosenInCategory(products, "frozen", new Set()), { chosen: 0, total: 0 });
});

test("setCategoryChosen ticks or unticks a whole category without mutating", () => {
  const yogurt = { id: "yogurt", categoryId: "dairy", name: { en: "Yogurt" } };
  const products = [milk, yogurt, bread];
  const selected = new Set(["bread"]);
  const all = setCategoryChosen(products, "dairy", selected, true);
  assert.deepEqual([...all].sort(), ["bread", "milk", "yogurt"]);
  assert.deepEqual([...setCategoryChosen(products, "dairy", all, false)], ["bread"]);
  assert.deepEqual([...selected], ["bread"]);
});

test("leaveOutTagged drops products with any of the tags", () => {
  const products = [
    { ...milk, tags: ["dairy"] },
    { ...bread, tags: [] },
    { id: "ham", categoryId: "meat", name: { en: "Ham" }, tags: ["meat"] },
    { id: "rice", categoryId: "pantry", name: { en: "Rice" } },
  ];
  const selected = new Set(["milk", "bread", "ham", "rice"]);
  assert.deepEqual([...leaveOutTagged(products, selected, ["meat", "fish"])].sort(), ["bread", "milk", "rice"]);
  assert.deepEqual([...leaveOutTagged(products, selected, ["meat", "dairy"])].sort(), ["bread", "rice"]);
  assert.equal(selected.size, 4);
});

test("productMatches searches every language and variant names", () => {
  assert.ok(productMatches(milk, "llet"));
  assert.ok(productMatches(milk, "LECHE"));
  assert.ok(productMatches(milk, "entera"));
  assert.ok(productMatches(milk, ""));
  assert.ok(!productMatches(milk, "pa"));
});

test("findProductByName matches whole names in any language, ignoring accents", () => {
  assert.equal(findProductByName([milk, bread], "pán")?.id, "bread");
  assert.equal(findProductByName([milk, bread], "Mil"), null);
  assert.equal(findProductByName([milk, bread], "  "), null);
});

test("validateProduct cleans one product or explains the problem", () => {
  const valid = validateProduct({ id: "x", categoryId: "dairy", name: { en: " Kefir ", fr: "Kéfir" } }, new Set(["dairy"]));
  assert.deepEqual(valid, { id: "x", categoryId: "dairy", name: { en: "Kefir" } });
  assert.equal(typeof validateProduct({ id: "x", categoryId: "nope", name: { en: "A" } }, new Set(["dairy"])), "string");
});

// Households -----------------------------------------------------------------

test("memberInitials uses two letters only when first letters clash", () => {
  const initials = memberInitials([
    { id: "1", displayName: "anna" },
    { id: "2", displayName: "Albert" },
    { id: "3", displayName: "Marc" },
    { id: "4", displayName: "" },
  ]);
  assert.deepEqual(initials, { 1: "An", 2: "Al", 3: "M", 4: "?" });
});

// Sync queue -----------------------------------------------------------------

test("enqueueChange keeps only the latest change per product", () => {
  const item = { quantity: 1, variantId: "", comment: "" };
  let queue = enqueueChange([], { op: "put", productId: "milk", item, updatedAt: "1" });
  queue = enqueueChange(queue, { op: "put", productId: "bread", item, updatedAt: "2" });
  queue = enqueueChange(queue, { op: "delete", productId: "milk", updatedAt: "3" });
  assert.deepEqual(queue.map((change) => change.op), ["put", "delete"]);
  assert.deepEqual([...pendingProductIds(queue)], ["bread", "milk"]);
  queue = enqueueChange(queue, { op: "clear", updatedAt: "4" });
  assert.deepEqual(queue, [{ op: "clear", updatedAt: "4" }]);
  assert.equal(pendingProductIds(queue).size, 0);
});

// Links ----------------------------------------------------------------------

test("personal and sharing links are read from the part after #", () => {
  assert.deepEqual(readHashParams("#key=abc"), { key: "abc", linkCode: null, invite: null });
  assert.deepEqual(readHashParams("#link=xyz"), { key: null, linkCode: "xyz", invite: null });
  assert.deepEqual(readHashParams("#invite=qrs"), { key: null, linkCode: null, invite: "qrs" });
  const key = "Xb3".padEnd(43, "a");
  assert.equal(keyFromPastedLink(` https://alpha.example/#key=${key} `), key);
  assert.equal(keyFromPastedLink(key), key);
  assert.equal(keyFromPastedLink("hello"), null);
});

// Admin ----------------------------------------------------------------------

test("variants survive the admin page's one-per-line text format", () => {
  const text = variantsToText(milk.variants);
  assert.equal(text, "whole | whole | sencera | entera");
  assert.deepEqual(variantsFromText(`${text}\n\nskim | skimmed`), [
    milk.variants[0],
    { id: "skim", name: { en: "skimmed" } },
  ]);
});
