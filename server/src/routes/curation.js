/**
 * Catalogue agents, admin only (docs/CATALOGUE_AGENTS_PLAN.md). The
 * promote agent drafts a proposal for each suggested product: publish it
 * with names in every language, category, variants and tags, or merge it
 * into a shared product. Proposals change nothing until the admin
 * approves them; approving goes through the same code as the admin's own
 * buttons (server/src/curation/apply.js) and is written to the activity
 * log.
 * @module server/routes/curation
 */

import { checkPromoteAnswer, MAX_PRODUCTS_PER_REQUEST } from "../../../js/curation.js";
import { estimateCostUsd } from "../claude.js";
import { randomId } from "../crypto.js";
import { mergeProducts, updateProduct } from "../curation/apply.js";
import { promoteWithClaude } from "../curation/promote.js";
import { HttpError } from "../http.js";
import { col, loadCategories, toAppProduct } from "../store.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

/**
 * The outside service the catalogue agents use. The Worker uses Claude;
 * tests pass a fake through `handleApi`.
 * @typedef {object} CurationServices
 * @property {typeof promoteWithClaude} promote - The promote agent's
 *   Claude request.
 */

// Constants ------------------------------------------------------------------

/** @type {CurationServices} */
export const DEFAULT_CURATION_SERVICES = Object.freeze({
  promote: (env, input) => promoteWithClaude(env, input),
});

/** On-demand runs a day, unless `CURATION_MAX_RUNS_PER_DAY` says otherwise:
 * each costs a few cents. */
export const DEFAULT_MAX_RUNS_PER_DAY = 10;

/** A run that has not finished after this long is taken as crashed. */
const RUN_LOCK_MS = 15 * 60 * 1000;

/** Proposals listed at most. */
const MAX_LISTED = 100;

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
 * A stored proposal as the admin page shows it.
 * @param {Doc} doc - Stored proposal.
 * @param {Map<string, Doc>} intoById - Merge targets by id.
 * @returns {Doc} Proposal for the API.
 */
function toApiProposal(doc, intoById) {
  const productId = doc.productIds[0];
  const into = doc.intoId ? intoById.get(doc.intoId) : null;
  return {
    id: doc._id,
    agent: doc.agent,
    kind: doc.kind,
    productId,
    before: doc.base[productId]?.snapshot ?? null,
    changes: doc.changes?.[productId] ?? null,
    intoId: doc.intoId,
    into: into ? { id: into._id, name: into.name } : null,
    reason: doc.reason,
    confidence: doc.confidence,
    status: doc.status,
    createdAt: doc.createdAt,
    decidedAt: doc.decidedAt,
    adminNote: doc.adminNote,
    error: doc.error,
  };
}

/**
 * Load the products of some proposals' merges.
 * @param {Context} ctx - Request context.
 * @param {Doc[]} proposals - Stored proposals.
 * @returns {Promise<Map<string, Doc>>} Targets by id.
 */
async function loadMergeTargets(ctx, proposals) {
  const ids = [...new Set(proposals.map((proposal) => proposal.intoId).filter(Boolean))];
  if (ids.length === 0) {
    return new Map();
  }
  const docs = await col(ctx.db, "products").find({ _id: { $in: ids } }).toArray();
  return new Map(docs.map((/** @type {Doc} */ doc) => [doc._id, doc]));
}

// Runs -----------------------------------------------------------------------

