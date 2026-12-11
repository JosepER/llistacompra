/**
 * Catalogue agents, admin only (docs/CATALOGUE_AGENTS_PLAN.md). Both run
 * only when the admin starts them:
 * - the promote agent decides on suggested products: publish them with
 *   names in every language, category, variants and tags, merge them into
 *   a shared product, or merge them in as a kind (variant) of one;
 * - the review agent reads the shared catalogue for duplicates and wrong
 *   information.
 * Both may also suggest new categories and tags. Their **proposals**
 * change nothing until the admin approves them; approving goes through
 * the same code as the admin's own buttons (server/src/curation/apply.js)
 * and is written to the activity log.
 * @module server/routes/curation
 */

import { checkPromoteAnswer, checkReviewAnswer, fingerprint, MAX_PRODUCTS_PER_REQUEST, threeNames } from "../../../js/curation.js";
import { estimateCostUsd } from "../claude.js";
import { randomId } from "../crypto.js";
import { addVariant, createCategory, createTag, mergeProducts, updateProduct } from "../curation/apply.js";
import { promoteWithClaude } from "../curation/promote.js";
import { reviewWithClaude } from "../curation/review.js";
import { HttpError } from "../http.js";
import { col, loadCategories, toAppProduct } from "../store.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {import("../../../js/curation.js").CheckedProposal} CheckedProposal */
/** @typedef {Record<string, any>} Doc */

/**
 * The outside services the catalogue agents use. The Worker uses Claude;
 * tests pass fakes through `handleApi`.
 * @typedef {object} CurationServices
 * @property {typeof promoteWithClaude} promote - The promote agent.
 * @property {typeof reviewWithClaude} review - The review agent.
 */

// Constants ------------------------------------------------------------------

/** @type {CurationServices} */
export const DEFAULT_CURATION_SERVICES = Object.freeze({
  promote: (env, input) => promoteWithClaude(env, input),
  review: (env, input) => reviewWithClaude(env, input),
});

/** Runs a day, unless `CURATION_MAX_RUNS_PER_DAY` says otherwise: each
 * costs a few cents. */
export const DEFAULT_MAX_RUNS_PER_DAY = 10;

/** A run that has not finished after this long is taken as crashed. */
const RUN_LOCK_MS = 15 * 60 * 1000;

/** Proposals listed at most. */
const MAX_LISTED = 100;

/** Kinds that only ask the admin to look: nothing to apply. */
const LOOK_ONLY = Object.freeze(["flag", "unclear"]);

// Helpers --------------------------------------------------------------------

/**
 * Stop when the owner switched the agents off.
 * @param {Context} ctx - Request context.
 * @returns {void}
 * @throws {HttpError} 503 when `CURATION_ENABLED` is "false".
 */
function checkEnabled(ctx) {
  if (String(ctx.env.CURATION_ENABLED ?? "true") === "false") {
    throw new HttpError(503, "curation_off", "The catalogue agents are switched off (CURATION_ENABLED)");
  }
}

/**
 * The parts of a product a proposal remembers, to show "before" and to
 * notice later changes.
 * @param {Doc} doc - Stored product.
 * @returns {Doc} Snapshot.
 */
function snapshot(doc) {
  return {
    name: doc.name,
    categoryId: doc.categoryId,
    variants: doc.variants ?? [],
    tags: doc.tags ?? [],
    status: doc.status,
    createdIn: doc.createdIn ?? null,
  };
}

/**
 * A product as the agents read it.
 * @param {Doc} doc - Stored product.
 * @returns {import("../../../js/curation.js").AgentProduct} Product.
 */
function toAgentProduct(doc) {
  return { ...toAppProduct(doc), tags: doc.tags ?? [] };
}

/**
 * Load products by id.
 * @param {Context} ctx - Request context.
 * @param {string[]} ids - Product ids.
 * @returns {Promise<Map<string, Doc>>} Products by id.
 */
