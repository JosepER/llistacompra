/**
 * The shared catalogue as a household sees it: its checklist, searching
 * and browsing products, adding and removing them, suggesting new products
 * and importing a catalogue file (plan, 4.3, 4.4 and 5.2).
 * @module server/routes/catalogue
 */

import { findProductByName, productMatches, validateCatalogue, validateProduct } from "../../../js/catalogue.js";
import { isSupportedLanguage } from "../../../js/i18n.js";
import { productIdOfLine } from "../../../js/shopping-list.js";
import { randomId } from "../crypto.js";
import { HttpError, json } from "../http.js";
import { audit } from "../log.js";
import {
  addToChecklist,
  col,
  findVisibleProduct,
  loadCategories,
  loadChecklistIds,
  loadCurrentList,
  loadHouseholdCatalogue,
  loadVisibleProducts,
  toAppProduct,
} from "../store.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {import("../../../js/catalogue.js").Product} Product */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** Products a household created sort after the shared ones. */
export const SUGGESTED_PRODUCT_POSITION = 100_000;

/** Most products one household may have waiting for review. */
export const MAX_PRIVATE_PRODUCTS = 200;

// Helpers --------------------------------------------------------------------

/**
 * A product as listed by search and browse: the catalogue fields plus what
 * the app needs to offer it.
 * @param {Doc} doc - Stored product.
 * @param {Set<string>} checklistIds - Ids in the household's checklist.
 * @param {Date} seenAt - When the household last looked at new products.
 * @returns {object} Listed product.
 */
function toListedProduct(doc, checklistIds, seenAt) {
  return {
    ...toAppProduct(doc),
    tags: doc.tags ?? [],
    status: doc.status,
    inChecklist: checklistIds.has(doc._id),
    isNew: doc.status === "public" && doc.publishedAt > seenAt,
  };
}

/**
 * Public products published since the household last looked, that it does
 * not have yet.
 * @param {Doc[]} products - Visible products.
 * @param {Set<string>} checklistIds - Ids in the checklist.
 * @param {Date} seenAt - Last look.
 * @returns {Doc[]} New products.
 */
function newProducts(products, checklistIds, seenAt) {
  return products.filter(
    (product) => product.status === "public" && product.publishedAt > seenAt && !checklistIds.has(product._id),
  );
}

/**
 * The household of the logged-in user.
 * @param {Context} ctx - Request context.
 * @returns {Promise<Doc>} Household document.
 */
async function currentHousehold(ctx) {
  const household = await col(ctx.db, "households").findOne({ _id: currentUser(ctx).householdId });
  if (!household) {
    throw new HttpError(404, "not_found", "Household not found");
  }
  return household;
}

/**
 * Create a product suggested by a household: `suggested` (visible only to that
 * household) until the admin reviews it (plan, 4.4).
 * @param {Context} ctx - Request context.
 * @param {Product} product - Validated product (its id is replaced).
 * @param {string} createdIn - Language the name was typed in.
 * @returns {Promise<Doc>} The stored product.
 * @throws {HttpError} 409 when the household has too many waiting.
 */
async function createSuggestedProduct(ctx, product, createdIn) {
  const user = currentUser(ctx);
  const waiting = await col(ctx.db, "products").countDocuments({
    status: "suggested",
    createdByHousehold: user.householdId,
  });
  if (waiting >= MAX_PRIVATE_PRODUCTS) {
    throw new HttpError(409, "too_many_products", "Too many products waiting for review");
  }
  const doc = {
    _id: `p-${randomId()}`,
    categoryId: product.categoryId,
    name: product.name,
    variants: product.variants ?? [],
    tags: [],
    starter: false,
    status: "suggested",
    position: SUGGESTED_PRODUCT_POSITION,
    createdBy: user._id,
    createdByHousehold: user.householdId,
    createdIn,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    publishedAt: null,
  };
  await col(ctx.db, "products").insertOne(doc);
  await audit(ctx.db, ctx.now, "product.suggest", { user: currentUser(ctx)._id, productId: doc._id, after: { name: doc.name } });
  return doc;
}

// Checklist ------------------------------------------------------------------

