/**
 * Loading the shared catalogue from `data/products.json` and
 * `server/seed/tags.json` (plan, section 4: the file becomes the seed, then
 * the database is the source of truth).
 *
 * Safe to run again: categories and tags are updated; products that exist
 * get the file's names, category and variants (a fix reaches every
 * household), but keep the tags, starter flag and status the admin set.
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
 * @returns {Promise<{ categories: number, products: number, tags: number }>}
 *   How many of each were written.
 * @throws {Error} When the catalogue file is invalid.
 */
export async function seedCatalogue(db, catalogueFile, tagSeed, now) {
  const result = validateCatalogue(catalogueFile);
  if (!result.valid) {
    throw new Error(`Invalid catalogue file: ${result.reason}`);
  }
  const { categories, products } = result.catalogue;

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
        $setOnInsert: {
          tags: tagSeed.productTags[product.id] ?? [],
          starter: true,
          status: "public",
          createdBy: null,
          createdByHousehold: null,
          createdIn: null,
          createdAt: now,
          // Seed products are not "new": households start with them.
          publishedAt: new Date(0),
        },
      },
      { upsert: true },
    );
  }
  return { categories: categories.length, products: products.length, tags: tagSeed.tags.length };
}