async function loadProducts(ctx, ids) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return new Map();
  }
  const docs = await col(ctx.db, "products").find({ _id: { $in: unique } }).toArray();
  return new Map(docs.map((/** @type {Doc} */ doc) => [doc._id, doc]));
}

/**
 * A stored proposal as the admin page shows it.
 * @param {Doc} doc - Stored proposal.
 * @param {Map<string, Doc>} products - Its products, as they are now.
 * @returns {Doc} Proposal for the API.
 */
function toApiProposal(doc, products) {
  const productId = doc.productIds[0] ?? null;
  const into = doc.intoId ? products.get(doc.intoId) : null;
  return {
    id: doc._id,
    agent: doc.agent,
    kind: doc.kind,
    productId,
    productIds: doc.productIds,
    products: doc.productIds
      .map((/** @type {string} */ id) => products.get(id))
      .filter(Boolean)
      .map((/** @type {Doc} */ product) => ({ id: product._id, name: product.name, createdIn: product.createdIn ?? null })),
    before: productId ? doc.base[productId]?.snapshot ?? null : null,
    changes: productId ? doc.changes?.[productId] ?? null : null,
    intoId: doc.intoId,
    into: into ? { id: into._id, name: into.name } : null,
    variant: doc.variant,
    category: doc.category,
    tag: doc.tag,
    reason: doc.reason,
    confidence: doc.confidence,
    status: doc.status,
    createdAt: doc.createdAt,
    decidedAt: doc.decidedAt,
    adminNote: doc.adminNote,
  };
}

/**
 * Turn stored proposals into what the admin page shows.
 * @param {Context} ctx - Request context.
 * @param {Doc[]} docs - Stored proposals.
 * @returns {Promise<Doc[]>} Proposals for the API.
 */
async function toApiProposals(ctx, docs) {
  const products = await loadProducts(
    ctx,
    docs.flatMap((doc) => [...doc.productIds, ...(doc.intoId ? [doc.intoId] : [])]),
  );
  return docs.map((doc) => toApiProposal(doc, products));
}

/**
 * The categories, tags and public products both agents read.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ categories: any[], tags: Doc[], publicDocs: Doc[] }>}
 *   What exists.
 */
async function loadCatalogue(ctx) {
  const [categories, tags, publicDocs] = await Promise.all([
    loadCategories(ctx.db),
    col(ctx.db, "tags").find({}, { sort: { _id: 1 } }).toArray(),
    col(ctx.db, "products").find({ status: "public" }).toArray(),
  ]);
  return { categories, tags, publicDocs };
}

// Runs -----------------------------------------------------------------------

/**
 * Start a run: refuse when one of the same agent is still running or
 * today's runs are used up.
 * @param {Context} ctx - Request context.
 * @param {"promote" | "review"} agent - Agent.
 * @param {Doc} scope - What the run looks at.
 * @returns {Promise<Doc>} The run document.
 * @throws {HttpError} 409 while another run is going, 429 over the cap.
 */
async function startRun(ctx, agent, scope) {
  const runs = col(ctx.db, "curationRuns");
  const lockSince = new Date(ctx.now.getTime() - RUN_LOCK_MS);
  if (await runs.findOne({ agent, status: "running", startedAt: { $gt: lockSince } })) {
    throw new HttpError(409, "curation_busy", "Claude is still working on the last run");
  }
  const dayStart = new Date(`${ctx.now.toISOString().slice(0, 10)}T00:00:00Z`);
  const perDay = Number(ctx.env.CURATION_MAX_RUNS_PER_DAY) || DEFAULT_MAX_RUNS_PER_DAY;
  if ((await runs.countDocuments({ trigger: "admin", startedAt: { $gte: dayStart } })) >= perDay) {
    throw new HttpError(429, "curation_limit", `No more runs today (${perDay} a day)`);
  }
  const run = {
    _id: `cr-${randomId()}`,
    agent,
    trigger: "admin",
    scope,
    startedBy: currentUser(ctx)._id,
    status: "running",
    startedAt: ctx.now,
    finishedAt: null,
    examined: 0,
    proposed: 0,
    notes: [],
    model: null,
    usage: null,
    costUsd: 0,
    error: null,
  };
  await runs.insertOne(run);
  return run;
}

