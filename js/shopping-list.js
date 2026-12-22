/**
 * The shopping list: ticked products with their quantity, variant and
 * comment, and the WhatsApp-ready text built from them (SPEC.md, 6.2).
 *
 * All functions are pure.
 * @module shopping-list
 */

import { findVariant, groupProducts } from "./catalogue.js";
import { localizedName } from "./i18n.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./catalogue.js").Catalogue} Catalogue */

/** @typedef {import("./catalogue.js").Product} Product */

/**
 * Details of one line of the list: a ticked product, or one kind of it.
 * @typedef {object} TickedItem
 * @property {number} quantity - How many, from 1 to 99.
 * @property {string} variantId - Chosen variant of the product, e.g.
 *   "whole" for milk; "" when none was chosen.
 * @property {string} comment - Free text, e.g. "organic" (may be "").
 */

/**
 * The lines of a list, by line key (see `lineKey`). A product can have one
 * line per kind: normal and compost garbage bags are two lines, each with
 * its own quantity and comment. It is ticked when it has at least one.
 * @typedef {Record<string, TickedItem>} TickedItems
 */

/**
 * Inputs needed to build the shopping list text.
 * @typedef {object} ShoppingListInput
 * @property {Catalogue} catalogue - The product catalogue.
 * @property {TickedItems} ticked - Ticked products.
 * @property {Language} language - Language of the text.
 * @property {string} title - List title in that language.
 * @property {boolean} groupByCategory - Add category headings or not.
 */

// Constants ------------------------------------------------------------------

export const MIN_QUANTITY = 1;
export const MAX_QUANTITY = 99;
export const MAX_COMMENT_LENGTH = 80;

/** Details given to a product when it is ticked. */
export const NEW_TICKED_ITEM = /** @type {Readonly<TickedItem>} */ (
  Object.freeze({ quantity: MIN_QUANTITY, variantId: "", comment: "" })
);

/** Separates the product id from the variant id in a line key. */
const LINE_KEY_SEPARATOR = "~";

// Line keys ------------------------------------------------------------------

/**
 * Key of a list line: the product id for "Any type" (`eggs`), or the
 * product and variant ids (`milk-brick~whole`). Two people adding different
 * kinds write different keys, so neither overwrites the other.
 * @param {string} productId - Product id.
 * @param {string} variantId - Variant id ("" for "Any type").
 * @returns {string} Line key.
 */
export function lineKey(productId, variantId) {
  if (variantId === "") {
    return productId;
  }
  // MongoDB field names cannot hold "." (and "$" is special). The item keeps
  // the real variant id, so the key never has to be turned back into it.
  return `${productId}${LINE_KEY_SEPARATOR}${variantId.replace(/[.$~]/g, "_")}`;
}

/**
 * Product id of a list line.
 * @param {string} key - Line key.
 * @returns {string} Product id.
 */
export function productIdOfLine(key) {
  return key.split(LINE_KEY_SEPARATOR, 1)[0];
}

/**
 * Put every line under the key its product and variant ask for. Lists saved
 * before a product could have several lines used the product id alone, also
 * when a variant was chosen.
 * @template {{ variantId?: unknown }} T
 * @param {Record<string, T>} items - Items by line key or product id.
 * @returns {Record<string, T>} Items by line key.
 */
export function rekeyLines(items) {
  /** @type {Record<string, T>} */
  const result = {};
  for (const [key, item] of Object.entries(items)) {
    const variantId = typeof item?.variantId === "string" ? item.variantId : "";
    const newKey = lineKey(productIdOfLine(key), variantId);
    // A line already under its own key is newer than one in the old format.
    if (newKey === key || !(newKey in items)) {
      result[newKey] = item;
    }
  }
  return result;
}

/**
 * Ids of the products that have at least one line.
 * @param {TickedItems} ticked - Ticked items.
 * @returns {Set<string>} Product ids.
 */
export function tickedProductIds(ticked) {
  return new Set(Object.keys(ticked).map(productIdOfLine));
}

/**
 * The lines of one product: "Any type" first, then its kinds in catalogue
 * order.
 * @param {TickedItems} ticked - Ticked items.
 * @param {Product} product - The product.
 * @returns {[string, TickedItem][]} Line keys and items.
 */
export function linesOfProduct(ticked, product) {
  const order = ["", ...(product.variants ?? []).map((variant) => variant.id)];
  return Object.entries(ticked)
    .filter(([key]) => productIdOfLine(key) === product.id)
    .sort(([, a], [, b]) => order.indexOf(a.variantId) - order.indexOf(b.variantId));
}

// Ticked items ---------------------------------------------------------------

/**
 * Turn any input into a whole quantity between 1 and 99.
 * @param {unknown} value - Typed or stored value.
 * @returns {number} Valid quantity (1 when the value is not a number).
 */
export function clampQuantity(value) {
  const rounded = Math.round(Number(value));
  if (!Number.isFinite(rounded)) {
    return MIN_QUANTITY;
  }
  return Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, rounded));
}

/**
 * Clean untrusted ticked items (e.g. read from localStorage), and move
 * lines saved in the old format to their line key.
 * @param {unknown} raw - Stored value.
 * @returns {TickedItems} Valid ticked items.
 */
