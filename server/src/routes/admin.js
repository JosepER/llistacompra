/**
 * The owner's admin API: accounts and personal links, the review queue of
 * suggested products, editing and merging products, and tags (plan, 5.5).
 * @module server/routes/admin
 */

import { validateProduct } from "../../../js/catalogue.js";
import { TAG_KINDS } from "../../../js/curation.js";
import { mergeProducts, updateProduct } from "../curation/apply.js";
import { HttpError, json } from "../http.js";
import { audit } from "../log.js";
import { col, createAccount, deleteAccount, loadCategories, renewAccessKey, toAppProduct } from "../store.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** Tag kinds (plan, 4.3), shared with the catalogue agents. */
export { TAG_KINDS };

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
  await audit(ctx.db, ctx.now, "account.create", { user: currentUser(ctx)._id, targetUser: account.userId, joinedHousehold: Boolean(householdId) });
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
      username: user.username ?? null,
      invitedBy: user.invitedBy ? (namesById.get(user.invitedBy) ?? "?") : null,
      householdId: user.householdId,
      sharesWith: (householdById.get(user.householdId)?.memberIds ?? [])
        .filter((/** @type {string} */ id) => id !== user._id)
        .map((/** @type {string} */ id) => namesById.get(id) ?? "?"),
      createdAt: user.createdAt,
      lastSeenAt: user.lastSeenAt,
      deviceCount: sessions.filter((/** @type {Doc} */ session) => session.userId === user._id).length,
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
  const link = await renewAccessKey(ctx.db, ctx.params.id, ctx.origin, ctx.now);
  // The link itself is never logged: only that a new one was made.
  await audit(ctx.db, ctx.now, "account.new_link", { user: currentUser(ctx)._id, targetUser: ctx.params.id });
  return { link };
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
  await audit(ctx.db, ctx.now, "account.delete", { user: currentUser(ctx)._id, targetUser: ctx.params.id });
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
  return { product: await updateProduct(ctx.db, ctx.now, doc, ctx.body, { user: currentUser(ctx)._id }) };
}

/**
 * `POST admin/products/:id/merge`: fold a duplicate into another product.
 * Every household that had the duplicate gets the other product instead,
 * and ticks move with it.
 * @param {Context} ctx - Request context; body `{ intoId }`.
 * @returns {Promise<object>} `{ ok, movedHouseholds }`.
 */
async function mergeProduct(ctx) {
  return mergeProducts(ctx.db, ctx.now, ctx.params.id, ctx.body.intoId, { user: currentUser(ctx)._id });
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
  await audit(ctx.db, ctx.now, "tag.save", { user: currentUser(ctx)._id, tagId: id, after: { kind, name: validated.name } });
  return { tag: { id, kind, name: validated.name } };
}

/** @type {Route[]} */
export const adminRoutes = [
  { method: "POST", path: "admin/users", access: "admin", handler: createUser },
  { method: "GET", path: "admin/users", access: "admin", handler: listUsers },
  { method: "POST", path: "admin/users/:id/new-link", access: "admin", handler: newLink },
  { method: "DELETE", path: "admin/users/:id", access: "admin", handler: deleteUser },
  { method: "GET", path: "admin/products", access: "admin", handler: listAdminProducts },
  { method: "PATCH", path: "admin/products/:id", access: "admin", handler: editProduct },
  { method: "POST", path: "admin/products/:id/merge", access: "admin", handler: mergeProduct },
  { method: "POST", path: "admin/tags", access: "admin", handler: saveTag },
];