/**
 * Call an agent, recording a failure on the run.
 * @param {Context} ctx - Request context.
 * @param {Doc} run - The run.
 * @param {() => Promise<{ answer: unknown, usage: import("../claude.js").ClaudeUsage }>} ask
 *   - The Claude call.
 * @returns {Promise<{ answer: unknown, usage: import("../claude.js").ClaudeUsage }>}
 *   Claude's answer.
 */
async function callAgent(ctx, run, ask) {
  try {
    return await ask();
  } catch (error) {
    await col(ctx.db, "curationRuns").updateOne(
      { _id: run._id },
      { $set: { status: "failed", finishedAt: ctx.now, error: error instanceof HttpError ? error.message : "error" } },
    );
    throw error;
  }
}

/**
 * Store checked proposals, replacing pending ones that say the same, and
 * close the run.
 * @param {Context} ctx - Request context.
 * @param {Doc} run - The run.
 * @param {CheckedProposal[]} checked - Proposals.
 * @param {{ examined: number, notes: string[],
 *   usage: import("../claude.js").ClaudeUsage }} result - What happened.
 * @returns {Promise<Doc[]>} Stored proposals.
 */
async function storeProposals(ctx, run, checked, { examined, notes, usage }) {
  const proposals = col(ctx.db, "catalogueProposals");
  const products = await loadProducts(ctx, checked.flatMap((proposal) => proposal.productIds));
  /** @type {Doc[]} */
  const stored = [];
  for (const proposal of checked) {
    const print = fingerprint(proposal);
    /** @type {Doc[]} */
    const replaces = [{ fingerprint: print }];
    // The promote agent keeps one pending proposal per suggested product.
    if (run.agent === "promote" && !["newCategory", "newTag"].includes(proposal.kind)) {
      replaces.push({ agent: "promote", productIds: proposal.productIds[0], kind: { $nin: ["newCategory", "newTag"] } });
    }
    await proposals.updateMany(
      { status: "pending", $or: replaces },
      { $set: { status: "superseded", updatedAt: ctx.now } },
    );
    /** @type {Doc} */
    const base = {};
    for (const id of proposal.productIds) {
      const doc = products.get(id);
      if (doc) base[id] = { updatedAt: doc.updatedAt ?? doc.createdAt, snapshot: snapshot(doc) };
    }
    const record = {
      _id: `cp-${randomId()}`,
      agent: run.agent,
      runId: run._id,
      kind: proposal.kind,
      productIds: proposal.productIds,
      base,
      changes: proposal.changes,
      intoId: proposal.intoId,
      variant: proposal.variant,
      category: proposal.category,
      tag: proposal.tag,
      reason: proposal.reason,
      confidence: proposal.confidence,
      fingerprint: print,
      status: "pending",
      createdAt: ctx.now,
      updatedAt: ctx.now,
      decidedBy: null,
      decidedAt: null,
      adminChanges: null,
      adminNote: "",
      appliedAt: null,
      error: null,
    };
    await proposals.insertOne(record);
    stored.push(record);
  }
  await col(ctx.db, "curationRuns").updateOne(
    { _id: run._id },
    {
      $set: {
        status: "done",
        finishedAt: ctx.now,
        examined,
        proposed: stored.length,
        notes,
        model: usage.model,
        usage,
        costUsd: estimateCostUsd(usage),
      },
    },
  );
  return stored;
}

// Agents ---------------------------------------------------------------------

