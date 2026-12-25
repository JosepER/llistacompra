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
 * One kind of a product the user can pick, e.g. "whole" for milk.
 * @typedef {object} Variant
 * @property {string} id - Identifier, unique within its product.
 * @property {LocalizedName} name - Name per language, written as it reads
 *   after the product name in the list ("whole", "0% fat", "Greek").
 */

/**
 * A product that can be ticked.
 * @typedef {object} Product
 * @property {string} id - Stable identifier; `user-<uuid>` for added ones.
 * @property {string} categoryId - Id of the product's category.
 * @property {LocalizedName} name - Display name per language.
 * @property {Language} [createdIn] - Language a user-added product was
 *   created in, used as a name fallback.
 * @property {Variant[]} [variants] - Kinds the user can choose from; only
 *   on products where the kind matters (schemaVersion 2).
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
 * Result of validating untrusted catalogue data. A valid result always
 * holds a catalogue in the current format; `sourceVersion` says which
 * format the data was written in.
 * @typedef {{ valid: true, catalogue: Catalogue, sourceVersion: number }
 *   | { valid: false, reason: string }} ValidationResult
 */

/**
 * A category with its products, ready to display.
 * @typedef {object} CategoryGroup
 * @property {Category} category - The category.
 * @property {Product[]} products - Its products, sorted by name.
 * @property {number} [hiddenCount] - How many of its products are left out
 *   because they are not ticked (see `showTickedOnly`).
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
/** Format written by this version of the app. */
export const SCHEMA_VERSION = 2;
/**
 * Formats that can still be read. Version 2 added the optional `variants`
 * of a product, so a version 1 file is a valid version 2 file without them.
 */
export const SUPPORTED_SCHEMA_VERSIONS = Object.freeze([1, 2]);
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
 * Validate and clean the untrusted `variants` of one product.
 * @param {unknown} rawVariants - Untrusted `variants` field (may be absent).
 * @param {string} productId - Product id, for the error message.
 * @returns {Variant[] | string} Clean variants ([] when absent), or an
 *   error reason.
 */
function validateVariants(rawVariants, productId) {
  if (rawVariants === undefined) {
    return [];
  }
  if (!Array.isArray(rawVariants)) {
    return `Product ${productId} has invalid variants`;
  }
  /** @type {Variant[]} */
  const variants = [];
  const seenIds = new Set();
  for (const raw of rawVariants) {
    if (!isPlainObject(raw) || !isNonEmptyString(raw.id) || seenIds.has(raw.id)) {
      return `Product ${productId} has a variant without a unique id`;
    }
    const name = cleanName(raw.name);
    if (Object.keys(name).length === 0) {
      return `Variant ${raw.id} of product ${productId} has no name`;
    }
    seenIds.add(raw.id);
    variants.push({ id: raw.id, name });
  }
  return variants;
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
    const variants = validateVariants(raw.variants, raw.id);
    if (typeof variants === "string") {
      return variants;
    }
    seenIds.add(raw.id);
    /** @type {Product} */
    const product = { id: raw.id, categoryId: raw.categoryId, name };
    if (isSupportedLanguage(raw.createdIn)) {
      product.createdIn = raw.createdIn;
    }
    if (variants.length > 0) {
      product.variants = variants;
    }
    products.push(product);
  }
  return products;
}

/**
 * Validate and clean one untrusted product (e.g. a product sent to the
 * alpha server), with the same rules as a catalogue file.
 * @param {unknown} raw - Untrusted product.
 * @param {Set<string>} categoryIds - Ids of the valid categories.
 * @returns {Product | string} Clean product, or an error reason.
 */
export function validateProduct(raw, categoryIds) {
  const products = validateProducts([raw], categoryIds);
  return typeof products === "string" ? products : products[0];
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
  const sourceVersion = Number(data.schemaVersion);
  if (!SUPPORTED_SCHEMA_VERSIONS.includes(sourceVersion)) {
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
    sourceVersion,
  };
}

// Upgrades -------------------------------------------------------------------

/**
 * Default products that version 2 added, given to catalogues saved with
 * version 1 so existing users see them without restoring the defaults.
 */
const PRODUCTS_ADDED_IN_V2 = Object.freeze(["skyr"]);

