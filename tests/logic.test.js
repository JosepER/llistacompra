/**
 * Unit tests for the pure logic modules (i18n, catalogue, shopping list).
 * Run with `npm test` (Node's built-in test runner, no dependencies).
 * @module tests/logic
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  addProduct,
  exportFileName,
  groupProducts,
  isDuplicateName,
  mergeCatalogues,
  removeProduct,
  restoreProduct,
  validateCatalogue,
} from "../js/catalogue.js";
import { detectLanguage, localizedName, translate } from "../js/i18n.js";
import {
  buildShoppingListText,
  clampQuantity,
  formatItemLine,
  pruneTicked,
  sanitizeTicked,
} from "../js/shopping-list.js";

// Fixtures -------------------------------------------------------------------

/** @returns {import("../js/catalogue.js").Catalogue} The shipped catalogue. */
function loadDefaultCatalogue() {
  const data = JSON.parse(readFileSync(new URL("../data/products.json", import.meta.url), "utf8"));
  const result = validateCatalogue(data);
  assert.ok(result.valid, "default catalogue must be valid");
  return result.catalogue;
}

const catalogue = loadDefaultCatalogue();

// i18n -----------------------------------------------------------------------

test("detectLanguage picks the first supported language, else English", () => {
  assert.equal(detectLanguage(["ca-ES", "es"]), "ca");
  assert.equal(detectLanguage(["de-DE", "es-ES"]), "es");
  assert.equal(detectLanguage(["de-DE", "fr"]), "en");
  assert.equal(detectLanguage([]), "en");
});

test("localizedName falls back to the creation language, then others", () => {
  assert.equal(localizedName({ ca: "Paper de forn" }, "en", "ca"), "Paper de forn");
  assert.equal(localizedName({ es: "Pan", ca: "Pa" }, "en"), "Pa");
  assert.equal(localizedName({ en: "Bread" }, "en"), "Bread");
});

test("translate fills placeholders and keeps unknown keys", () => {
  assert.equal(translate({ k: "{count} products" }, "k", { count: 3 }), "3 products");
  assert.equal(translate({}, "missing.key"), "missing.key");
});

// Catalogue ------------------------------------------------------------------

test("all translation files have the same keys", () => {
  const read = (/** @type {string} */ language) =>
    Object.keys(JSON.parse(readFileSync(new URL(`../i18n/${language}.json`, import.meta.url), "utf8"))).sort();
  assert.deepEqual(read("ca"), read("en"));
  assert.deepEqual(read("es"), read("en"));
});

test("validateCatalogue rejects malformed data", () => {
  assert.equal(validateCatalogue(null).valid, false);
  assert.equal(validateCatalogue({ app: "other", schemaVersion: 1, categories: [], products: [] }).valid, false);
  const unknownCategory = {
    app: "llistacompra",
    schemaVersion: 1,
    categories: [{ id: "a", name: { en: "A" } }],
    products: [{ id: "p", categoryId: "b", name: { en: "P" } }],
  };
  assert.equal(validateCatalogue(unknownCategory).valid, false);
  const duplicateIds = {
    ...unknownCategory,
    products: [
      { id: "p", categoryId: "a", name: { en: "P" } },
      { id: "p", categoryId: "a", name: { en: "Q" } },
    ],
  };
  assert.equal(validateCatalogue(duplicateIds).valid, false);
});

test("groupProducts sorts by name and filters ignoring accents", () => {
  const groups = groupProducts(catalogue, "ca", "platan");
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].products.map((product) => product.id), ["bananas"]);
});

test("isDuplicateName ignores case and accents within a category", () => {
  assert.equal(isDuplicateName(catalogue, "fruit-veg", "POMES", "ca"), true);
  assert.equal(isDuplicateName(catalogue, "pantry", "Pomes", "ca"), false);
});

test("remove and restore a product returns the same catalogue", () => {
  const removal = removeProduct(catalogue, "eggs");
  assert.ok(removal.removedProduct);
  assert.equal(removal.catalogue.products.length, catalogue.products.length - 1);
  const restored = restoreProduct(removal.catalogue, removal.removedProduct, removal.removedIndex);
  assert.deepEqual(restored, catalogue);
});

test("mergeCatalogues adds new products and updates existing ones", () => {
  const imported = {
    ...catalogue,
    products: [
      { id: "eggs", categoryId: "dairy-eggs", name: { en: "Free-range eggs" } },
      { id: "user-1", categoryId: "other", name: { ca: "Paper de forn" }, createdIn: /** @type {const} */ ("ca") },
    ],
  };
  const merged = mergeCatalogues(catalogue, imported);
  assert.equal(merged.products.length, catalogue.products.length + 1);
  assert.equal(merged.products.find((product) => product.id === "eggs")?.name.en, "Free-range eggs");
});

test("exportFileName uses the local date", () => {
  assert.equal(exportFileName(new Date(2026, 11, 6)), "llistacompra-products-2026-12-06.json");
});

// Shopping list --------------------------------------------------------------

test("clampQuantity keeps quantities between 1 and 99", () => {
  assert.equal(clampQuantity("abc"), 1);
  assert.equal(clampQuantity(0), 1);
  assert.equal(clampQuantity(150), 99);
  assert.equal(clampQuantity("3"), 3);
});

test("formatItemLine writes quantity above 1 and comment in brackets", () => {
  assert.equal(formatItemLine("Pastanagues", { quantity: 1, comment: "" }), "- Pastanagues");
  assert.equal(formatItemLine("Carbassons", { quantity: 3, comment: "" }), "- 3 × Carbassons");
  assert.equal(formatItemLine("Pa", { quantity: 1, comment: " ecològic " }), "- Pa (ecològic)");
});

test("buildShoppingListText groups by category in the list language", () => {
  const ticked = {
    courgettes: { quantity: 3, comment: "" },
    bread: { quantity: 1, comment: "ecològic" },
  };
  const text = buildShoppingListText({
    catalogue,
    ticked,
    language: "ca",
    title: "Llista de la compra",
    groupByCategory: true,
  });
  assert.equal(
    text,
    "🛒 Llista de la compra\n\n*Fruita i verdura*\n- 3 × Carbassons\n\n*Pa i forn*\n- Pa (ecològic)",
  );
});

test("buildShoppingListText can write a flat list, and is empty without ticks", () => {
  const text = buildShoppingListText({
    catalogue,
    ticked: { eggs: { quantity: 2, comment: "" } },
    language: "es",
    title: "Lista de la compra",
    groupByCategory: false,
  });
  assert.equal(text, "🛒 Lista de la compra\n\n- 2 × Huevos");
  assert.equal(
    buildShoppingListText({ catalogue, ticked: {}, language: "en", title: "x", groupByCategory: true }),
    "",
  );
});

test("sanitizeTicked and pruneTicked clean stored ticks", () => {
  const ticked = sanitizeTicked({ eggs: { quantity: 500, comment: 3 }, gone: {} });
  assert.deepEqual(ticked.eggs, { quantity: 99, comment: "" });
  assert.deepEqual(Object.keys(pruneTicked(ticked, catalogue)), ["eggs"]);
  assert.deepEqual(sanitizeTicked("nonsense"), {});
});

test("addProduct does not change the original catalogue", () => {
  const before = catalogue.products.length;
  addProduct(catalogue, { id: "x", categoryId: "other", name: { en: "X" } });
  assert.equal(catalogue.products.length, before);
});
