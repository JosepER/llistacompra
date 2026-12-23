/**
 * The two writes that change the shared catalogue: edit (and publish) a
 * product, and merge one product into another. The admin's own buttons
 * and approved proposals of the catalogue agents both go through here, so
 * there is one set of checks and every change lands in the activity log
 * (docs/CATALOGUE_AGENTS_PLAN.md, sections 5 and 6.3).
 * @module server/curation/apply
 */

import { validateProduct } from "../../../js/catalogue.js";
import { SUPPORTED_LANGUAGES } from "../../../js/i18n.js";
import { clampQuantity, findSameLine, keyForItem, lineSuffix, productIdOfLine, rekeyLines } from "../../../js/shopping-list.js";
import { HttpError } from "../http.js";
import { audit } from "../log.js";
import { col, isSafeProductId, loadCategories, toAppProduct } from "../store.js";

// Types ----------------------------------------------------------------------

/** @typedef {Record<string, any>} Doc */
/** @typedef {{ collection: (name: string) => any }} Db */
/** @typedef {import("../log.js").Via} Via */

/**
 * Who makes a change.
 * @typedef {object} Actor
 * @property {string} user - Admin's user id.
 * @property {Via} [via] - The approved proposal, or null for a manual edit.
 */

/** Fields the activity log compares before and after an edit. */
const EDITABLE_FIELDS = Object.freeze(["categoryId", "name", "variants", "tags", "starter", "status"]);

// Edit -----------------------------------------------------------------------

/**
 * Only the fields that differ, as `{ before, after }`.
 * @param {Doc} before - Product before.
 * @param {Doc} after - Product after.
 * @returns {{ before: Doc, after: Doc }} The changed fields.
 */
function changedFields(before, after) {
  /** @type {{ before: Doc, after: Doc }} */
  const diff = { before: {}, after: {} };
  for (const field of EDITABLE_FIELDS) {
    if (JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null)) {
      diff.before[field] = before[field] ?? null;
      diff.after[field] = after[field] ?? null;
    }
  }
  return diff;
}

/**
 * Edit a product, and publish it when `fields.status` is "public". Every
 * household that has it sees the change, since they all point to the same
 * document.
 * @param {Db} db - Database.
 * @param {Date} now - Current time.
 * @param {Doc} doc - The stored product (not merged).
 * @param {Doc} fields - Untrusted fields to change: `name`, `categoryId`,
 *   `variants`, `tags`, `starter`, `status`.
 * @param {Actor} actor - Who changes it.
 * @returns {Promise<Doc>} The product as the admin API shows it.
 * @throws {HttpError} 400 when a field is invalid, or a language is
 *   missing for publishing.
 */
export async function updateProduct(db, now, doc, fields, { user, via = null }) {
  const categories = await loadCategories(db);
  const validated = validateProduct(
    {
      id: doc._id,
      categoryId: fields.categoryId ?? doc.categoryId,
      name: fields.name ?? doc.name,
      variants: fields.variants ?? doc.variants,
      createdIn: doc.createdIn,
    },
    new Set(categories.map((category) => category.id)),
  );
  if (typeof validated === "string") {
    throw new HttpError(400, "bad_product", validated);
  }
  const tagIds = new Set((await col(db, "tags").find({}).toArray()).map((/** @type {Doc} */ tag) => tag._id));
  const tags = fields.tags ?? doc.tags ?? [];
  if (!Array.isArray(tags) || !tags.every((tag) => tagIds.has(tag))) {
    throw new HttpError(400, "bad_tags", "Unknown tag");
  }

  /** @type {Doc} */
  const changes = {
    categoryId: validated.categoryId,
    name: validated.name,
    variants: validated.variants ?? [],
    tags,
    starter: typeof fields.starter === "boolean" ? fields.starter : Boolean(doc.starter),
    updatedAt: now,
    updatedBy: user,
    updatedVia: via ? "proposal" : "admin",
  };
  const publishing = fields.status === "public" && doc.status === "suggested";
  if (publishing) {
    const missing = SUPPORTED_LANGUAGES.filter((language) => !validated.name[language]);
    if (missing.length > 0) {
      throw new HttpError(400, "translations_missing", `Add the names in: ${missing.join(", ")}`);
    }
    changes.status = "public";
    changes.publishedAt = now;
  }
  await col(db, "products").updateOne({ _id: doc._id }, { $set: changes });

  const after = { ...doc, ...changes };
  const diff = changedFields(doc, after);
  if (Object.keys(diff.after).length > 0) {
    await audit(db, now, publishing ? "product.publish" : "product.edit", { user, productId: doc._id, via, ...diff });
  }
  return { ...toAppProduct(after), tags, status: after.status };
}

