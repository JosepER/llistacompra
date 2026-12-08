/**
 * The owner's admin API: accounts and personal links, the review queue of
 * suggested products, editing and merging products, and tags (plan, 5.5).
 * @module server/routes/admin
 */

import { validateProduct } from "../../../js/catalogue.js";
import { SUPPORTED_LANGUAGES } from "../../../js/i18n.js";
import { HttpError, json } from "../http.js";
import {
  col,
  createAccount,
  deleteAccount,
  isSafeProductId,
  loadCategories,
  renewAccessKey,
  toAppProduct,
} from "../store.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** Tag kinds (plan, 4.3). */
export const TAG_KINDS = Object.freeze(["label", "diet", "contains", "health"]);

// Accounts -------------------------------------------------------------------

/**
 * `POST admin/users`: create an account and return its personal link, to
 * send on WhatsApp. With `householdId` the person joins that household
 * straight away (e.g. a couple), otherwise they get their own.
 * @param {Context} ctx - Request context; body `{ displayName,
 *   householdId? }`.
 * @returns {Promise<Response>} 201 `{ id, link }`.
 */
async function createUser(ctx) {
  const householdId = typeof ctx.body.householdId === "string" && ctx.body.householdId ? ctx.body.householdId : null;
  const account = await createAccount(ctx.db, {
    displayName: ctx.body.displayName,
    role: "member",
    householdId,
    origin: ctx.origin,
    now: ctx.now,
  });
  return json({ id: account.userId, householdId: account.householdId, link: account.link }, 201);
}

/**
 * `GET admin/users`: every account, with its household and devices.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ users }`.
 */
async function listUsers(ctx) {
  const users = await col(ctx.db, "users").find({}, { sort: { createdAt: 1 } }).toArray();
  const sessions = await col(ctx.db, "sessions").find({ expiresAt: { $gt: ctx.now } }).toArray();
  const namesById = new Map(users.map((/** @type {Doc} */ user) => [user._id, user.displayName]));
  const households = await col(ctx.db, "households").find({}).toArray();
  const householdById = new Map(households.map((/** @type {Doc} */ household) => [household._id, household]));
  return {
    users: users.map((/** @type {Doc} */ user) => ({
      id: user._id,
      displayName: user.displayName,
      role: user.role,
      householdId: user.householdId,
      sharesWith: (householdById.get(user.householdId)?.memberIds ?? [])
        .filter((/** @type {string} */ id) => id !== user._id)
        .map((/** @type {string} */ id) => namesById.get(id) ?? "?"),
      createdAt: user.createdAt,
      lastSeenAt: user.lastSeenAt,
      deviceCount: sessions.filter((/** @type {Doc} */ session) => session.userId === user._id).length,
      voice: user.role === "admin" || user.features?.voice === true,
    })),
  };
}

/**
 * `POST admin/users/:id/new-link`: a new personal link; the old one stops
 * working and that person's devices are logged out.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ link }`.
 */
async function newLink(ctx) {
  return { link: await renewAccessKey(ctx.db, ctx.params.id, ctx.origin, ctx.now) };
}

/**
 * `PATCH admin/users/:id/features`: switch features on or off for one
 * person. Only voice for now, off by default (next stages plan, 3.8);
 * the admin always has it.
 * @param {Context} ctx - Request context; body `{ voice: boolean }`.
 * @returns {Promise<{ voice: boolean }>} The new setting.
 */
async function setFeatures(ctx) {
  if (typeof ctx.body.voice !== "boolean") {
    throw new HttpError(400, "bad_request", "Send { voice: true | false }");
  }
  const result = await col(ctx.db, "users").updateOne(
    { _id: ctx.params.id },
    { $set: { "features.voice": ctx.body.voice } },
  );
  if (result.matchedCount === 0) {
    throw new HttpError(404, "not_found", "User not found");
  }
  return { voice: ctx.body.voice };
}

/**
 * `DELETE admin/users/:id`: delete an account (not your own: that would
 * leave the alpha without an admin).
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ ok: true }>} Done.
 */
async function deleteUser(ctx) {
  if (ctx.params.id === currentUser(ctx)._id) {
    throw new HttpError(409, "cannot_delete_self", "The admin cannot delete their own account here");
  }
  await deleteAccount(ctx.db, ctx.params.id);
  return { ok: true };
}

// Products -------------------------------------------------------------------

