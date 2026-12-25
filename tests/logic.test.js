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
  showTickedOnly,
  categoriesFirst,
  isDuplicateName,
  mergeCatalogues,
  removeProduct,
  restoreProduct,
  SCHEMA_VERSION,
  upgradeCatalogue,
  validateCatalogue,
} from "../js/catalogue.js";
import { capitalizeFirst, detectLanguage, greetingText, localizedName, translate } from "../js/i18n.js";
import {
  buildShoppingListText,
  clampQuantity,
  formatItemLine,
  lineKey,
  productIdOfLine,
  pruneTicked,
  sanitizeTicked,
  addAnotherLine,
  joinRepeatedLine,
  keyForItem,
  linesOfProduct,
  toggleVariant,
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

test("capitalizeFirst only changes the first letter", () => {
  assert.equal(capitalizeFirst("whole", "en"), "Whole");
  assert.equal(capitalizeFirst("0% fat", "en"), "0% fat");
  assert.equal(capitalizeFirst("", "ca"), "");
});

test("greetingText uses the account name, or a plain greeting without one", () => {
  const ca = { "greeting.named": "Bon dia {name}", "greeting.guest": "Bon dia" };
  assert.equal(greetingText(ca, "Josep"), "Bon dia Josep");
  assert.equal(greetingText(ca, "  "), "Bon dia");
  assert.equal(greetingText(ca, null), "Bon dia");
  assert.equal(greetingText(ca, undefined), "Bon dia");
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
  const badVariants = {
    ...unknownCategory,
    products: [{ id: "p", categoryId: "a", name: { en: "P" }, variants: [{ id: "v", name: {} }] }],
  };
  assert.equal(validateCatalogue(badVariants).valid, false);
  assert.equal(validateCatalogue({ ...unknownCategory, schemaVersion: 3 }).valid, false);
});

test("validateCatalogue reads version 1 files as the current version", () => {
  const result = validateCatalogue({
    app: "llistacompra",
    schemaVersion: 1,
    categories: [{ id: "a", name: { en: "A" } }],
    products: [{ id: "p", categoryId: "a", name: { en: "P" } }],
  });
  assert.ok(result.valid);
  assert.equal(result.sourceVersion, 1);
  assert.equal(result.catalogue.schemaVersion, SCHEMA_VERSION);
  assert.equal(result.catalogue.products[0].variants, undefined);
});

test("upgradeCatalogue adds variants and new products to a version 1 catalogue", () => {
  const withoutV2 = {
    ...catalogue,
    products: catalogue.products
      .filter((product) => product.id !== "skyr")
      .map(({ variants: _variants, ...product }) => product),
  };
  const userProduct = { id: "user-1", categoryId: "other", name: { ca: "Paper de forn" } };
  const saved = addProduct(withoutV2, userProduct);
  const upgraded = upgradeCatalogue(saved, 1, catalogue);

  const milk = upgraded.products.find((product) => product.id === "milk-brick");
  assert.deepEqual(milk?.variants?.map((variant) => variant.id), ["whole", "semi-skimmed", "skimmed", "lactose-free"]);
  assert.ok(upgraded.products.some((product) => product.id === "skyr"));
  assert.ok(upgraded.products.some((product) => product.id === "user-1"));
  assert.equal(saved.products.find((product) => product.id === "milk-brick")?.variants, undefined);
  assert.equal(upgradeCatalogue(saved, SCHEMA_VERSION, catalogue), saved);
});

test("upgradeCatalogue does not bring back a product the user deleted", () => {
  const removal = removeProduct(catalogue, "yoghurt");
  const upgraded = upgradeCatalogue(removal.catalogue, 1, catalogue);
  assert.equal(upgraded.products.some((product) => product.id === "yoghurt"), false);
});

test("groupProducts sorts by name and filters ignoring accents", () => {
  const groups = groupProducts(catalogue, "ca", "platan");
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].products.map((product) => product.id), ["bananas"]);
});