/**
 * `POST admin/curation/promote`: the promote agent. Decides on the given
 * suggested products, or on every suggested product without a pending
 * proposal (oldest first, up to 10).
 * @param {Context} ctx - Request context; body `{ productIds? }`.
 * @returns {Promise<object>} `{ runId, proposals, notes }`.
 */
async function promote(ctx) {
  checkEnabled(ctx);
  const requested = Array.isArray(ctx.body.productIds)
    ? ctx.body.productIds.filter((/** @type {unknown} */ id) => typeof id === "string")
    : null;
  const products = col(ctx.db, "products");
  /** @type {Doc[]} */
  let suggestedDocs;
  if (requested) {
    suggestedDocs = await products.find({ _id: { $in: requested }, status: "suggested" }).toArray();
  } else {
    const pending = await col(ctx.db, "catalogueProposals").find({ agent: "promote", status: "pending" }).toArray();
    const waiting = new Set(pending.map((/** @type {Doc} */ proposal) => proposal.productIds[0]));
    suggestedDocs = (await products.find({ status: "suggested" }, { sort: { createdAt: 1 } }).toArray()).filter(
      (/** @type {Doc} */ doc) => !waiting.has(doc._id),
    );
  }
  suggestedDocs = suggestedDocs.slice(0, MAX_PRODUCTS_PER_REQUEST);
  if (suggestedDocs.length === 0) {
    return { runId: null, proposals: [], notes: [] };
  }

  const { categories, tags, publicDocs } = await loadCatalogue(ctx);
  const publicProducts = publicDocs.map(toAgentProduct);
  const suggested = suggestedDocs.map(toAgentProduct);
  const run = await startRun(ctx, "promote", { productIds: suggested.map((product) => product.id) });
  const result = await callAgent(ctx, run, () =>
    ctx.services.promote(ctx.env, {
      suggested,
      publicProducts,
      categories,
      tags: tags.map((/** @type {Doc} */ tag) => ({ id: tag._id, kind: tag.kind, name: tag.name })),
    }),
  );
  const { proposals, notes } = checkPromoteAnswer(result.answer, {
    suggested,
    publicProducts,
    categoryIds: new Set(categories.map((category) => category.id)),
    tagIds: new Set(tags.map((/** @type {Doc} */ tag) => tag._id)),
  });
  const stored = await storeProposals(ctx, run, proposals, { examined: suggested.length, notes, usage: result.usage });
  return { runId: run._id, proposals: await toApiProposals(ctx, stored), notes };
}

/**
 * `POST admin/curation/review`: the review agent, on the whole shared
 * catalogue or one category of it.
 * @param {Context} ctx - Request context; body `{ categoryId? }`.
 * @returns {Promise<object>} `{ runId, proposals, notes }`.
 */
async function review(ctx) {
  checkEnabled(ctx);
  const { categories, tags, publicDocs } = await loadCatalogue(ctx);
  const categoryId = typeof ctx.body.categoryId === "string" && ctx.body.categoryId ? ctx.body.categoryId : null;
  if (categoryId && !categories.some((category) => category.id === categoryId)) {
    throw new HttpError(400, "bad_request", "Unknown category");
  }
  const publicProducts = publicDocs.map(toAgentProduct);
  const reviewed = categoryId ? publicProducts.filter((product) => product.categoryId === categoryId) : publicProducts;
  if (reviewed.length === 0) {
    return { runId: null, proposals: [], notes: [] };
  }
  const rejectedDocs = await col(ctx.db, "catalogueProposals").find({ status: "rejected" }).toArray();
  const rejected = rejectedDocs.map(
    (/** @type {Doc} */ doc) => `${doc.fingerprint}${doc.adminNote ? ` (admin: ${doc.adminNote})` : ""}`,
  );

  const run = await startRun(ctx, "review", { categoryId });
  const result = await callAgent(ctx, run, () =>
    ctx.services.review(ctx.env, {
      publicProducts,
      categories,
      tags: tags.map((/** @type {Doc} */ tag) => ({ id: tag._id, kind: tag.kind, name: tag.name })),
      reviewIds: categoryId ? reviewed.map((product) => product.id) : null,
      rejected,
    }),
  );
  const { proposals, notes } = checkReviewAnswer(result.answer, {
    publicProducts,
    categoryIds: new Set(categories.map((category) => category.id)),
    tagIds: new Set(tags.map((/** @type {Doc} */ tag) => tag._id)),
    reviewedIds: new Set(reviewed.map((product) => product.id)),
    rejectedFingerprints: new Set(rejectedDocs.map((/** @type {Doc} */ doc) => doc.fingerprint)),
  });
  const stored = await storeProposals(ctx, run, proposals, { examined: reviewed.length, notes, usage: result.usage });
  return { runId: run._id, proposals: await toApiProposals(ctx, stored), notes };
}

