/**
 * Product catalogue: validation of catalogue files and pure functions that
 * return a new catalogue after each change (add, delete, merge...).
 *
 * The catalogue is the list of products that can be ticked. It uses the
 * same format in `data/products.json`, in localStorage and in exported
 * files (SPEC.md, 7.1). No function here mutates its inputs.
 * @module catalogue
 */

import {
  SUPPORTED_LANGUAGES,
  isSupportedLanguage,
  localizedName,
  normalizeForComparison,
} from "./i18n.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./i18n.js").LocalizedName} LocalizedName */

/**
 * A product category, such as "Fruit and vegetables".
 * @typedef {object} Category
 * @property {string} id - Stable identifier, e.g. `"fruit-veg"`.
 * @property {LocalizedName} name - Display name per language.
 */

/**
 * A product that can be ticked.
 * @typedef {object} Product
 * @property {string} id - Stable identifier; `user-<uuid>` for added ones.
 * @property {string} categoryId - Id of the product's category.
 * @property {LocalizedName} name - Display name per language.
 * @property {Language} [createdIn] - Language a user-added product was
 *   created in, used as a name fallback.
 */

/**
 * The whole product catalogue (also the import/export file format).
 * @typedef {object} Catalogue
 * @property {"llistacompra"} app - Marks the file as ours.
 * @property {number} schemaVersion - Format version.
 * @property {Category[]} categories - Categories in display order.
 * @property {Product[]} products - All products.
 */

/**
 * Result of validating untrusted catalogue data.
 * @typedef {{ valid: true, catalogue: Catalogue }
 *   | { valid: false, reason: string }} ValidationResult
 */

/**
 * A category with its products, ready to display.
 * @typedef {object} CategoryGroup
 * @property {Category} category - The category.
 * @property {Product[]} products - Its products, sorted by name.
 */

/**
 * Result of removing a product, kept so the removal can be undone.
 * @typedef {object} RemovalResult
 * @property {Catalogue} catalogue - Catalogue without the product.
 * @property {Product | null} removedProduct - The removed product, if found.
 * @property {number} removedIndex - Its former position, or -1.
 */

// Constants ------------------------------------------------------------------

export const APP_ID = "llistacompra";
export const SCHEMA_VERSION = 1;
export const MAX_NAME_LENGTH = 60;
export const MAX_IMPORT_BYTES = 1_000_000;
export const FALLBACK_CATEGORY_ID = "other";

// Validation -----------------------------------------------------------------

/**
 * Check that a value is a plain object (not null, not an array).
 * @param {unknown} value - Value to check.
 * @returns {value is Record<string, unknown>} True for plain objects.
 */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Keep only the supported, non-empty, trimmed names of a name object.
 * @param {unknown} rawName - Untrusted `name` field.
 * @returns {LocalizedName} Clean name (possibly empty).
 */
function cleanName(rawName) {
  if (!isPlainObject(rawName)) {
    return {};
  }
  /** @type {LocalizedName} */
  const name = {};
  for (const language of SUPPORTED_LANGUAGES) {
    const value = rawName[language];
    if (typeof value === "string" && value.trim() !== "") {
      name[language] = value.trim().slice(0, MAX_NAME_LENGTH);
    }
  }
  return name;
}

/**
 * Check that a value is a non-empty string.
 * @param {unknown} value - Value to check.
 * @returns {value is string} True for non-empty strings.
 */
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Validate and clean untrusted categories.
 * @param {unknown[]} rawCategories - Untrusted `categories` array.
 * @returns {Category[] | string} Clean categories, or an error reason.
 */
function validateCategories(rawCategories) {
  /** @type {Category[]} */
  const categories = [];
  const seenIds = new Set();
  for (const raw of rawCategories) {
    if (!isPlainObject(raw) || !isNonEmptyString(raw.id)) {
      return "A category has no id";
    }
    if (seenIds.has(raw.id)) {
      return `Duplicate category id: ${raw.id}`;
    }
    const name = cleanName(raw.name);
    if (Object.keys(name).length === 0) {
      return `Category ${raw.id} has no name`;
    }
    seenIds.add(raw.id);
    categories.push({ id: raw.id, name });
  }
  return categories;
}