/**
 * Start a run: refuse when one of the same agent is still running or
 * today's on-demand runs are used up.
 * @param {Context} ctx - Request context.
 * @param {string} agent - "promote".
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
 * `POST admin/curation/promote`: the promote agent, on demand. Decides on
 * the given suggested products, or on every suggested product without a
 * pending proposal (oldest first, up to 10).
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
    const waiting = new Set(pending.flatMap((/** @type {Doc} */ proposal) => proposal.productIds));
    suggestedDocs = (await products.find({ status: "suggested" }, { sort: { createdAt: 1 } }).toArray()).filter(
      (/** @type {Doc} */ doc) => !waiting.has(doc._id),
    );
  }
  suggestedDocs = suggestedDocs.slice(0, MAX_PRODUCTS_PER_REQUEST);
  if (suggestedDocs.length === 0) {
    return { runId: null, proposals: [], notes: [] };
  }

  const [categories, tags, publicDocs] = await Promise.all([
    loadCategories(ctx.db),
    col(ctx.db, "tags").find({}, { sort: { _id: 1 } }).toArray(),
    products.find({ status: "public" }).toArray(),
  ]);
  const publicProducts = publicDocs.map(toAppProduct);
  const suggested = suggestedDocs.map((/** @type {Doc} */ doc) => ({ ...toAppProduct(doc), tags: doc.tags ?? [] }));

  const run = await startRun(ctx, "promote", { productIds: suggestedDocs.map((/** @type {Doc} */ doc) => doc._id) });
  const runs = col(ctx.db, "curationRuns");
  let result;
  try {
    result = await ctx.services.promote(ctx.env, {
      suggested,
      publicProducts,
      categories,
      tags: tags.map((/** @type {Doc} */ tag) => ({ id: tag._id, kind: tag.kind, name: tag.name })),
    });
  } catch (error) {
    await runs.updateOne(
      { _id: run._id },
      { $set: { status: "failed", finishedAt: ctx.now, error: error instanceof HttpError ? error.message : "error" } },
    );
    throw error;
  }

  const { proposals, notes } = checkPromoteAnswer(result.answer, {
    suggested,
    publicProducts,
    categoryIds: new Set(categories.map((category) => category.id)),
    tagIds: new Set(tags.map((/** @type {Doc} */ tag) => tag._id)),
  });
  const docsById = new Map(suggestedDocs.map((/** @type {Doc} */ doc) => [doc._id, doc]));
  const proposalCol = col(ctx.db, "catalogueProposals");
  /** @type {Doc[]} */
  const stored = [];
  for (const proposal of proposals) {
    const doc = docsById.get(proposal.productId);
    // One pending proposal per product: a new one replaces the old.
    await proposalCol.updateMany(
      { agent: "promote", productIds: proposal.productId, status: "pending" },
      { $set: { status: "superseded", updatedAt: ctx.now } },
    );
    const record = {
      _id: `cp-${randomId()}`,
      agent: "promote",
      runId: run._id,
      kind: proposal.kind,
      productIds: [proposal.productId],
      base: { [proposal.productId]: { updatedAt: doc.updatedAt ?? doc.createdAt, snapshot: snapshot(doc) } },
      changes: proposal.changes ? { [proposal.productId]: proposal.changes } : null,
      intoId: proposal.intoId,
      reason: proposal.reason,
      confidence: proposal.confidence,
      fingerprint: `${proposal.kind}:${proposal.productId}${proposal.intoId ? `>${proposal.intoId}` : ""}`,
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
    await proposalCol.insertOne(record);
    stored.push(record);
  }

  await runs.updateOne(
    { _id: run._id },
    {
      $set: {
        status: "done",
        finishedAt: ctx.now,
        examined: suggested.length,
        proposed: stored.length,
        notes,
        model: result.usage.model,
        usage: result.usage,
        costUsd: estimateCostUsd(result.usage),
      },
    },
  );
  const targets = await loadMergeTargets(ctx, stored);
  return { runId: run._id, proposals: stored.map((doc) => toApiProposal(doc, targets)), notes };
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
  const targets = await loadMergeTargets(ctx, docs);
  return { proposals: docs.map((/** @type {Doc} */ doc) => toApiProposal(doc, targets)) };
}

/**
 * Load a pending proposal.
 * @param {Context} ctx - Request context.
 * @returns {Promise<Doc>} The proposal.
 * @throws {HttpError} 404 when it does not exist or was already decided.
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
 * `POST admin/proposals/:id/approve`: apply a proposal, with the admin's
 * edits when given. Refused when the product changed since Claude looked
 * at it: the proposal becomes `stale`.
 * @param {Context} ctx - Request context; body `{ changes? }`: name,
 *   categoryId, variants, tags, replacing Claude's.
 * @returns {Promise<object>} `{ proposal, product?, movedHouseholds? }`.
 */
