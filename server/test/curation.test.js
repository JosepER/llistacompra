/**
 * Tests of the promote agent (docs/CATALOGUE_AGENTS_PLAN.md): Claude's
 * answer becomes checked proposals, nothing changes until the admin
 * approves, approving goes through the same code as the admin's buttons
 * and lands in the activity log. Claude is faked: no network, no cost.
 * @module server/test/curation
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, createPerson } from "./helpers.js";
import { buildPromoteRequest, promoteWithClaude } from "../src/curation/promote.js";
import { estimateCostUsd } from "../src/claude.js";

// Setup ----------------------------------------------------------------------

/**
 * An alpha with an admin, a household that suggested two products, and a
 * fake promote agent that answers with `decide(input)`.
 * @param {(input: any) => any} decide - Builds the fake answer.
 * @returns {Promise<any>} The alpha, the people and the product ids.
 */
async function curationAlpha(decide) {
  const alpha = /** @type {any} */ (await createAlpha());
  alpha.env = {};
  alpha.promoteCalls = [];
  alpha.services = {
    promote: async (/** @type {any} */ env, /** @type {any} */ input) => {
      alpha.promoteCalls.push(input);
      return {
        answer: decide(input),
        usage: { model: "claude-opus-5-5", inputTokens: 1000, cachedTokens: 5000, outputTokens: 500 },
      };
    },
  };
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const oat = (await anna.client.call("POST", "products", { categoryId: "other", name: { ca: "llet de civada" }, createdIn: "ca" }))
    .body.product.id;
  const spuds = (await anna.client.call("POST", "products", { categoryId: "fruit-veg", name: { en: "Spuds" }, createdIn: "en" }))
    .body.product.id;
  return { alpha, admin, anna, oat, spuds };
}

/**
 * A fake decision with every field, like structured outputs return.
 * @param {Record<string, unknown>} fields - Fields to set.
 * @returns {Record<string, unknown>} Decision.
 */
function decision(fields) {
  return {
    decision: "publish",
    name: { en: "", ca: "", es: "" },
    categoryId: "",
    variants: [],
    tags: [],
    intoId: "",
    reason: "",
    confidence: "high",
    ...fields,
  };
}

/** Publish oat milk, merge spuds into potatoes. */
const USUAL = (/** @type {any} */ input) => ({
  decisions: input.suggested.map((/** @type {any} */ product) =>
    product.name.ca === "llet de civada"
      ? decision({
          productId: product.id,
          name: { en: "Oat milk", ca: "Llet de civada", es: "Leche de avena" },
          categoryId: "drinks",
          tags: ["organic", "made-up"],
          reason: "A plant milk.",
        })
      : decision({ productId: product.id, decision: "merge", intoId: "potatoes", reason: "Spuds are potatoes." }),
  ),
});

// Drafting -------------------------------------------------------------------

test("Claude's drafts become proposals; nothing changes until approval", async () => {
  const { alpha, admin, anna, oat, spuds } = await curationAlpha(USUAL);

  const run = await admin.client.call("POST", "admin/curation/promote", {});
  assert.equal(run.status, 200);
  assert.equal(run.body.proposals.length, 2);
  const publish = run.body.proposals.find((/** @type {any} */ p) => p.productId === oat);
  assert.equal(publish.kind, "publish");
  assert.deepEqual(publish.changes.name, { en: "Oat milk", ca: "Llet de civada", es: "Leche de avena" });
  assert.deepEqual(publish.changes.tags, ["organic"], "unknown tags are left out");
  assert.deepEqual(publish.before.name, { ca: "llet de civada" });
  const merge = run.body.proposals.find((/** @type {any} */ p) => p.productId === spuds);
  assert.equal(merge.kind, "merge");
  assert.equal(merge.into.name.en, "Potatoes");
  assert.ok(run.body.notes.some((/** @type {string} */ note) => note.includes("made-up")));

  // Claude saw names and categories, not who suggested them.
  const sent = JSON.stringify(alpha.promoteCalls[0]);
  assert.ok(!sent.includes("Anna"));

  // Still suggested, still private.
  const queue = await admin.client.call("GET", "admin/products?status=suggested");
  assert.equal(queue.body.products.length, 2);
  const mine = (await anna.client.call("GET", "catalogue")).body.catalogue.products.find((/** @type {any} */ p) => p.id === oat);
  assert.deepEqual(mine.name, { ca: "llet de civada" });

  const pending = await admin.client.call("GET", "admin/proposals");
  assert.equal(pending.body.proposals.length, 2);
  const runs = await admin.client.call("GET", "admin/curation/runs");
  assert.equal(runs.body.runs[0].proposed, 2);
  assert.ok(runs.body.monthCostUsd > 0);

  // A second run skips products that already have a pending proposal.
  const again = await admin.client.call("POST", "admin/curation/promote", {});
  assert.equal(again.body.runId, null);
  assert.equal(alpha.promoteCalls.length, 1);
});

