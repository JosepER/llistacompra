/**
 * Loading the shared catalogue from `data/products.json` and
 * `server/seed/tags.json` (plan, section 4: the file becomes the seed, then
 * the database is the source of truth).
 *
 * Safe to run again: categories and tags are updated; products that exist
 * get the file's names, category and variants (a fix reaches every
 * household), but keep the tags, starter flag and status the admin set.
 * With `onlyNew`, products that exist are not touched at all.
 * @module server/seed
 */

import { validateCatalogue } from "../../js/catalogue.js";
import { col } from "./store.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./store.js").Db} Db */

/**
 * Contents of `server/seed/tags.json`.
 * @typedef {object} TagSeed
 * @property {{ id: string, kind: string, name: Record<string, string> }[]} tags
 *   - Tag vocabulary.
 * @property {Record<string, string[]>} productTags - Tags of seed products.
 */

// Seeding --------------------------------------------------------------------

/**
 * Load the catalogue file and tags into the database.
 * @param {Db} db - Database.
 * @param {unknown} catalogueFile - Parsed `data/products.json`.
 * @param {TagSeed} tagSeed - Parsed `server/seed/tags.json`.
 * @param {Date} now - Current time.
 * @param {{ onlyNew?: boolean }} [options] - `onlyNew`: add the products
 *   the database lacks and change nothing else, so names and kinds edited
 *   on the admin page stay. Households are told about the new ones.
 * @returns {Promise<{ categories: number, products: number, tags: number }>}
 *   How many of each were written.
 * @throws {Error} When the catalogue file is invalid.
 */
export async function seedCatalogue(db, catalogueFile, tagSeed, now, { onlyNew = false } = {}) {
  const result = validateCatalogue(catalogueFile);
  if (!result.valid) {
    throw new Error(`Invalid catalogue file: ${result.reason}`);
  }
  const { categories, products } = result.catalogue;
  if (onlyNew) {
    return addNewProducts(db, products, tagSeed, now);
  }

  for (const [position, category] of categories.entries()) {
    await col(db, "categories").updateOne(
      { _id: category.id },
      { $set: { name: category.name, position } },
      { upsert: true },
    );
  }
  for (const tag of tagSeed.tags) {
    await col(db, "tags").updateOne({ _id: tag.id }, { $set: { kind: tag.kind, name: tag.name } }, { upsert: true });
  }
  for (const [position, product] of products.entries()) {
    await col(db, "products").updateOne(
      { _id: product.id },
      {
        $set: {
          categoryId: product.categoryId,
          name: product.name,
          variants: product.variants ?? [],
          position,
          updatedAt: now,
        },
        // Seed products are not "new": households start with them.
        $setOnInsert: { ...firstFields(product.id, tagSeed, now), publishedAt: new Date(0) },
      },
      { upsert: true },
    );
  }
  return { categories: categories.length, products: products.length, tags: tagSeed.tags.length };
}

/**
 * Fields a product only gets when it is created.
 * @param {string} productId - Product id.
 * @param {TagSeed} tagSeed - Tags of the seed products.
 * @param {Date} now - Current time.
 * @returns {Record<string, unknown>} Fields.
 */
function firstFields(productId, tagSeed, now) {
  return {
    tags: tagSeed.productTags[productId] ?? [],
    starter: true,
    status: "public",
    createdBy: null,
    createdByHousehold: null,
    createdIn: null,
    createdAt: now,
  };
}

/**
 * Add the products of the file that the database does not have.
 * @param {Db} db - Database.
 * @param {import("../../js/catalogue.js").Product[]} products - Products of
 *   the file, in order.
 * @param {TagSeed} tagSeed - Tags of the seed products.
 * @param {Date} now - Current time.
 * @returns {Promise<{ categories: number, products: number, tags: number }>}
 *   How many of each were written.
 */
async function addNewProducts(db, products, tagSeed, now) {
  let added = 0;
  for (const [position, product] of products.entries()) {
    const { upsertedCount } = await col(db, "products").updateOne(
      { _id: product.id },
      {
        $setOnInsert: {
          categoryId: product.categoryId,
          name: product.name,
          variants: product.variants ?? [],
          position,
          updatedAt: now,
          ...firstFields(product.id, tagSeed, now),
          publishedAt: now,
        },
      },
      { upsert: true },
    );
    added += upsertedCount;
  }
  return { categories: 0, products: added, tags: 0 };
}