/**
 * Validate and clean untrusted products.
 * @param {unknown[]} rawProducts - Untrusted `products` array.
 * @param {Set<string>} categoryIds - Ids of the valid categories.
 * @returns {Product[] | string} Clean products, or an error reason.
 */
function validateProducts(rawProducts, categoryIds) {
  /** @type {Product[]} */
  const products = [];
  const seenIds = new Set();
  for (const raw of rawProducts) {
    if (!isPlainObject(raw) || !isNonEmptyString(raw.id)) {
      return "A product has no id";
    }
    if (seenIds.has(raw.id)) {
      return `Duplicate product id: ${raw.id}`;
    }
    if (typeof raw.categoryId !== "string" || !categoryIds.has(raw.categoryId)) {
      return `Product ${raw.id} has an unknown category`;
    }
    const name = cleanName(raw.name);
    if (Object.keys(name).length === 0) {
      return `Product ${raw.id} has no name`;
    }
    seenIds.add(raw.id);
    /** @type {Product} */
    const product = { id: raw.id, categoryId: raw.categoryId, name };
    if (isSupportedLanguage(raw.createdIn)) {
      product.createdIn = raw.createdIn;
    }
    products.push(product);
  }
  return products;
}

/**
 * Validate untrusted catalogue data (an imported file, localStorage or the
 * default file) and return a clean copy with only the known fields.
 * @param {unknown} data - Parsed JSON.
 * @returns {ValidationResult} The clean catalogue, or why it was rejected.
 */
export function validateCatalogue(data) {
  if (!isPlainObject(data)) {
    return { valid: false, reason: "Not a JSON object" };
  }
  if (data.app !== APP_ID) {
    return { valid: false, reason: `"app" is not "${APP_ID}"` };
  }
  if (data.schemaVersion !== SCHEMA_VERSION) {
    return { valid: false, reason: "Unsupported schemaVersion" };
  }
  if (!Array.isArray(data.categories) || !Array.isArray(data.products)) {
    return { valid: false, reason: "Missing categories or products" };
  }
  const categories = validateCategories(data.categories);
  if (typeof categories === "string") {
    return { valid: false, reason: categories };
  }
  const categoryIds = new Set(categories.map((category) => category.id));
  const products = validateProducts(data.products, categoryIds);
  if (typeof products === "string") {
    return { valid: false, reason: products };
  }
  return {
    valid: true,
    catalogue: { app: APP_ID, schemaVersion: SCHEMA_VERSION, categories, products },
  };
}

// Display --------------------------------------------------------------------

/**
 * Group products by category for display, sorted by name in one language
 * and optionally filtered by a search text.
 *
 * Categories keep their catalogue order; empty categories are left out.
 * @param {Catalogue} catalogue - The catalogue.
 * @param {Language} language - Language used for names and sorting.
 * @param {string} [searchText] - Only keep products whose name contains it
 *   (case and accents ignored).
 * @returns {CategoryGroup[]} Categories with their products.
 */
export function groupProducts(catalogue, language, searchText = "") {
  // Intl.Collator sorts accented letters where speakers expect them.
  const collator = new Intl.Collator(language, { sensitivity: "base" });
  const query = normalizeForComparison(searchText);

  /**
   * @param {Product} product - Product to name.
   * @returns {string} Product name in the display language.
   */
  const nameOf = (product) =>
    localizedName(product.name, language, product.createdIn);

  return catalogue.categories
    .map((category) => ({
      category,
      products: catalogue.products
        .filter((product) => product.categoryId === category.id)
        .filter((product) =>
          normalizeForComparison(nameOf(product)).includes(query),
        )
        .sort((first, second) => collator.compare(nameOf(first), nameOf(second))),
    }))
    .filter((group) => group.products.length > 0);
}

// Editing --------------------------------------------------------------------

/**
 * Build a new user-added product.
 * @param {object} options - Product details.
 * @param {string} options.id - Unique id (e.g. `user-<uuid>`).
 * @param {string} options.categoryId - Category id.
 * @param {LocalizedName} options.name - Names typed by the user.
 * @param {Language} options.createdIn - Interface language when created.
 * @returns {Product} The new product.
 */