// Merge ----------------------------------------------------------------------

/**
 * Work out where a duplicate's lines go in one list. Each keeps its kind
 * when the kept product has it too, or becomes `variantId`; otherwise it is
 * "Any type". A line the list already has stays as it is, and two lines
 * that end up the same become one with both quantities.
 * @param {Record<string, Doc>} items - Items of a list.
 * @param {string} duplicateId - Product to fold.
 * @param {Doc} into - Product to keep.
 * @param {string} variantId - Kind every line becomes ("" to match kinds).
 * @returns {{ removedKeys: string[], moved: Record<string, Doc> }} Keys to
 *   take off, and lines to add.
 */
function moveLines(items, duplicateId, into, variantId) {
  const removedKeys = Object.keys(items).filter((key) => productIdOfLine(key) === duplicateId);
  const current = rekeyLines(Object.fromEntries(Object.entries(items).filter(([, item]) => !item.removed)));
  /** @type {Record<string, Doc>} */
  const moved = {};
  for (const oldKey of removedKeys) {
    const old = items[oldKey];
    if (old.removed) {
      continue;
    }
    const hasKind = (into.variants ?? []).some((/** @type {Doc} */ variant) => variant.id === old.variantId);
    const item = { ...old, variantId: variantId || (hasKind ? old.variantId : "") };
    if (findSameLine(current, into._id, item) !== null) {
      continue;
    }
    const key = keyForItem({ ...current, ...moved }, into._id, item, lineSuffix(oldKey));
    moved[key] = moved[key] ? { ...moved[key], quantity: clampQuantity(moved[key].quantity + item.quantity) } : item;
  }
  return { removedKeys, moved };
}

/**
 * `$unset` of some list items.
 * @param {string[]} keys - Line keys.
 * @returns {Record<string, "">} Dotted paths.
 */
function unsetItems(keys) {
  return Object.fromEntries(keys.map((key) => [`items.${key}`, ""]));
}

/**
 * `$set` of some list items.
 * @param {Record<string, Doc>} items - Items by line key.
 * @returns {Record<string, Doc>} Dotted paths.
 */
function setItems(items) {
  return Object.fromEntries(Object.entries(items).map(([key, item]) => [`items.${key}`, item]));
}

/**
 * Fold a duplicate into a public product. Every household that had the
 * duplicate gets the other product instead, and ticks move with it.
 * @param {Db} db - Database.
 * @param {Date} now - Current time.
 * @param {unknown} duplicateId - Product to fold (untrusted).
 * @param {unknown} intoId - Public product to keep (untrusted).
 * @param {Actor & { variantId?: string }} actor - Who merges; with
 *   `variantId`, list items move as that kind of the target (merge as a
 *   variant), otherwise as the same kind when it has it, or "any type".
 * @returns {Promise<{ ok: true, movedHouseholds: number }>} How many
 *   households had the duplicate.
 * @throws {HttpError} 400 for bad ids, 404 when a product is missing or
 *   the target is not public.
 */