/**
 * `GET admin/curation/runs`: the last runs and this month's cost.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ runs, monthCostUsd }`.
 */
async function listRuns(ctx) {
  const monthStart = new Date(`${ctx.now.toISOString().slice(0, 7)}-01T00:00:00Z`);
  const [recent, month] = await Promise.all([
    col(ctx.db, "curationRuns").find({}, { sort: { startedAt: -1 }, limit: 20 }).toArray(),
    col(ctx.db, "curationRuns").find({ startedAt: { $gte: monthStart } }).toArray(),
  ]);
  const monthCost = month.reduce((/** @type {number} */ sum, /** @type {Doc} */ run) => sum + (run.costUsd ?? 0), 0);
  return {
    runs: recent.map((/** @type {Doc} */ run) => ({
      id: run._id,
      agent: run.agent,
      trigger: run.trigger,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      examined: run.examined,
      proposed: run.proposed,
      notes: run.notes,
      model: run.model,
      costUsd: run.costUsd,
      error: run.error,
    })),
    monthCostUsd: Math.round(monthCost * 1000) / 1000,
  };
}

// Proposals ------------------------------------------------------------------

/**
 * `GET admin/proposals?status=pending`: proposals, newest first.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ proposals }`.
 */
async function listProposals(ctx) {
  const status = ctx.url.searchParams.get("status") ?? "pending";
  const filter = status === "all" ? {} : { status };
  const docs = await col(ctx.db, "catalogueProposals")
    .find(filter, { sort: { createdAt: -1 }, limit: MAX_LISTED })
    .toArray();
  return { proposals: await toApiProposals(ctx, docs) };
}

/**
 * Load a pending proposal.
 * @param {Context} ctx - Request context.
 * @returns {Promise<Doc>} The proposal.
 * @throws {HttpError} 404 when it does not exist, 409 when decided.
 */
async function loadPending(ctx) {
  const doc = await col(ctx.db, "catalogueProposals").findOne({ _id: ctx.params.id });
  if (!doc) {
    throw new HttpError(404, "not_found", "Proposal not found");
  }
  if (doc.status !== "pending") {
    throw new HttpError(409, "proposal_decided", `This proposal is already ${doc.status}`);
  }
  return doc;
}

/**
 * Refuse a proposal whose products changed since Claude looked at them,
 * and mark it `stale`.
 * @param {Context} ctx - Request context.
 * @param {Doc} proposal - Stored proposal.
 * @returns {Promise<Map<string, Doc>>} Its products as they are now.
 * @throws {HttpError} 409 when a product changed.
 */
async function checkNotStale(ctx, proposal) {
  const products = await loadProducts(ctx, Object.keys(proposal.base));
  const changed = Object.entries(proposal.base).some(([id, base]) => {
    const doc = products.get(id);
    return (
      !doc ||
      doc.status !== base.snapshot.status ||
      new Date(doc.updatedAt ?? doc.createdAt).getTime() !== new Date(base.updatedAt).getTime()
    );
  });
  if (changed) {
    await col(ctx.db, "catalogueProposals").updateOne(
      { _id: proposal._id },
      { $set: { status: "stale", updatedAt: ctx.now } },
    );
    throw new HttpError(409, "proposal_stale", "A product changed since Claude looked at it; ask Claude again");
  }
  return products;
}