/**
 * `GET admin/products?status=suggested&q=`: products for the admin: by
 * default the review queue (suggestions waiting), with who suggested them
 * and how many households use each.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ categories, tags, products }`.
 */
async function listAdminProducts(ctx) {
  const status = ctx.url.searchParams.get("status") ?? "suggested";
  if (!["suggested", "public", "merged"].includes(status)) {
    throw new HttpError(400, "bad_request", "Unknown status");
  }
  const query = (ctx.url.searchParams.get("q") ?? "").toLowerCase();
  const [categories, tags, products, refs, users] = await Promise.all([
    loadCategories(ctx.db),
    col(ctx.db, "tags").find({}, { sort: { kind: 1, _id: 1 } }).toArray(),
    col(ctx.db, "products").find({ status }, { sort: { position: 1, createdAt: 1 } }).toArray(),
    col(ctx.db, "householdProducts").find({}).toArray(),
    col(ctx.db, "users").find({}).toArray(),
  ]);
  /** @type {Map<string, number>} */
  const useCount = new Map();
  for (const ref of refs) {
    useCount.set(ref.productId, (useCount.get(ref.productId) ?? 0) + 1);
  }
  const namesByHousehold = (/** @type {string | null} */ householdId) =>
    users.filter((/** @type {Doc} */ user) => user.householdId === householdId).map((/** @type {Doc} */ user) => user.displayName);

  return {
    categories,
    tags: tags.map((/** @type {Doc} */ tag) => ({ id: tag._id, kind: tag.kind, name: tag.name })),
    products: products
      .filter((/** @type {Doc} */ product) =>
        query === "" || Object.values(product.name).some((name) => String(name).toLowerCase().includes(query)),
      )
      .map((/** @type {Doc} */ product) => ({
        ...toAppProduct(product),
        variants: product.variants ?? [],
        tags: product.tags ?? [],
        starter: Boolean(product.starter),
        status: product.status,
        mergedInto: product.mergedInto ?? null,
        suggestedBy: product.status === "suggested" ? namesByHousehold(product.createdByHousehold) : [],
        householdCount: useCount.get(product._id) ?? 0,
        createdAt: product.createdAt,
      })),
  };
}

/**
 * `PATCH admin/products/:id`: edit any product (names, category, variants,
 * tags, starter) and publish a suggestion with `status: "public"`. Changes
 * reach every household that has the product, since they all point to the
 * same document.
 * @param {Context} ctx - Request context; body with the fields to change.
 * @returns {Promise<object>} `{ product }`.
 */
async function editProduct(ctx) {
  const doc = await col(ctx.db, "products").findOne({ _id: ctx.params.id, status: { $ne: "merged" } });
  if (!doc) {
    throw new HttpError(404, "not_found", "Product not found");
  }
  const categories = await loadCategories(ctx.db);
  const { body } = ctx;
  const validated = validateProduct(
    {
      id: doc._id,
      categoryId: body.categoryId ?? doc.categoryId,
      name: body.name ?? doc.name,
      variants: body.variants ?? doc.variants,
      createdIn: doc.createdIn,
    },
    new Set(categories.map((category) => category.id)),
  );
  if (typeof validated === "string") {
    throw new HttpError(400, "bad_product", validated);
  }
  const tagIds = new Set((await col(ctx.db, "tags").find({}).toArray()).map((/** @type {Doc} */ tag) => tag._id));
  const tags = body.tags ?? doc.tags ?? [];
  if (!Array.isArray(tags) || !tags.every((tag) => tagIds.has(tag))) {
    throw new HttpError(400, "bad_tags", "Unknown tag");
  }

  /** @type {Doc} */
  const changes = {
    categoryId: validated.categoryId,
    name: validated.name,
    variants: validated.variants ?? [],
    tags,
    starter: typeof body.starter === "boolean" ? body.starter : Boolean(doc.starter),
    updatedAt: ctx.now,
  };
  if (body.status === "public" && doc.status === "suggested") {
    const missing = SUPPORTED_LANGUAGES.filter((language) => !validated.name[language]);
    if (missing.length > 0) {
      throw new HttpError(400, "translations_missing", `Add the names in: ${missing.join(", ")}`);
    }
    changes.status = "public";
    changes.publishedAt = ctx.now;
  }
  await col(ctx.db, "products").updateOne({ _id: doc._id }, { $set: changes });
  return { product: { ...toAppProduct({ ...doc, ...changes }), tags, status: changes.status ?? doc.status } };
}