/**
 * Bring a catalogue saved by an older version up to date with the default
 * catalogue, without losing the user's own changes.
 *
 * From version 1: products that exist in the defaults get their variants,
 * and the products new in version 2 are added unless the user already has
 * them. Names, categories and user-added products are left as they are.
 * @param {Catalogue} saved - Validated saved catalogue.
 * @param {number} sourceVersion - Format the catalogue was saved in.
 * @param {Catalogue} defaults - Validated default catalogue.
 * @returns {Catalogue} Upgraded catalogue (the same object when current).
 */
export function upgradeCatalogue(saved, sourceVersion, defaults) {
  if (sourceVersion >= SCHEMA_VERSION) {
    return saved;
  }
  const defaultsById = new Map(defaults.products.map((product) => [product.id, product]));
  const savedIds = new Set(saved.products.map((product) => product.id));
  const savedCategoryIds = new Set(saved.categories.map((category) => category.id));

  const products = saved.products.map((product) => {
    const variants = defaultsById.get(product.id)?.variants;
    return variants && !product.variants ? { ...product, variants } : product;
  });
  const addedProducts = PRODUCTS_ADDED_IN_V2
    .map((id) => defaultsById.get(id))
    .filter(
      (product) =>
        product !== undefined &&
        !savedIds.has(product.id) &&
        savedCategoryIds.has(product.categoryId),
    );

  return {
    ...saved,
    products: [...products, .../** @type {Product[]} */ (addedProducts)],
  };
}

/**
 * Find a product's variant by id.
 * @param {Product} product - The product.
 * @param {string} variantId - Variant id ("" for none).
 * @returns {Variant | null} The variant, or null when not found.
 */