/**
 * After a new category or tag is given to a product, keep its other
 * pending proposals valid: they must not go stale because of it, and a
 * publish or fix must not undo it.
 * @param {Context} ctx - Request context.
 * @param {Doc} applied - The new category or tag proposal.
 * @param {string} productId - The product that got it.
 * @returns {Promise<void>}
 */
async function carryOver(ctx, applied, productId) {
  const proposals = col(ctx.db, "catalogueProposals");
  const doc = await col(ctx.db, "products").findOne({ _id: productId });
  const others = await proposals.find({ status: "pending", productIds: productId }).toArray();
  for (const other of others) {
    if (other._id === applied._id || !other.base[productId]) continue;
    /** @type {Doc} */
    const set = {
      [`base.${productId}.updatedAt`]: doc.updatedAt,
      [`base.${productId}.snapshot`]: snapshot(doc),
    };
    const changes = other.changes?.[productId];
    if (changes && applied.kind === "newCategory" && changes.categoryId) {
      set[`changes.${productId}.categoryId`] = applied.category.id;
    }
    if (changes && applied.kind === "newTag" && changes.tags) {
      set[`changes.${productId}.tags`] = [...new Set([...changes.tags, applied.tag.id])];
    }
    await proposals.updateOne({ _id: other._id }, { $set: set });
  }
}

/**
 * Apply one proposal through the shared catalogue functions.
 * @param {Context} ctx - Request context.
 * @param {Doc} proposal - Stored, pending, not stale.
 * @param {Map<string, Doc>} products - Its products.
 * @param {Doc | null} edited - The admin's edits: product fields for
 *   publish and edit, `{ name }` for a new category or tag.
 * @returns {Promise<{ result: Doc, adminChanges: Doc | null }>} What
 *   happened, and the edits that differ from Claude's.
 */
async function applyProposal(ctx, proposal, products, edited) {
  const actor = { user: currentUser(ctx)._id, via: { proposalId: proposal._id, agent: proposal.agent } };
  const [productId] = proposal.productIds;

  switch (proposal.kind) {
    case "publish":
    case "edit": {
      const claude = proposal.changes[productId];
      /** @type {Doc} */
      const applied = {};
      for (const key of ["name", "categoryId", "variants", "tags"]) {
        const value = edited?.[key] ?? claude[key];
        if (value !== undefined) applied[key] = value;
      }
      const doc = products.get(productId);
      const fields = proposal.kind === "publish" ? { ...applied, status: "public" } : applied;
      const product = await updateProduct(ctx.db, ctx.now, doc, fields, actor);
      // What the admin changed: fields that differ from Claude's proposal
      // (or, for fields Claude left alone, from the product as it was).
      const adminChanges = Object.fromEntries(
        Object.entries(applied).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(claude[key] ?? doc[key] ?? [])),
      );
      return { result: { product }, adminChanges: Object.keys(adminChanges).length > 0 ? adminChanges : null };
    }
    case "merge": {
      const merged = await mergeProducts(ctx.db, ctx.now, productId, proposal.intoId, actor);
      return { result: { movedHouseholds: merged.movedHouseholds }, adminChanges: null };
    }
    case "mergeAsVariant": {
      await addVariant(ctx.db, ctx.now, proposal.intoId, proposal.variant, actor);
      const merged = await mergeProducts(ctx.db, ctx.now, productId, proposal.intoId, {
        ...actor,
        variantId: proposal.variant.id,
      });
      return { result: { movedHouseholds: merged.movedHouseholds }, adminChanges: null };
    }
    case "newCategory":
    case "newTag": {
      const original = (proposal.category ?? proposal.tag).name;
      const name = (edited?.name && threeNames(edited.name)) || original;
      if (proposal.kind === "newCategory") {
        await createCategory(ctx.db, ctx.now, { ...proposal.category, name }, actor);
      } else {
        await createTag(ctx.db, ctx.now, { ...proposal.tag, name }, actor);
      }
      for (const id of proposal.productIds) {
        const doc = await col(ctx.db, "products").findOne({ _id: id, status: { $ne: "merged" } });
        if (!doc) continue;
        const fields =
          proposal.kind === "newCategory"
            ? { categoryId: proposal.category.id }
            : { tags: [...new Set([...(doc.tags ?? []), proposal.tag.id])] };
        await updateProduct(ctx.db, ctx.now, doc, fields, actor);
        await carryOver(ctx, proposal, id);
      }
      return {
        result: { products: proposal.productIds.length },
        adminChanges: JSON.stringify(name) === JSON.stringify(original) ? null : { name },
      };
    }
    default:
      throw new HttpError(400, "nothing_to_apply", "This proposal only asks you to look; dismiss it when done");
  }
}