export async function mergeProducts(db, now, duplicateId, intoId, { user, via = null, variantId = "" }) {
  if (typeof duplicateId !== "string" || typeof intoId !== "string" || intoId === duplicateId || !isSafeProductId(duplicateId)) {
    throw new HttpError(400, "bad_request", "intoId must be another product");
  }
  const [duplicate, into] = await Promise.all([
    col(db, "products").findOne({ _id: duplicateId, status: { $ne: "merged" } }),
    col(db, "products").findOne({ _id: intoId, status: "public" }),
  ]);
  if (!duplicate || !into) {
    throw new HttpError(404, "not_found", "Both products must exist; the target must be public");
  }

  const refs = await col(db, "householdProducts").find({ productId: duplicateId }).toArray();
  for (const ref of refs) {
    const hasTarget = await col(db, "householdProducts").findOne({ householdId: ref.householdId, productId: intoId });
    if (hasTarget) {
      await col(db, "householdProducts").deleteOne({ _id: ref._id });
    } else {
      await col(db, "householdProducts").updateOne({ _id: ref._id }, { $set: { productId: intoId } });
    }
  }

  // A list can hold several lines of the duplicate, and a query cannot ask
  // for keys that start with its id. There is one short list per household
  // and merging is rare, so all of them are read.
  const hasDuplicate = (/** @type {Doc} */ list) =>
    Object.keys(list.items ?? {}).some((key) => productIdOfLine(key) === duplicateId);
  const lists = (await col(db, "lists").find({}).toArray()).filter(hasDuplicate);
  for (const list of lists) {
    const { removedKeys, moved } = moveLines(list.items, duplicateId, into, variantId);
    /** @type {Doc} */
    const update = { $unset: unsetItems(removedKeys), $inc: { version: 1 }, $set: { updatedAt: now, ...setItems(moved) } };
    await col(db, "lists").updateOne({ _id: list._id }, update);
  }

  // Saved lists follow the merge too, so loading one ticks the product
  // the household now has.
  const savedLists = (await col(db, "savedLists").find({}).toArray()).filter(hasDuplicate);
  for (const saved of savedLists) {
    const { removedKeys, moved } = moveLines(saved.items, duplicateId, into, variantId);
    /** @type {Doc} */
    const update = { $unset: unsetItems(removedKeys) };
    if (Object.keys(moved).length > 0) {
      update.$set = setItems(moved);
    }
    await col(db, "savedLists").updateOne({ _id: saved._id }, update);
  }

  await col(db, "products").updateOne(
    { _id: duplicateId },
    {
      $set: {
        status: "merged",
        mergedInto: intoId,
        updatedAt: now,
        updatedBy: user,
        updatedVia: via ? "proposal" : "admin",
      },
    },
  );
  await audit(db, now, "product.merge", {
    user,
    productId: duplicateId,
    via,
    before: { status: duplicate.status, name: duplicate.name },
    after: { status: "merged", mergedInto: intoId, ...(variantId ? { asVariant: variantId } : {}) },
    movedHouseholds: refs.length,
  });
  return { ok: true, movedHouseholds: refs.length };
}

// Variants, categories and tags ----------------------------------------------

/**
 * Give a product a new variant, unless it already has one with that id.
 * @param {Db} db - Database.
 * @param {Date} now - Current time.
 * @param {string} productId - Public product.
 * @param {import("../../../js/catalogue.js").Variant} variant - The kind.
 * @param {Actor} actor - Who adds it.
 * @returns {Promise<void>}
 * @throws {HttpError} 404 when the product is not public.
 */
export async function addVariant(db, now, productId, variant, actor) {
  const doc = await col(db, "products").findOne({ _id: productId, status: "public" });
  if (!doc) {
    throw new HttpError(404, "not_found", "The product to merge into is not a shared product");
  }
  if ((doc.variants ?? []).some((/** @type {Doc} */ existing) => existing.id === variant.id)) {
    return;
  }
  await updateProduct(db, now, doc, { variants: [...(doc.variants ?? []), variant] }, actor);
}

/**
 * Add a category, just before "Other" so that stays last.
 * @param {Db} db - Database.
 * @param {Date} now - Current time.
 * @param {{ id: string, name: Record<string, string> }} category - New
 *   category, already checked.
 * @param {Actor} actor - Who adds it.
 * @returns {Promise<void>}
 * @throws {HttpError} 409 when the id is taken.
 */
export async function createCategory(db, now, category, { user, via = null }) {
  const categories = col(db, "categories");
  if (await categories.findOne({ _id: category.id })) {
    throw new HttpError(409, "category_exists", `There is already a category ${category.id}`);
  }
  const all = await categories.find({}, { sort: { position: 1 } }).toArray();
  const other = all.find((/** @type {Doc} */ doc) => doc._id === "other");
  const last = all.length > 0 ? all[all.length - 1].position + 1 : 0;
  const position = other ? other.position : last;
  if (other) {
    await categories.updateOne({ _id: "other" }, { $set: { position: last } });
  }
  await categories.insertOne({ _id: category.id, name: category.name, position });
  await audit(db, now, "category.create", { user, via, categoryId: category.id, after: { name: category.name } });
}

/**
 * Add a tag to the vocabulary.
 * @param {Db} db - Database.
 * @param {Date} now - Current time.
 * @param {{ id: string, kind: string, name: Record<string, string> }} tag
 *   - New tag, already checked.
 * @param {Actor} actor - Who adds it.
 * @returns {Promise<void>}
 * @throws {HttpError} 409 when the id is taken.
 */
export async function createTag(db, now, tag, { user, via = null }) {
  if (await col(db, "tags").findOne({ _id: tag.id })) {
    throw new HttpError(409, "tag_exists", `There is already a tag ${tag.id}`);
  }
  await col(db, "tags").insertOne({ _id: tag.id, kind: tag.kind, name: tag.name });
  await audit(db, now, "tag.create", { user, via, tagId: tag.id, after: { kind: tag.kind, name: tag.name } });
}
