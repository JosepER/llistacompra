/**
 * `npm run voice-check`: say the phrases of test/phrases/phrases.js to the
 * real Claude, with the real shared catalogue, and compare the list they
 * leave with the one expected. Run it before a change to the voice
 * instructions, or to what a suggestion does, reaches the alpha.
 *
 * Reads the public products of the database in MONGODB_URI (or
 * data/products.json without one) and changes nothing. Needs
 * ANTHROPIC_API_KEY; one run costs about $0.15. Its output may be public:
 * it never reads or prints anything of a household.
 * @module server/scripts/voice-check
 */

import { readFileSync } from "node:fs";
import { normalizeForComparison } from "../../js/i18n.js";
import { keyForItem, productIdOfLine, setTickedItem } from "../../js/shopping-list.js";
import { applyLines, checkProposal } from "../../js/voice.js";
import { estimateCostUsd } from "../src/claude.js";
import { openMongo } from "../src/db/mongo.js";
import { col, loadCategories, toAppProduct } from "../src/store.js";
import { interpretWithClaude } from "../src/voice/claude.js";
import { PHRASES } from "../test/phrases/phrases.js";

/** @typedef {import("../../js/catalogue.js").Product} Product */
/** @typedef {import("../../js/shopping-list.js").TickedItems} TickedItems */

/** Phrases asked at the same time. */
const PARALLEL = 4;

// Catalogue ------------------------------------------------------------------

/**
 * The shared catalogue: public products and categories.
 * @returns {Promise<{ products: any[], categories: any[] }>} Catalogue.
 */
async function loadPublicCatalogue() {
  if (!process.env.MONGODB_URI) {
    const file = JSON.parse(readFileSync(new URL("../../data/products.json", import.meta.url), "utf8"));
    return { categories: file.categories, products: file.products.map((/** @type {Product} */ product) => ({ ...product, status: "public" })) };
  }
  const { db, close } = await openMongo(process.env);
  try {
    const docs = await col(db, "products").find({ status: "public" }).toArray();
    return { categories: await loadCategories(db), products: docs.map((/** @type {any} */ doc) => ({ ...toAppProduct(doc), status: "public" })) };
  } finally {
    await close();
  }
}

// Comparing ------------------------------------------------------------------

/**
 * The kind and comment of a line, without accents or capitals.
 * @param {Product | undefined} product - Its product.
 * @param {import("../../js/shopping-list.js").TickedItem} item - The line.
 * @returns {string} Text ("" when it has neither).
 */
function lineSays(product, item) {
  const variant = product?.variants?.find((candidate) => candidate.id === item.variantId);
  return normalizeForComparison([item.variantId, variant?.name.ca, item.comment].filter(Boolean).join(" "));
}

/**
 * True when a list is the one expected: every line is there, once, and
 * nothing else is.
 * @param {TickedItems} ticked - The list.
 * @param {import("../test/phrases/phrases.js").PhraseLine[]} expected - Lines.
 * @param {Map<string, Product>} productsById - Products.
 * @returns {boolean} They match.
 */
function matches(ticked, expected, productsById) {
  const left = Object.entries(ticked);
  for (const line of expected) {
    const index = left.findIndex(([key, item]) => {
      const says = lineSays(productsById.get(productIdOfLine(key)), item);
      return line.product.includes(productIdOfLine(key)) && item.quantity === (line.quantity ?? 1) &&
        (line.says ? line.says.test(says) : says === "");
    });
    if (index < 0) {
      return false;
    }
    left.splice(index, 1);
  }
  return left.length === 0;
}

// Running --------------------------------------------------------------------

const catalogue = await loadPublicCatalogue();
const productsById = new Map(catalogue.products.map((product) => [product.id, product]));
const checklistIds = new Set(productsById.keys());

/**
 * Say one phrase and check the list it leaves.
 * @param {import("../test/phrases/phrases.js").Phrase} phrase - Phrase.
 * @returns {Promise<{ ok: boolean, report: string, costUsd: number }>} Result.
 */
async function checkPhrase({ language, text, before, after }) {
  /** @type {TickedItems} */
  let items = {};
  for (const { product, variantId = "", comment = "", quantity = 1 } of before) {
    const productId = product.find((id) => productsById.has(id));
    if (!productId) {
      return { ok: false, report: `✗ [${language}] ${text}\n    ${product[0]} is not in the catalogue`, costUsd: 0 };
    }
    const item = { quantity, variantId, comment };
    items = setTickedItem(items, keyForItem(items, productId, item), item);
  }
  try {
    const { proposal, usage } = await interpretWithClaude(process.env, { transcript: text, language, items, checklistIds, ...catalogue });
    const lines = checkProposal({ proposal, items, checklistIds, products: catalogue.products,
      categoryIds: catalogue.categories.map((category) => category.id) });
    const result = applyLines(items, lines);
    const isNew = lines.some((line) => line.kind === "new");
    const ok = !isNew && matches(result, after, productsById);
    const shown = Object.entries(result).map(([key, item]) =>
      `${item.quantity} × ${productsById.get(productIdOfLine(key))?.name.en ?? key} [${lineSays(productsById.get(productIdOfLine(key)), item)}]`);
    const details = ok ? "" : `\n    suggested: ${JSON.stringify(/** @type {any} */ (proposal))}`;
    return { ok, report: `${ok ? "✓" : "✗"} [${language}] ${text}\n    list: ${shown.join(", ") || "empty"}${details}`, costUsd: estimateCostUsd(usage) };
  } catch (error) {
    return { ok: false, report: `✗ [${language}] ${text}\n    ${error instanceof Error ? error.message : error}`, costUsd: 0 };
  }
}

/** @type {{ ok: boolean, report: string, costUsd: number }[]} */
const results = [];
// The first goes alone, so the others find the catalogue already cached.
for (let start = 0; start < PHRASES.length; start += start === 0 ? 1 : PARALLEL) {
  const batch = PHRASES.slice(start, start === 0 ? 1 : start + PARALLEL);
  results.push(...(await Promise.all(batch.map(checkPhrase))));
}
for (const { report } of results) {
  console.log(report);
}
const passed = results.filter((result) => result.ok).length;
const cost = results.reduce((sum, result) => sum + result.costUsd, 0);
console.log(`\n${passed} of ${results.length} phrases right, about $${cost.toFixed(2)}.`);
process.exitCode = passed === results.length ? 0 : 1;