async function approve(ctx) {
  const proposal = await loadPending(ctx);
  const proposals = col(ctx.db, "catalogueProposals");
  const userId = currentUser(ctx)._id;
  const productId = proposal.productIds[0];
  const via = { proposalId: proposal._id, agent: proposal.agent };

  if (proposal.kind === "unclear") {
    throw new HttpError(400, "nothing_to_apply", "This proposal only asks you to look; reject it when done");
  }
  const doc = await col(ctx.db, "products").findOne({ _id: productId });
  const baseTime = new Date(proposal.base[productId].updatedAt).getTime();
  const docTime = doc ? new Date(doc.updatedAt ?? doc.createdAt).getTime() : NaN;
  if (!doc || doc.status !== proposal.base[productId].snapshot.status || docTime !== baseTime) {
    await proposals.updateOne({ _id: proposal._id }, { $set: { status: "stale", updatedAt: ctx.now } });
    throw new HttpError(409, "proposal_stale", "The product changed since Claude looked at it; ask Claude again");
  }

  /** @type {Doc} */
  const result = {};
  /** @type {Doc | null} */
  let adminChanges = null;
  if (proposal.kind === "publish") {
    const claudeChanges = proposal.changes[productId];
    const edited = ctx.body.changes && typeof ctx.body.changes === "object" ? ctx.body.changes : null;
    const applied = {
      name: edited?.name ?? claudeChanges.name,
      categoryId: edited?.categoryId ?? claudeChanges.categoryId,
      variants: edited?.variants ?? claudeChanges.variants,
      tags: edited?.tags ?? claudeChanges.tags,
    };
    result.product = await updateProduct(ctx.db, ctx.now, doc, { ...applied, status: "public" }, { user: userId, via });
    if (JSON.stringify(applied) !== JSON.stringify(claudeChanges)) {
      adminChanges = applied;
    }
  } else if (proposal.kind === "merge") {
    result.movedHouseholds = (await mergeProducts(ctx.db, ctx.now, productId, proposal.intoId, { user: userId, via }))
      .movedHouseholds;
  }

  await proposals.updateOne(
    { _id: proposal._id },
    {
      $set: {
        status: "applied",
        decidedBy: userId,
        decidedAt: ctx.now,
        appliedAt: ctx.now,
        adminChanges,
        updatedAt: ctx.now,
      },
    },
  );
  const updated = await proposals.findOne({ _id: proposal._id });
  return { proposal: toApiProposal(updated, await loadMergeTargets(ctx, [updated])), ...result };
}

/**
 * `POST admin/proposals/:id/reject`: say no, with an optional note.
 * @param {Context} ctx - Request context; body `{ note? }`.
 * @returns {Promise<object>} `{ ok }`.
 */
async function reject(ctx) {
  const proposal = await loadPending(ctx);
  const note = typeof ctx.body.note === "string" ? ctx.body.note.trim().slice(0, 300) : "";
  await col(ctx.db, "catalogueProposals").updateOne(
    { _id: proposal._id },
    {
      $set: {
        status: "rejected",
        decidedBy: currentUser(ctx)._id,
        decidedAt: ctx.now,
        adminNote: note,
        updatedAt: ctx.now,
      },
    },
  );
  return { ok: true };
}

/** @type {Route[]} */
export const curationRoutes = [
  { method: "POST", path: "admin/curation/promote", access: "admin", handler: promote },
  { method: "GET", path: "admin/curation/runs", access: "admin", handler: listRuns },
  { method: "GET", path: "admin/proposals", access: "admin", handler: listProposals },
  { method: "POST", path: "admin/proposals/:id/approve", access: "admin", handler: approve },
  { method: "POST", path: "admin/proposals/:id/reject", access: "admin", handler: reject },
];