test("bad answers are dropped, and a same-name publish becomes a merge", async () => {
  const { admin, oat, spuds } = await curationAlpha((input) => ({
    decisions: [
      decision({ productId: oat, name: { en: "Potatoes", ca: "Patates", es: "Patatas" }, categoryId: "fruit-veg" }),
      decision({ productId: spuds, name: { en: "Spuds", ca: "Patates", es: "" }, categoryId: "fruit-veg" }),
      decision({ productId: "not-asked", decision: "merge", intoId: "tofu" }),
    ],
  }));
  const run = await admin.client.call("POST", "admin/curation/promote", {});
  assert.equal(run.body.proposals.length, 1);
  assert.equal(run.body.proposals[0].kind, "merge");
  assert.equal(run.body.proposals[0].intoId, "potatoes");
  assert.equal(run.body.proposals[0].confidence, "low");
  assert.ok(run.body.notes.some((/** @type {string} */ note) => note.includes("no name in es")));
});

// Approving ------------------------------------------------------------------

test("approving a publish, with the admin's edits, publishes and logs it", async () => {
  const { alpha, admin, anna, oat } = await curationAlpha(USUAL);
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] });
  const proposal = run.body.proposals[0];

  const approved = await admin.client.call("POST", `admin/proposals/${proposal.id}/approve`, {
    changes: { name: { en: "Oat drink", ca: "Beguda de civada", es: "Bebida de avena" } },
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.product.status, "public");
  assert.equal(approved.body.product.categoryId, "drinks");
  assert.equal(approved.body.proposal.status, "applied");

  const mine = (await anna.client.call("GET", "catalogue")).body.catalogue.products.find((/** @type {any} */ p) => p.id === oat);
  assert.equal(mine.name.es, "Bebida de avena");

  const stored = await alpha.db.collection("catalogueProposals").findOne({ _id: proposal.id });
  assert.equal(stored.adminChanges.name.en, "Oat drink");
  const log = await alpha.db.collection("auditLog").find({ productId: oat }).toArray();
  assert.equal(log.length, 1);
  assert.equal(log[0].event, "product.publish");
  assert.deepEqual(log[0].via, { proposalId: proposal.id, agent: "promote" });
  assert.equal(log[0].before.status, "suggested");
  assert.equal(log[0].after.name.ca, "Beguda de civada");
  const product = await alpha.db.collection("products").findOne({ _id: oat });
  assert.equal(product.updatedVia, "proposal");

  const twice = await admin.client.call("POST", `admin/proposals/${proposal.id}/approve`, {});
  assert.equal(twice.status, 409);
});

test("approving a merge moves the household to the shared product", async () => {
  const { alpha, admin, anna, spuds } = await curationAlpha(USUAL);
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [spuds] });
  const approved = await admin.client.call("POST", `admin/proposals/${run.body.proposals[0].id}/approve`, {});
  assert.equal(approved.status, 200);
  assert.equal(approved.body.movedHouseholds, 1);
  const ids = (await anna.client.call("GET", "catalogue")).body.catalogue.products.map((/** @type {any} */ p) => p.id);
  assert.ok(ids.includes("potatoes") && !ids.includes(spuds));
  const log = await alpha.db.collection("auditLog").findOne({ productId: spuds });
  assert.equal(log.event, "product.merge");
});

test("a proposal goes stale when the household edits the product first", async () => {
  const { alpha, admin, anna, oat } = await curationAlpha(USUAL);
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] });
  alpha.clock.now = new Date(alpha.clock.now.getTime() + 60_000);
  await anna.client.call("PATCH", `products/${oat}`, { name: { ca: "llet d'avena" } });

  const approved = await admin.client.call("POST", `admin/proposals/${run.body.proposals[0].id}/approve`, {});
  assert.equal(approved.status, 409);
  assert.equal(approved.body.error, "proposal_stale");
  const product = await alpha.db.collection("products").findOne({ _id: oat });
  assert.equal(product.status, "suggested");
  const stored = await alpha.db.collection("catalogueProposals").findOne({ _id: run.body.proposals[0].id });
  assert.equal(stored.status, "stale");
});