/**
 * `GET catalogue`: the household's checklist in the catalogue file format,
 * plus how many new shared products it could look at.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ catalogue, newProductCount }`.
 */
async function getCatalogue(ctx) {
  const household = await currentHousehold(ctx);
  const [catalogue, products, checklistIds] = await Promise.all([
    loadHouseholdCatalogue(ctx.db, household._id),
    loadVisibleProducts(ctx.db, household._id),
    loadChecklistIds(ctx.db, household._id),
  ]);
  return {
    catalogue,
    newProductCount: newProducts(products, checklistIds, household.productsSeenAt).length,
  };
}

/**
 * `GET products?q=`: every product the household can add (public ones and
 * its own suggestions), optionally filtered by a name in any language.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ categories, tags, products }`.
 */
async function listProducts(ctx) {
  const household = await currentHousehold(ctx);
  const query = (ctx.url.searchParams.get("q") ?? "").slice(0, 60);
  const [categories, tags, products, checklistIds] = await Promise.all([
    loadCategories(ctx.db),
    col(ctx.db, "tags").find({}, { sort: { kind: 1, _id: 1 } }).toArray(),
    loadVisibleProducts(ctx.db, household._id),
    loadChecklistIds(ctx.db, household._id),
  ]);
  return {
    categories,
    tags: tags.map((/** @type {Doc} */ tag) => ({ id: tag._id, kind: tag.kind, name: tag.name })),
    products: products
      .filter((product) => productMatches(toAppProduct(product), query))
      .map((product) => toListedProduct(product, checklistIds, household.productsSeenAt)),
  };
}

/**
 * `GET products/new`: shared products published since the household last
 * looked. New products are only offered, never added on their own.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ products }`.
 */
async function listNewProducts(ctx) {
  const household = await currentHousehold(ctx);
  const [products, checklistIds] = await Promise.all([
    loadVisibleProducts(ctx.db, household._id),
    loadChecklistIds(ctx.db, household._id),
  ]);
  return {
    products: newProducts(products, checklistIds, household.productsSeenAt).map((product) =>
      toListedProduct(product, checklistIds, household.productsSeenAt),
    ),
  };
}

/**
 * `POST products/new/seen`: the household has looked at the new products.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ ok: true }>} Done.
 */
async function markNewProductsSeen(ctx) {
  const household = await currentHousehold(ctx);
  await col(ctx.db, "households").updateOne({ _id: household._id }, { $set: { productsSeenAt: ctx.now } });
  return { ok: true };
}

/**
 * `POST checklist/:productId`: add a product to the household's checklist.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ product }` in the catalogue format.
 */
async function addChecklistProduct(ctx) {
  const user = currentUser(ctx);
  const product = await findVisibleProduct(ctx.db, user.householdId, ctx.params.productId);
  if (!product) {
    throw new HttpError(404, "not_found", "Product not found");
  }
  await addToChecklist(ctx.db, user.householdId, [product._id], user._id, ctx.now);
  return { product: toAppProduct(product) };
}

/**
 * `DELETE checklist/:productId`: remove a product from the checklist (and
 * its lines on the list). The product stays in the shared catalogue.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ ok: true }>} Done.
 */
async function removeChecklistProduct(ctx) {
  const user = currentUser(ctx);
  const { productId } = ctx.params;
  await col(ctx.db, "householdProducts").deleteOne({ householdId: user.householdId, productId });
  const list = await loadCurrentList(ctx.db, user.householdId, ctx.now);
  const keys = Object.keys(list.items ?? {}).filter((key) => productIdOfLine(key) === productId);
  if (keys.length > 0) {
    await col(ctx.db, "lists").updateOne(
      { _id: list._id },
      { $unset: Object.fromEntries(keys.map((key) => [`items.${key}`, ""])), $inc: { version: 1 }, $set: { updatedAt: ctx.now } },
    );
  }
  return { ok: true };
}

/**
 * `POST checklist/choose`: set the whole checklist at once ("Choose your
 * products"). Unknown or invisible ids are ignored. Also counts as having
 * looked at the new products.
 * @param {Context} ctx - Request context; body `{ productIds }`.
 * @returns {Promise<object>} `{ catalogue }`.
 */