/**
 * `POST admin/products/:id/merge`: fold a duplicate into another product.
 * Every household that had the duplicate gets the other product instead,
 * and ticks move with it.
 * @param {Context} ctx - Request context; body `{ intoId }`.
 * @returns {Promise<object>} `{ ok, movedHouseholds }`.
 */
async function mergeProduct(ctx) {
  const duplicateId = ctx.params.id;
  const intoId = ctx.body.intoId;
  if (typeof intoId !== "string" || intoId === duplicateId || !isSafeProductId(duplicateId)) {
    throw new HttpError(400, "bad_request", "intoId must be another product");
  }
  const [duplicate, into] = await Promise.all([
    col(ctx.db, "products").findOne({ _id: duplicateId, status: { $ne: "merged" } }),
    col(ctx.db, "products").findOne({ _id: intoId, status: "public" }),
  ]);
  if (!duplicate || !into) {
    throw new HttpError(404, "not_found", "Both products must exist; the target must be public");
  }

  const refs = await col(ctx.db, "householdProducts").find({ productId: duplicateId }).toArray();
  for (const ref of refs) {
    const hasTarget = await col(ctx.db, "householdProducts").findOne({ householdId: ref.householdId, productId: intoId });
    if (hasTarget) {
      await col(ctx.db, "householdProducts").deleteOne({ _id: ref._id });
    } else {
      await col(ctx.db, "householdProducts").updateOne({ _id: ref._id }, { $set: { productId: intoId } });
    }
  }

  const lists = await col(ctx.db, "lists").find({ [`items.${duplicateId}`]: { $exists: true } }).toArray();
  for (const list of lists) {
    const item = list.items[duplicateId];
    const keepTarget = list.items[intoId] && !list.items[intoId].removed;
    /** @type {Doc} */
    const update = { $unset: { [`items.${duplicateId}`]: "" }, $inc: { version: 1 }, $set: { updatedAt: ctx.now } };
    if (!keepTarget && !item.removed) {
      // Variants are per product: the duplicate's variant may not exist.
      update.$set[`items.${intoId}`] = { ...item, variantId: "" };
    }
    await col(ctx.db, "lists").updateOne({ _id: list._id }, update);
  }

  await col(ctx.db, "products").updateOne(
    { _id: duplicateId },
    { $set: { status: "merged", mergedInto: intoId, updatedAt: ctx.now } },
  );
  return { ok: true, movedHouseholds: refs.length };
}

// Tags -----------------------------------------------------------------------

/**
 * `POST admin/tags`: add or update a tag with its translations.
 * @param {Context} ctx - Request context; body `{ id, kind, name }`.
 * @returns {Promise<object>} `{ tag }`.
 */
async function saveTag(ctx) {
  const { id, kind, name } = ctx.body;
  if (typeof id !== "string" || !/^[a-z0-9-]{1,40}$/.test(id)) {
    throw new HttpError(400, "bad_tag", "id: lowercase letters, digits and dashes");
  }
  if (!TAG_KINDS.includes(kind)) {
    throw new HttpError(400, "bad_tag", `kind must be one of ${TAG_KINDS.join(", ")}`);
  }
  // Reuse product validation for the translated names.
  const validated = validateProduct({ id, categoryId: "x", name }, new Set(["x"]));
  if (typeof validated === "string") {
    throw new HttpError(400, "bad_tag", "A tag needs a name");
  }
  await col(ctx.db, "tags").updateOne(
    { _id: id },
    { $set: { kind, name: validated.name } },
    { upsert: true },
  );
  return { tag: { id, kind, name: validated.name } };
}

/** @type {Route[]} */
export const adminRoutes = [
  { method: "POST", path: "admin/users", access: "admin", handler: createUser },
  { method: "GET", path: "admin/users", access: "admin", handler: listUsers },
  { method: "POST", path: "admin/users/:id/new-link", access: "admin", handler: newLink },
  { method: "PATCH", path: "admin/users/:id/features", access: "admin", handler: setFeatures },
  { method: "DELETE", path: "admin/users/:id", access: "admin", handler: deleteUser },
  { method: "GET", path: "admin/products", access: "admin", handler: listAdminProducts },
  { method: "PATCH", path: "admin/products/:id", access: "admin", handler: editProduct },
  { method: "POST", path: "admin/products/:id/merge", access: "admin", handler: mergeProduct },
  { method: "POST", path: "admin/tags", access: "admin", handler: saveTag },
];