test("rejecting keeps the note; unclear proposals cannot be applied", async () => {
  const { admin, oat } = await curationAlpha((input) => ({
    decisions: input.suggested.map((/** @type {any} */ p) => decision({ productId: p.id, decision: "unclear", reason: "Not sure." })),
  }));
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] });
  const id = run.body.proposals[0].id;
  assert.equal((await admin.client.call("POST", `admin/proposals/${id}/approve`, {})).status, 400);
  assert.equal((await admin.client.call("POST", `admin/proposals/${id}/reject`, { note: "It is oat milk" })).status, 200);
  const rejected = await admin.client.call("GET", "admin/proposals?status=rejected");
  assert.equal(rejected.body.proposals[0].adminNote, "It is oat milk");
});

// Access and limits ----------------------------------------------------------

test("only the admin can run the agent, and it can be switched off", async () => {
  const { alpha, admin, anna } = await curationAlpha(USUAL);
  assert.equal((await anna.client.call("POST", "admin/curation/promote", {})).status, 403);
  assert.equal((await anna.client.call("GET", "admin/proposals")).status, 403);
  alpha.env = { CURATION_ENABLED: "false" };
  const off = await admin.client.call("POST", "admin/curation/promote", {});
  assert.equal(off.status, 503);
  assert.equal(alpha.promoteCalls.length, 0);
});

test("on-demand runs are capped per day", async () => {
  const { alpha, admin, oat } = await curationAlpha(USUAL);
  alpha.env = { CURATION_MAX_RUNS_PER_DAY: "1" };
  assert.equal((await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] })).status, 200);
  const capped = await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] });
  assert.equal(capped.status, 429);
});

test("the admin's own edits are logged too", async () => {
  const { alpha, admin } = await curationAlpha(USUAL);
  await admin.client.call("PATCH", "admin/products/potatoes", { name: { en: "Potatoes", ca: "Patates", es: "Papas" } });
  const log = await alpha.db.collection("auditLog").findOne({ productId: "potatoes" });
  assert.equal(log.event, "product.edit");
  assert.equal(log.via, null);
  assert.deepEqual(log.before.name.es, "Patatas");
  assert.deepEqual(Object.keys(log.after), ["name"]);
});

// Claude request -------------------------------------------------------------

test("the promote request caches the catalogue and asks for the schema", async () => {
  const input = {
    suggested: [{ id: "p-1", categoryId: "other", name: { ca: "llet de civada" }, createdIn: "ca" }],
    publicProducts: [
      { id: "tofu", categoryId: "plant-protein", name: { en: "Tofu", ca: "Tofu", es: "Tofu" } },
      { id: "carrots", categoryId: "fruit-veg", name: { en: "Carrots", ca: "Pastanagues", es: "Zanahorias" } },
    ],
    categories: [{ id: "drinks", name: { en: "Drinks" } }],
    tags: [{ id: "vegan", kind: "diet", name: { en: "vegan" } }],
  };
  const body = /** @type {any} */ (buildPromoteRequest(/** @type {any} */ (input), "claude-opus-5-5"));
  assert.equal(body.output_config.effort, "medium");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.deepEqual(body.system[1].cache_control, { type: "ephemeral" });
  assert.ok(body.system[1].text.indexOf("carrots") < body.system[1].text.indexOf("tofu"), "sorted for the cache");
  assert.match(body.messages[0].content, /p-1 \| llet de civada \(typed in Catalan\)/);

  /** @type {any} */
  let sentBody;
  const fakeFetch = /** @type {typeof fetch} */ (async (_url, init) => {
    sentBody = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({
        model: "claude-opus-5-5",
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({ decisions: [] }) }],
        usage: { input_tokens: 10, cache_read_input_tokens: 0, output_tokens: 5 },
      }),
    );
  });
  const result = await promoteWithClaude({ ANTHROPIC_API_KEY: "test", CURATION_MODEL: "claude-haiku-5-5" }, /** @type {any} */ (input), fakeFetch);
  assert.deepEqual(result.answer, { decisions: [] });
  assert.equal(sentBody.model, "claude-haiku-5-5");
  await assert.rejects(promoteWithClaude({}, /** @type {any} */ (input), fakeFetch), /ANTHROPIC_API_KEY/);
});

test("cost estimate uses the model's prices", () => {
  assert.equal(estimateCostUsd({ model: "claude-opus-5-5", inputTokens: 1_000_000, cachedTokens: 0, outputTokens: 0 }), 4);
  assert.equal(estimateCostUsd({ model: "claude-haiku-5-5", inputTokens: 0, cachedTokens: 0, outputTokens: 1_000_000 }), 0.5);
});