test("isDuplicateName ignores case and accents within a category", () => {
  assert.equal(isDuplicateName(catalogue, "fruit", "POMES", "ca"), true);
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

test("mergeCatalogues keeps current variants when the file has none", () => {
  const imported = {
    ...catalogue,
    products: [{ id: "milk-brick", categoryId: "dairy-eggs", name: { en: "Milk" } }],
  };
  const milk = mergeCatalogues(catalogue, imported).products.find((product) => product.id === "milk-brick");
  assert.equal(milk?.name.en, "Milk");
  assert.equal(milk?.variants?.length, 4);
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

test("formatItemLine writes quantity above 1, variant after a comma and comment in brackets", () => {
  assert.equal(formatItemLine("Pastanagues", { quantity: 1, variantId: "", comment: "" }), "- Pastanagues");
  assert.equal(formatItemLine("Carbassons", { quantity: 3, variantId: "", comment: "" }), "- 3 × Carbassons");
  assert.equal(formatItemLine("Pa", { quantity: 1, variantId: "", comment: " ecològic " }), "- Pa (ecològic)");
  assert.equal(
    formatItemLine("Milk (brick)", { quantity: 2, variantId: "whole", comment: "lactose-free" }, "whole"),
    "- 2 × Milk (brick), whole (lactose-free)",
  );
});

test("buildShoppingListText groups by category in the list language", () => {
  const ticked = {
    courgettes: { quantity: 3, variantId: "", comment: "" },
    bread: { quantity: 1, variantId: "", comment: "ecològic" },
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
    "🛒 Llista de la compra\n\n*Verdura*\n- 3 × Carbassons\n\n*Pa i forn*\n- Pa (ecològic)",
  );
});

test("buildShoppingListText can write a flat list, and is empty without ticks", () => {
  const text = buildShoppingListText({
    catalogue,
    ticked: { eggs: { quantity: 2, variantId: "", comment: "" } },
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

test("buildShoppingListText writes the chosen variant in the list language", () => {
  const ticked = {
    yoghurt: { quantity: 4, variantId: "fat-free", comment: "" },
    "milk-brick": { quantity: 1, variantId: "no-longer-exists", comment: "" },
  };
  const text = buildShoppingListText({
    catalogue,
    ticked,
    language: "es",
    title: "Lista de la compra",
    groupByCategory: false,
  });
  assert.equal(text, "🛒 Lista de la compra\n\n- Leche (brick)\n- 4 × Yogur, 0% grasa");
});

test("sanitizeTicked and pruneTicked clean stored ticks", () => {
  const ticked = sanitizeTicked({ eggs: { quantity: 500, comment: 3 }, gone: {} });
  assert.deepEqual(ticked.eggs, { quantity: 99, variantId: "", comment: "" });
  assert.deepEqual(Object.keys(pruneTicked(ticked, catalogue)), ["eggs"]);
  assert.deepEqual(sanitizeTicked("nonsense"), {});
});

test("several kinds of a product are lines of their own in the text", () => {
  const ticked = {
    [lineKey("garbage-bags", "compost")]: { quantity: 2, variantId: "compost", comment: "" },
    [lineKey("garbage-bags", "normal")]: { quantity: 1, variantId: "normal", comment: "30 l" },
  };
  const text = buildShoppingListText({ catalogue, ticked, language: "ca", title: "Llista", groupByCategory: false });
  assert.equal(text, "🛒 Llista\n\n- Bosses d'escombraries, normals (30 l)\n- 2 × Bosses d'escombraries, compostables");
});

test("line keys hold the product and the kind, and are safe database field names", () => {
  assert.equal(lineKey("eggs", ""), "eggs");
  assert.equal(lineKey("milk", "1.5$"), "milk~1_5_");
  assert.equal(productIdOfLine("milk~whole"), "milk");
  assert.equal(productIdOfLine("eggs"), "eggs");
});

test("lists saved when a product had one line are moved to line keys", () => {
  const whole = { quantity: 2, variantId: "whole", comment: "" };
  assert.deepEqual(sanitizeTicked({ "milk-brick": whole }), { "milk-brick~whole": whole });
  const newer = { ...whole, quantity: 5 };
  assert.deepEqual(sanitizeTicked({ "milk-brick~whole": newer, "milk-brick": whole }), { "milk-brick~whole": newer });
});

test("tapping kinds adds and removes lines, and the last one goes back to any type", () => {
  const milk = catalogue.products.find((product) => product.id === "milk-brick");
  const start = { "milk-brick": { quantity: 3, variantId: "", comment: "brick" }, eggs: { quantity: 1, variantId: "", comment: "" } };
  const one = toggleVariant(start, milk, "whole");
  assert.deepEqual(one, { eggs: start.eggs, "milk-brick~whole": { quantity: 3, variantId: "whole", comment: "brick" } });
  const two = toggleVariant(one, milk, "skimmed");
  assert.deepEqual(two["milk-brick~skimmed"], { quantity: 1, variantId: "skimmed", comment: "" });
  assert.deepEqual(toggleVariant(two, milk, "skimmed"), one);
  assert.deepEqual(toggleVariant(one, milk, "whole"), start);
  assert.deepEqual(toggleVariant(two, milk, ""), start);
  assert.equal(toggleVariant({}, milk, "whole")["milk-brick~whole"], undefined);
});

test("a product can be on the list again with another comment, never with the same", () => {
  const eggs = { quantity: 6, variantId: "", comment: "free range" };
  const start = { eggs };
  assert.equal(keyForItem(start, "eggs", { variantId: "", comment: "Free Range " }), "eggs");
  const key = keyForItem(start, "eggs", { variantId: "", comment: "small" });
  assert.match(key, /^eggs~~[a-z0-9]+$/);
  // The same comment gives the same key on every phone.
  assert.equal(keyForItem({}, "eggs", { variantId: "", comment: "SMALL" }), key);
  // A line edited since does not lose its place to a new one.
  assert.equal(keyForItem({ [key]: eggs }, "eggs", { variantId: "", comment: "small" }), `${key}-2`);
  assert.deepEqual(sanitizeTicked({ [key]: { ...eggs, comment: "small" } }), { [key]: { ...eggs, comment: "small" } });
});

test("'Repeat' adds a line without a comment, once", () => {
  const start = { "milk-brick~whole": { quantity: 2, variantId: "whole", comment: "Pascual" } };
  const { ticked, key } = addAnotherLine(start, "milk-brick~whole");
  assert.equal(Object.keys(ticked).length, 2);
  assert.deepEqual(ticked[key], { quantity: 1, variantId: "whole", comment: "" });
  assert.deepEqual(addAnotherLine(ticked, "milk-brick~whole"), { ticked, key });
  // Left without a comment, typing the same one makes them one line.
  const same = { ...ticked, [key]: { ...ticked[key], comment: "pascual" } };
  assert.deepEqual(joinRepeatedLine(same, key), { "milk-brick~whole": { quantity: 3, variantId: "whole", comment: "Pascual" } });
  assert.equal(joinRepeatedLine(ticked, key), ticked);
});

test("tapping kinds keeps lines that differ in their comment", () => {
  const milk = catalogue.products.find((product) => product.id === "milk-brick");
  const start = {
    "milk-brick~whole": { quantity: 1, variantId: "whole", comment: "A" },
    "milk-brick~whole~x": { quantity: 2, variantId: "whole", comment: "B" },
    "milk-brick~skimmed": { quantity: 3, variantId: "skimmed", comment: "" },
  };
  const any = toggleVariant(start, milk, "");
  assert.deepEqual(linesOfProduct(any, milk).map(([, item]) => [item.quantity, item.variantId, item.comment]), [[1, "", "A"], [2, "", "B"]]);
  assert.deepEqual(Object.keys(toggleVariant(start, milk, "whole")), ["milk-brick~skimmed"]);
});

test("addProduct does not change the original catalogue", () => {
  const before = catalogue.products.length;
  addProduct(catalogue, { id: "x", categoryId: "other", name: { en: "X" } });
  assert.equal(catalogue.products.length, before);
});

test("showTickedOnly keeps ticked products and whole open categories", () => {
  const groups = [
    { category: { id: "fruit" }, products: [{ id: "apple" }, { id: "pear" }, { id: "plum" }] },
    { category: { id: "dairy" }, products: [{ id: "milk" }, { id: "skyr" }] },
    { category: { id: "bakery" }, products: [{ id: "bread" }] },
  ];
  const shown = showTickedOnly(groups, {
    tickedIds: new Set(["pear"]),
    openCategoryIds: new Set(["dairy"]),
    keepShownIds: new Set(["plum"]),
  });
  assert.deepEqual(shown.map((group) => group.products.map((product) => product.id)), [["pear", "plum"], ["milk", "skyr"], []]);
  assert.deepEqual(shown.map((group) => group.hiddenCount), [1, 0, 1]);
  // Pure: the input groups are unchanged.
  assert.equal(groups[0].products.length, 3);
  assert.equal("hiddenCount" in groups[0], false);
});

test("categoriesFirst moves the given categories up and keeps both orders", () => {
  const groups = ["fruit", "dairy", "bakery", "drinks"].map((id) => ({ category: { id }, products: [] }));
  const idsOf = (/** @type {any[]} */ list) => list.map((group) => group.category.id);
  assert.deepEqual(idsOf(categoriesFirst(groups, new Set(["drinks", "dairy"]))), ["dairy", "drinks", "fruit", "bakery"]);
  assert.deepEqual(idsOf(categoriesFirst(groups, new Set())), idsOf(groups));
  // Pure: the input is unchanged.
  assert.deepEqual(idsOf(groups), ["fruit", "dairy", "bakery", "drinks"]);
});