/**
 * `POST admin/proposals/:id/approve`: apply a proposal, with the admin's
 * edits when given. Refused when one of its products changed since Claude
 * looked at it: the proposal becomes `stale`.
 * @param {Context} ctx - Request context; body `{ changes? }`.
 * @returns {Promise<object>} `{ proposal, product?, movedHouseholds? }`.
 */
async function approve(ctx) {
  const proposal = await loadPending(ctx);
  if (LOOK_ONLY.includes(proposal.kind)) {
    throw new HttpError(400, "nothing_to_apply", "This proposal only asks you to look; dismiss it when done");
  }
  // A new category or tag only adds to products, so it never goes stale.
  const adds = ["newCategory", "newTag"].includes(proposal.kind);
  const products = adds ? new Map() : await checkNotStale(ctx, proposal);
  const edited = ctx.body.changes && typeof ctx.body.changes === "object" ? ctx.body.changes : null;
  const { result, adminChanges } = await applyProposal(ctx, proposal, products, edited);

  const proposals = col(ctx.db, "catalogueProposals");
  const userId = currentUser(ctx)._id;
  await proposals.updateOne(
    { _id: proposal._id },
    { $set: { status: "applied", decidedBy: userId, decidedAt: ctx.now, appliedAt: ctx.now, adminChanges, updatedAt: ctx.now } },
  );
  const updated = await proposals.findOne({ _id: proposal._id });
  return { proposal: (await toApiProposals(ctx, [updated]))[0], ...result };
}

/**
 * `POST admin/proposals/:id/reject`: say no, with an optional note. The
 * review agent is told not to make the same proposal again.
 * @param {Context} ctx - Request context; body `{ note? }`.
 * @returns {Promise<object>} `{ ok }`.
 */
async function reject(ctx) {
  const proposal = await loadPending(ctx);
  const note = typeof ctx.body.note === "string" ? ctx.body.note.trim().slice(0, 300) : "";
  await col(ctx.db, "catalogueProposals").updateOne(
    { _id: proposal._id },
    { $set: { status: "rejected", decidedBy: currentUser(ctx)._id, decidedAt: ctx.now, adminNote: note, updatedAt: ctx.now } },
  );
  return { ok: true };
}

/** @type {Route[]} */
export const curationRoutes = [
  { method: "POST", path: "admin/curation/promote", access: "admin", handler: promote },
  { method: "POST", path: "admin/curation/review", access: "admin", handler: review },
  { method: "GET", path: "admin/curation/runs", access: "admin", handler: listRuns },
  { method: "GET", path: "admin/proposals", access: "admin", handler: listProposals },
  { method: "POST", path: "admin/proposals/:id/approve", access: "admin", handler: approve },
  { method: "POST", path: "admin/proposals/:id/reject", access: "admin", handler: reject },
];
