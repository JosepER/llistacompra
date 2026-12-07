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

/**
 * Details of one ticked product.
 * @typedef {object} TickedItem
 * @property {number} quantity - How many, from 1 to 99.
 * @property {string} variantId - Chosen variant of the product, e.g.
 *   "whole" for milk; "" when none was chosen.
 * @property {string} comment - Free text, e.g. "organic" (may be "").
 */

/**
 * Ticked products, keyed by product id. A product is ticked when it is a key.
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
 * Clean untrusted ticked items (e.g. read from localStorage).
 * @param {unknown} raw - Stored value.
 * @returns {TickedItems} Valid ticked items.
 */
export function sanitizeTicked(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  /** @type {TickedItems} */
  const ticked = {};
  for (const [productId, item] of Object.entries(raw)) {
    const details = typeof item === "object" && item !== null ? item : {};
    ticked[productId] = {
      quantity: clampQuantity(details.quantity),
      // Ticks saved before variants existed have none.
      variantId: typeof details.variantId === "string" ? details.variantId : "",
      comment: typeof details.comment === "string"
        ? details.comment.slice(0, MAX_COMMENT_LENGTH)
        : "",
    };
  }
  return ticked;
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
    Object.entries(ticked).filter(([productId]) => productIds.has(productId)),
  );
}

/**
 * Return ticked items with one product's details replaced or removed.
 * @param {TickedItems} ticked - Current ticked items.
 * @param {string} productId - Product to change.
 * @param {TickedItem | null} item - New details, or null to untick.
 * @returns {TickedItems} New ticked items.
 */
export function setTickedItem(ticked, productId, item) {
  const { [productId]: _previous, ...others } = ticked;
  return item === null ? others : { ...others, [productId]: item };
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
  const groups = groupProducts(catalogue, language)
    .map((group) => ({
      ...group,
      products: group.products.filter((product) => product.id in ticked),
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
      const item = ticked[product.id];
      const name = localizedName(product.name, language, product.createdIn);
      const variant = findVariant(product, item.variantId);
      const variantName = variant ? localizedName(variant.name, language) : "";
      lines.push(formatItemLine(name, item, variantName));
    }
  }
  return lines.join("\n");
}