export function sanitizeTicked(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  /** @type {TickedItems} */
  const ticked = {};
  for (const [key, item] of Object.entries(raw)) {
    const details = typeof item === "object" && item !== null ? item : {};
    ticked[key] = {
      quantity: clampQuantity(details.quantity),
      // Ticks saved before variants existed have none.
      variantId: typeof details.variantId === "string" ? details.variantId : "",
      comment: typeof details.comment === "string"
        ? details.comment.slice(0, MAX_COMMENT_LENGTH)
        : "",
    };
  }
  return rekeyLines(ticked);
}

/**
 * Drop ticked items whose product is no longer in the catalogue.
 * @param {TickedItems} ticked - Ticked items.
 * @param {Catalogue} catalogue - Current catalogue.
 * @returns {TickedItems} Ticked items of existing products only.
 */
export function pruneTicked(ticked, catalogue) {
  const productIds = new Set(catalogue.products.map((product) => product.id));
  return Object.fromEntries(
    Object.entries(ticked).filter(([key]) => productIds.has(productIdOfLine(key))),
  );
}

/**
 * Return ticked items with one line's details replaced or removed.
 * @param {TickedItems} ticked - Current ticked items.
 * @param {string} key - Line to change.
 * @param {TickedItem | null} item - New details, or null to untick.
 * @returns {TickedItems} New ticked items.
 */
export function setTickedItem(ticked, key, item) {
  const { [key]: _previous, ...others } = ticked;
  return item === null ? others : { ...others, [key]: item };
}

/**
 * Tap a kind of a ticked product: add its line, or take it off.
 *
 * - The first kind chosen turns the "Any type" line into that kind, keeping
 *   its quantity and comment. Every other kind adds a line of its own.
 * - Taking off the last kind goes back to "Any type": the product stays on
 *   the list until it is unticked.
 * - "Any type" ("") replaces all the kinds with one line, with the details
 *   of the first.
 * @param {TickedItems} ticked - Current ticked items.
 * @param {Product} product - A ticked product.
 * @param {string} variantId - Kind tapped ("" for "Any type").
 * @returns {TickedItems} New ticked items.
 */
export function toggleVariant(ticked, product, variantId) {
  const lines = linesOfProduct(ticked, product);
  if (lines.length === 0) {
    return ticked;
  }
  const anyKey = lineKey(product.id, "");
  const key = lineKey(product.id, variantId);
  if (variantId === "" || (key in ticked && lines.length === 1)) {
    const [, first] = lines[0];
    const others = lines.reduce((rest, [lineToDrop]) => setTickedItem(rest, lineToDrop, null), ticked);
    return setTickedItem(others, anyKey, { ...first, variantId: "" });
  }
  if (key in ticked) {
    return setTickedItem(ticked, key, null);
  }
  const anyItem = ticked[anyKey];
  return setTickedItem(setTickedItem(ticked, anyKey, null), key, { ...(anyItem ?? NEW_TICKED_ITEM), variantId });
}

// Text -----------------------------------------------------------------------

/**
 * Format one list line: `- 3 × Courgettes`, `- Bread (organic)`,
 * `- 2 × Milk (brick), whole (lactose-free)`.
 *
 * The quantity is only written when it is more than 1. The variant follows
 * the name after a comma, so it does not mix with the brackets of the
 * product format or the comment.
 * @param {string} productName - Product name in the list language.
 * @param {TickedItem} item - Quantity and comment.
 * @param {string} [variantName] - Chosen variant in the list language.
 * @returns {string} The line.
 */
export function formatItemLine(productName, item, variantName = "") {
  const quantityPart = item.quantity > 1 ? `${item.quantity} × ` : "";
  const variantPart = variantName ? `, ${variantName}` : "";
  const comment = item.comment.trim();
  const commentPart = comment ? ` (${comment})` : "";
  return `- ${quantityPart}${productName}${variantPart}${commentPart}`;
}

/**
 * Build the plain-text shopping list to paste into WhatsApp.
 *
 * Category names are wrapped in `*...*`, which WhatsApp shows in bold.
 * @param {ShoppingListInput} input - Catalogue, ticks and text options.
 * @returns {string} The text, or "" when nothing is ticked.
 */
export function buildShoppingListText({ catalogue, ticked, language, title, groupByCategory }) {
  const tickedIds = tickedProductIds(ticked);
  const groups = groupProducts(catalogue, language)
    .map((group) => ({
      ...group,
      products: group.products.filter((product) => tickedIds.has(product.id)),
    }))
    .filter((group) => group.products.length > 0);

  if (groups.length === 0) {
    return "";
  }

  const lines = [`🛒 ${title}`];
  if (!groupByCategory) {
    lines.push("");
  }
  for (const group of groups) {
    if (groupByCategory) {
      lines.push("", `*${localizedName(group.category.name, language)}*`);
    }
    for (const product of group.products) {
      const name = localizedName(product.name, language, product.createdIn);
      for (const [, item] of linesOfProduct(ticked, product)) {
        const variant = findVariant(product, item.variantId);
        const variantName = variant ? localizedName(variant.name, language) : "";
        lines.push(formatItemLine(name, item, variantName));
      }
    }
  }
  return lines.join("\n");
}