export function findVariant(product, variantId) {
  if (variantId === "") {
    return null;
  }
  return product.variants?.find((variant) => variant.id === variantId) ?? null;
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

/**
 * Leave out the unticked products of every category that is not open, so
 * the checklist shows what is on the list, not the whole catalogue.
 * Categories stay even when nothing of theirs is shown: tapping one opens
 * it. Each group says how many products it left out.
 * @param {CategoryGroup[]} groups - Categories and their products.
 * @param {object} options - What to keep.
 * @param {Set<string>} options.tickedIds - Ids of the ticked products.
 * @param {Set<string>} options.openCategoryIds - Categories shown whole.
 * @param {Set<string>} [options.keepShownIds] - Products to keep although
 *   not ticked (just unticked, so a slip of the finger can be undone).
 * @returns {CategoryGroup[]} New groups; the input is not changed.
 */
export function showTickedOnly(groups, { tickedIds, openCategoryIds, keepShownIds = new Set() }) {
  return groups.map((group) => {
    if (openCategoryIds.has(group.category.id)) {
      return { ...group, hiddenCount: 0 };
    }
    const products = group.products.filter(
      (product) => tickedIds.has(product.id) || keepShownIds.has(product.id),
    );
    return { ...group, products, hiddenCount: group.products.length - products.length };
  });
}

/**
 * Put some categories before the others, each part keeping its order: the
 * ones with ticked products go first, so what was just said is in view.
 * @param {CategoryGroup[]} groups - Categories and their products.
 * @param {Set<string>} firstIds - Ids of the categories to put first.
 * @returns {CategoryGroup[]} New array; the input is not changed.
 */
export function categoriesFirst(groups, firstIds) {
  const isFirst = (/** @type {CategoryGroup} */ group) => firstIds.has(group.category.id);
  return [...groups.filter(isFirst), ...groups.filter((group) => !isFirst(group))];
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

// Shared catalogue (alpha backend) -------------------------------------------

/**
 * Build a household's checklist from the shared catalogue: the categories,
 * plus the products the household picked, in the catalogue file format.
 *
 * Used by the alpha server (docs/ALPHA_BACKEND_PLAN.md, 4.4). Ids missing
 * from `products` (deleted or merged products) are skipped; the products
 * keep the shared catalogue order, so the checklist sorts as before.
 * @param {object} input - What to combine.
 * @param {Category[]} input.categories - All categories, in display order.
 * @param {Product[]} input.products - Shared products the household can see.
 * @param {Iterable<string>} input.productIds - Ids in the household's
 *   checklist.
 * @returns {Catalogue} The household's catalogue.
 */
export function buildHouseholdCatalogue({ categories, products, productIds }) {
  const wanted = new Set(productIds);
  return {
    app: APP_ID,
    schemaVersion: SCHEMA_VERSION,
    categories,
    products: products.filter((product) => wanted.has(product.id)),
  };
}

/**
 * Check whether a product's name, in any language, or one of its variant
 * names contains a search text (case and accents ignored). Searching all
 * languages lets "llet", "leche" and "milk" find the same product.
 * @param {Product} product - Product to test.
 * @param {string} searchText - Text typed by the user.
 * @returns {boolean} True when it matches (always true for empty text).
 */
export function productMatches(product, searchText) {
  const query = normalizeForComparison(searchText);
  if (query === "") {
    return true;
  }
  const names = [
    ...Object.values(product.name),
    ...(product.variants ?? []).flatMap((variant) => Object.values(variant.name)),
  ];
  return names.some((name) => normalizeForComparison(name).includes(query));
}

/**
 * Find a product whose name in any language equals the given one (case and
 * accents ignored), so a household reuses a shared product instead of
 * creating a copy of it.
 * @param {Product[]} products - Products to look in.
 * @param {string} name - Proposed name.
 * @returns {Product | null} The product with that name, or null.
 */
export function findProductByName(products, name) {
  const wanted = normalizeForComparison(name);
  if (wanted === "") {
    return null;
  }
  return (
    products.find((product) =>
      Object.values(product.name).some(
        (candidate) => normalizeForComparison(candidate) === wanted,
      ),
    ) ?? null
  );
}

// Choosing products (alpha backend) ------------------------------------------

/**
 * How many products of a category are chosen, out of how many, so the
 * "Select categories" view can tick, half-tick or untick the category.
 * @param {Product[]} products - Products offered to the household.
 * @param {string} categoryId - Category to count.
 * @param {Set<string>} selected - Ids currently chosen.
 * @returns {{ chosen: number, total: number }} The counts.
 */
export function countChosenInCategory(products, categoryId, selected) {
  const inCategory = products.filter((product) => product.categoryId === categoryId);
  const chosen = inCategory.filter((product) => selected.has(product.id)).length;
  return { chosen, total: inCategory.length };
}

/**
 * Choose or leave out every product of a category at once.
 * @param {Product[]} products - Products offered to the household.
 * @param {string} categoryId - Category to change.
 * @param {Set<string>} selected - Ids currently chosen (not changed).
 * @param {boolean} isChosen - True to choose them all, false to leave them out.
 * @returns {Set<string>} The new chosen ids.
 */
export function setCategoryChosen(products, categoryId, selected, isChosen) {
  const next = new Set(selected);
  for (const product of products) {
    if (product.categoryId !== categoryId) {
      continue;
    }
    if (isChosen) {
      next.add(product.id);
    } else {
      next.delete(product.id);
    }
  }
  return next;
}

/**
 * Leave out every product that has one of the given tags, for group choices
 * such as "Leave out meat and fish". Tags cross categories (a ready meal can
 * hold meat), which is why this is not a category choice.
 * @param {(Product & { tags?: string[] })[]} products - Products offered to
 *   the household, with their tags.
 * @param {Set<string>} selected - Ids currently chosen (not changed).
 * @param {readonly string[]} tags - Tags whose products are left out.
 * @returns {Set<string>} The new chosen ids.
 */
export function leaveOutTagged(products, selected, tags) {
  const next = new Set(selected);
  for (const product of products) {
    if ((product.tags ?? []).some((tag) => tags.includes(tag))) {
      next.delete(product.id);
    }
  }
  return next;
}

// Import and export ----------------------------------------------------------

/**
 * Merge an imported catalogue into the current one.
 *
 * New categories and products are added; products whose id already exists
 * take the imported names and category, and the imported variants when
 * the file has any for them (SPEC.md, 6.4).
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
  const updatedProducts = current.products.map((product) => {
    const importedProduct = importedById.get(product.id);
    if (!importedProduct) {
      return product;
    }
    // A file written before variants existed (version 1) has none: keep
    // the current ones rather than dropping them.
    return importedProduct.variants || !product.variants
      ? importedProduct
      : { ...importedProduct, variants: product.variants };
  });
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