async function chooseProducts(ctx) {
  const user = currentUser(ctx);
  const { productIds } = ctx.body;
  if (!Array.isArray(productIds) || productIds.length > 5000) {
    throw new HttpError(400, "bad_request", "productIds must be an array");
  }
  const visible = await loadVisibleProducts(ctx.db, user.householdId);
  const visibleIds = new Set(visible.map((product) => product._id));
  const wanted = new Set(productIds.filter((id) => visibleIds.has(id)));
  const current = await loadChecklistIds(ctx.db, user.householdId);

  const removed = [...current].filter((id) => !wanted.has(id));
  if (removed.length > 0) {
    await col(ctx.db, "householdProducts").deleteMany({ householdId: user.householdId, productId: { $in: removed } });
  }
  await addToChecklist(ctx.db, user.householdId, wanted, user._id, ctx.now);
  await col(ctx.db, "households").updateOne({ _id: user.householdId }, { $set: { productsSeenAt: ctx.now } });
  return { catalogue: await loadHouseholdCatalogue(ctx.db, user.householdId) };
}

// Suggesting products --------------------------------------------------------

/**
 * `POST products`: add a product by name. When the shared catalogue
 * already has a product with that name (in any language) the household
 * gets that one; otherwise a suggested product is created and waits for the
 * admin's review.
 * @param {Context} ctx - Request context; body `{ categoryId, name,
 *   variants?, createdIn }`.
 * @returns {Promise<Response>} 201 `{ product, existing }`.
 */
async function createProduct(ctx) {
  const user = currentUser(ctx);
  const categories = await loadCategories(ctx.db);
  const validated = validateProduct(
    { id: "new", categoryId: ctx.body.categoryId, name: ctx.body.name, variants: ctx.body.variants },
    new Set(categories.map((category) => category.id)),
  );
  if (typeof validated === "string") {
    throw new HttpError(400, "bad_product", validated);
  }
  const createdIn = isSupportedLanguage(ctx.body.createdIn) ? ctx.body.createdIn : "en";

  const visible = (await loadVisibleProducts(ctx.db, user.householdId)).map(toAppProduct);
  const checklistIds = await loadChecklistIds(ctx.db, user.householdId);
  const typedName = validated.name[createdIn] ?? Object.values(validated.name)[0] ?? "";
  const existing = findProductByName(visible, typedName);
  if (existing && checklistIds.has(existing.id)) {
    throw new HttpError(409, "duplicate", "This product is already in the checklist", { productId: existing.id });
  }
  if (existing) {
    await addToChecklist(ctx.db, user.householdId, [existing.id], user._id, ctx.now);
    return json({ product: existing, existing: true }, 201);
  }
  const doc = await createSuggestedProduct(ctx, validated, createdIn);
  await addToChecklist(ctx.db, user.householdId, [doc._id], user._id, ctx.now);
  return json({ product: toAppProduct(doc), existing: false }, 201);
}

/**
 * `PATCH products/:productId`: edit a product the household suggested and
 * that is still waiting for review. Shared products are edited by the
 * admin only.
 * @param {Context} ctx - Request context; body `{ name?, categoryId?,
 *   variants? }`.
 * @returns {Promise<object>} `{ product }`.
 */
async function editSuggestedProduct(ctx) {
  const user = currentUser(ctx);
  const doc = await col(ctx.db, "products").findOne({
    _id: ctx.params.productId,
    status: "suggested",
    createdByHousehold: user.householdId,
  });
  if (!doc) {
    throw new HttpError(404, "not_found", "Only your own products waiting for review can be edited");
  }
  const categories = await loadCategories(ctx.db);
  const validated = validateProduct(
    {
      id: doc._id,
      categoryId: ctx.body.categoryId ?? doc.categoryId,
      name: ctx.body.name ?? doc.name,
      variants: ctx.body.variants ?? doc.variants,
    },
    new Set(categories.map((category) => category.id)),
  );
  if (typeof validated === "string") {
    throw new HttpError(400, "bad_product", validated);
  }
  const changes = {
    categoryId: validated.categoryId,
    name: validated.name,
    variants: validated.variants ?? [],
    updatedAt: ctx.now,
  };
  await col(ctx.db, "products").updateOne({ _id: doc._id }, { $set: changes });
  await audit(ctx.db, ctx.now, "product.edit_suggested", { user: currentUser(ctx)._id, productId: doc._id });
  return { product: toAppProduct({ ...doc, ...changes }) };
}