export function createUserProduct({ id, categoryId, name, createdIn }) {
  return { id, categoryId, name: cleanName(name), createdIn };
}

/**
 * Check whether a category already has a product with this name in the
 * given language (case and accents ignored).
 * @param {Catalogue} catalogue - The catalogue.
 * @param {string} categoryId - Category to look in.
 * @param {string} name - Proposed name.
 * @param {Language} language - Language of the proposed name.
 * @returns {boolean} True when the name is already taken.
 */
export function isDuplicateName(catalogue, categoryId, name, language) {
  const wanted = normalizeForComparison(name);
  return catalogue.products.some(
    (product) =>
      product.categoryId === categoryId &&
      normalizeForComparison(
        localizedName(product.name, language, product.createdIn),
      ) === wanted,
  );
}

/**
 * Add a product at the end of the catalogue.
 * @param {Catalogue} catalogue - Current catalogue.
 * @param {Product} product - Product to add.
 * @returns {Catalogue} New catalogue.
 */
export function addProduct(catalogue, product) {
  return { ...catalogue, products: [...catalogue.products, product] };
}

/**
 * Remove a product, keeping what is needed to undo the removal.
 * @param {Catalogue} catalogue - Current catalogue.
 * @param {string} productId - Id of the product to remove.
 * @returns {RemovalResult} New catalogue and the removed product.
 */
export function removeProduct(catalogue, productId) {
  const removedIndex = catalogue.products.findIndex(
    (product) => product.id === productId,
  );
  if (removedIndex === -1) {
    return { catalogue, removedProduct: null, removedIndex };
  }
  return {
    catalogue: {
      ...catalogue,
      products: catalogue.products.filter((product) => product.id !== productId),
    },
    removedProduct: catalogue.products[removedIndex],
    removedIndex,
  };
}

/**
 * Put a removed product back at its former position (undo).
 * @param {Catalogue} catalogue - Current catalogue.
 * @param {Product} product - Product to restore.
 * @param {number} index - Position it had before removal.
 * @returns {Catalogue} New catalogue.
 */
export function restoreProduct(catalogue, product, index) {
  const products = [...catalogue.products];
  products.splice(index, 0, product);
  return { ...catalogue, products };
}

// Import and export ----------------------------------------------------------

/**
 * Merge an imported catalogue into the current one.
 *
 * New categories and products are added; products whose id already exists
 * take the imported names and category (SPEC.md, 6.4).
 * @param {Catalogue} current - Current catalogue.
 * @param {Catalogue} imported - Validated imported catalogue.
 * @returns {Catalogue} Merged catalogue.
 */
export function mergeCatalogues(current, imported) {
  const currentCategoryIds = new Set(current.categories.map((category) => category.id));
  const newCategories = imported.categories.filter(
    (category) => !currentCategoryIds.has(category.id),
  );

  const importedById = new Map(imported.products.map((product) => [product.id, product]));
  const currentProductIds = new Set(current.products.map((product) => product.id));
  const updatedProducts = current.products.map(
    (product) => importedById.get(product.id) ?? product,
  );
  const newProducts = imported.products.filter(
    (product) => !currentProductIds.has(product.id),
  );

  return {
    ...current,
    categories: [...current.categories, ...newCategories],
    products: [...updatedProducts, ...newProducts],
  };
}

/**
 * Build the object written to an exported JSON file.
 * @param {Catalogue} catalogue - Catalogue to export.
 * @param {Date} exportedAt - Export time.
 * @returns {Catalogue & { exportedAt: string }} File content.
 */
export function toExportFile(catalogue, exportedAt) {
  return {
    app: APP_ID,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: exportedAt.toISOString(),
    categories: catalogue.categories,
    products: catalogue.products,
  };
}

/**
 * Name of an exported file, e.g. `llistacompra-products-2026-12-06.json`.
 * @param {Date} date - Export date (local time).
 * @returns {string} File name.
 */
export function exportFileName(date) {
  const pad = (/** @type {number} */ value) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${APP_ID}-products-${day}.json`;
}