// Import ---------------------------------------------------------------------

/**
 * `POST catalogue/import`: bring a catalogue file (an export, or the
 * products saved on this device) into the account. Products the shared
 * catalogue knows, by id or by name, join the checklist; the others become
 * suggestions of this household. Returns how ids changed, so the app can
 * move the device's ticks over.
 * @param {Context} ctx - Request context; body `{ file, mode }` with mode
 *   "replace" or "merge".
 * @returns {Promise<object>} `{ catalogue, idMap }`.
 */
async function importCatalogue(ctx) {
  const user = currentUser(ctx);
  const { file, mode } = ctx.body;
  if (mode !== "replace" && mode !== "merge") {
    throw new HttpError(400, "bad_request", "mode must be replace or merge");
  }
  const result = validateCatalogue(file);
  if (!result.valid) {
    throw new HttpError(400, "invalid_catalogue", result.reason);
  }

  const categoryIds = new Set((await loadCategories(ctx.db)).map((category) => category.id));
  const visibleDocs = await loadVisibleProducts(ctx.db, user.householdId);
  const visible = visibleDocs.map(toAppProduct);
  const visibleIds = new Set(visible.map((product) => product.id));
  /** @type {Record<string, string>} */
  const idMap = {};

  for (const product of result.catalogue.products) {
    if (visibleIds.has(product.id)) {
      idMap[product.id] = product.id;
      continue;
    }
    const sameName = findProductByName(visible, Object.values(product.name)[0] ?? "");
    if (sameName) {
      idMap[product.id] = sameName.id;
      continue;
    }
    // Categories of other files may not exist here: those go to "Other".
    const categoryId = categoryIds.has(product.categoryId) ? product.categoryId : "other";
    const doc = await createSuggestedProduct(ctx, { ...product, categoryId }, product.createdIn ?? "en");
    idMap[product.id] = doc._id;
    visible.push(toAppProduct(doc));
  }

  if (mode === "replace") {
    await col(ctx.db, "householdProducts").deleteMany({ householdId: user.householdId });
  }
  await addToChecklist(ctx.db, user.householdId, Object.values(idMap), user._id, ctx.now);
  await audit(ctx.db, ctx.now, "catalogue.import", { user: user._id, mode, productCount: result.catalogue.products.length });
  return { catalogue: await loadHouseholdCatalogue(ctx.db, user.householdId), idMap };
}

// Tags -----------------------------------------------------------------------

/**
 * `GET tags`: the tag vocabulary (organic, contains meat...), translated.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ tags }`.
 */
async function listTags(ctx) {
  const tags = await col(ctx.db, "tags").find({}, { sort: { kind: 1, _id: 1 } }).toArray();
  return { tags: tags.map((/** @type {Doc} */ tag) => ({ id: tag._id, kind: tag.kind, name: tag.name })) };
}

/** @type {Route[]} */
export const catalogueRoutes = [
  { method: "GET", path: "catalogue", access: "user", handler: getCatalogue },
  { method: "POST", path: "catalogue/import", access: "user", handler: importCatalogue },
  { method: "GET", path: "products", access: "user", handler: listProducts },
  { method: "GET", path: "products/new", access: "user", handler: listNewProducts },
  { method: "POST", path: "products/new/seen", access: "user", handler: markNewProductsSeen },
  { method: "POST", path: "products", access: "user", handler: createProduct },
  { method: "PATCH", path: "products/:productId", access: "user", handler: editSuggestedProduct },
  { method: "POST", path: "checklist/choose", access: "user", handler: chooseProducts },
  { method: "POST", path: "checklist/:productId", access: "user", handler: addChecklistProduct },
  { method: "DELETE", path: "checklist/:productId", access: "user", handler: removeChecklistProduct },
  { method: "GET", path: "tags", access: "user", handler: listTags },
];
