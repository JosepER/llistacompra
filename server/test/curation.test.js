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
  const { name = { en: "", ca: "", es: "" }, categoryId = "", variants = [], tags = [], ...rest } = fields;
  return {
    decision: "publish",
    product: { name, categoryId, variants, tags },
    intoId: "",
    variant: { id: "", name: { en: "", ca: "", es: "" } },
    reason: "",
    confidence: "high",
    ...rest,
  };
}

/** Publish oat milk, merge spuds into potatoes. */
const USUAL = (/** @type {any} */ input) => ({
  newCategories: [],
  newTags: [],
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
  const log = await alpha.db.collection("auditLog").find({ productId: oat, kind: "catalogue", event: { $ne: "product.suggest" } }).toArray();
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
  const log = await alpha.db.collection("auditLog").findOne({ productId: spuds, event: "product.merge" });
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

// Variants, categories and tags ----------------------------------------------

test("merging as a variant adds the kind and keeps it on the list", async () => {
  const { alpha, admin, anna } = await curationAlpha(() => ({ decisions: [], newCategories: [], newTags: [] }));
  const lactose = (await anna.client.call("POST", "products", { categoryId: "dairy-eggs", name: { ca: "llet sense lactosa" }, createdIn: "ca" }))
    .body.product.id;
  await anna.client.call("PUT", `list/items/${lactose}`, { quantity: 2, variantId: "", comment: "", updatedAt: alpha.clock.now.toISOString() });
  alpha.services.promote = async () => ({
    answer: {
      decisions: [
        decision({
          productId: lactose,
          decision: "mergeAsVariant",
          intoId: "milk-brick",
          variant: { id: "lactose-free", name: { en: "lactose-free", ca: "sense lactosa", es: "sin lactosa" } },
        }),
      ],
      newCategories: [],
      newTags: [],
    },
    usage: { model: "claude-opus-5-5", inputTokens: 1, cachedTokens: 0, outputTokens: 1 },
  });
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [lactose] });
  const proposal = run.body.proposals[0];
  assert.equal(proposal.kind, "mergeAsVariant");
  assert.equal(proposal.variant.id, "lactose-free");

  const approved = await admin.client.call("POST", `admin/proposals/${proposal.id}/approve`, {});
  assert.equal(approved.status, 200);
  const milk = await alpha.db.collection("products").findOne({ _id: "milk-brick" });
  assert.ok(milk.variants.some((/** @type {any} */ v) => v.id === "lactose-free" && v.name.es === "sin lactosa"));
  const list = await anna.client.call("GET", "list");
  assert.equal(list.body.items["milk-brick~lactose-free"].variantId, "lactose-free");
  assert.equal(list.body.items["milk-brick~lactose-free"].quantity, 2);
  const log = await alpha.db.collection("auditLog").findOne({ productId: lactose, event: "product.merge" });
  assert.equal(log.after.asVariant, "lactose-free");
});

test("new categories and tags are proposed, created on approval and applied", async () => {
  const { alpha, admin, oat } = await curationAlpha((input) => ({
    decisions: [],
    newCategories: [
      { id: "plant-drinks", name: { en: "Plant drinks", ca: "Begudes vegetals", es: "Bebidas vegetales" }, productIds: [input.suggested[0].id], reason: "Several plant milks." },
      { id: "drinks", name: { en: "Drinks", ca: "Begudes", es: "Bebidas" }, productIds: [], reason: "Exists already." },
    ],
    newTags: [
      { id: "gluten-free", kind: "diet", name: { en: "gluten-free", ca: "sense gluten", es: "sin gluten" }, productIds: [input.suggested[0].id, "not-sent"], reason: "Coeliac households." },
    ],
  }));
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] });
  const kinds = run.body.proposals.map((/** @type {any} */ p) => p.kind).sort();
  assert.deepEqual(kinds, ["newCategory", "newTag"]);
  assert.ok(run.body.notes.some((/** @type {string} */ note) => note.includes("new category drinks")));
  const category = run.body.proposals.find((/** @type {any} */ p) => p.kind === "newCategory");
  const tag = run.body.proposals.find((/** @type {any} */ p) => p.kind === "newTag");
  assert.deepEqual(tag.productIds, [oat]);

  const approved = await admin.client.call("POST", `admin/proposals/${category.id}/approve`, {
    changes: { name: { en: "Plant-based drinks", ca: "Begudes vegetals", es: "Bebidas vegetales" } },
  });
  assert.equal(approved.status, 200);
  const categories = await alpha.db.collection("categories").find({}, { sort: { position: 1 } }).toArray();
  assert.equal(categories.at(-1)._id, "other", "Other stays last");
  assert.equal(categories.at(-2).name.en, "Plant-based drinks");
  assert.equal((await alpha.db.collection("products").findOne({ _id: oat })).categoryId, "plant-drinks");

  assert.equal((await admin.client.call("POST", `admin/proposals/${tag.id}/approve`, {})).status, 200);
  assert.ok((await alpha.db.collection("tags").findOne({ _id: "gluten-free" })).name.ca === "sense gluten");
  assert.ok((await alpha.db.collection("products").findOne({ _id: oat })).tags.includes("gluten-free"));
  assert.ok(await alpha.db.collection("auditLog").findOne({ event: "category.create", categoryId: "plant-drinks" }));
});

test("approving a new tag first keeps the product's publish proposal valid", async () => {
  const { alpha, admin, oat } = await curationAlpha((input) => ({
    ...USUAL(input),
    newTags: [
      { id: "plant-based", kind: "diet", name: { en: "plant-based", ca: "vegetal", es: "vegetal" }, productIds: [oat], reason: "" },
    ],
  }));
  const run = await admin.client.call("POST", "admin/curation/promote", { productIds: [oat] });
  const tag = run.body.proposals.find((/** @type {any} */ p) => p.kind === "newTag");
  const publish = run.body.proposals.find((/** @type {any} */ p) => p.kind === "publish");
  assert.equal((await admin.client.call("POST", `admin/proposals/${tag.id}/approve`, {})).status, 200);
  const approved = await admin.client.call("POST", `admin/proposals/${publish.id}/approve`, {});
  assert.equal(approved.status, 200);
  const product = await alpha.db.collection("products").findOne({ _id: oat });
  assert.deepEqual(product.tags.sort(), ["organic", "plant-based"]);
  assert.equal(product.status, "public");
});

// Review agent ---------------------------------------------------------------

/**
 * A fake review answer.
 * @param {any[]} findings - Findings.
 * @returns {any} Answer.
 */
function reviewAnswer(findings) {
  return {
    findings: findings.map((finding) => ({
      intoId: "",
      variant: { id: "", name: { en: "", ca: "", es: "" } },
      product: { name: { en: "", ca: "", es: "" }, categoryId: "", variants: [], tags: [] },
      reason: "",
      confidence: "high",
      ...finding,
    })),
    newCategories: [],
    newTags: [],
  };
}

test("the review agent proposes fixes to the shared catalogue", async () => {
  const { alpha, admin } = await curationAlpha(USUAL);
  alpha.reviewCalls = [];
  alpha.services.review = async (/** @type {any} */ env, /** @type {any} */ input) => {
    alpha.reviewCalls.push(input);
    return {
      answer: reviewAnswer([
        { kind: "edit", productId: "potatoes", product: { name: { en: "Potatoes", ca: "Patates", es: "Papas" }, categoryId: "fruit-veg", variants: [], tags: [] }, reason: "Spanish word." },
        { kind: "edit", productId: "carrots", product: { name: { en: "Carrots", ca: "Pastanagues", es: "Zanahorias" }, categoryId: "fruit-veg", variants: [], tags: [] } },
        { kind: "merge", productId: "chickpeas", intoId: "chickpeas", reason: "Same." },
        { kind: "flag", productId: "onions", reason: "Check the plural." },
        { kind: "edit", productId: "milk-brick", product: { name: { en: "Milk", ca: "Llet", es: "Leche" }, categoryId: "drinks", variants: [], tags: [] } },
      ]),
      usage: { model: "claude-opus-5-5", inputTokens: 1, cachedTokens: 0, outputTokens: 1 },
    };
  };

  const run = await admin.client.call("POST", "admin/curation/review", { categoryId: "fruit-veg" });
  assert.equal(run.status, 200);
  assert.deepEqual(alpha.reviewCalls[0].reviewIds.includes("potatoes"), true);
  assert.equal(alpha.reviewCalls[0].reviewIds.includes("milk-brick"), false);
  const kinds = run.body.proposals.map((/** @type {any} */ p) => p.kind).sort();
  assert.deepEqual(kinds, ["edit", "flag"], "no-op edit, self-merge and products outside the category are dropped");
  const edit = run.body.proposals.find((/** @type {any} */ p) => p.kind === "edit");
  assert.deepEqual(Object.keys(edit.changes), ["name"]);

  // Rejected advice is not offered again, and Claude is told about it.
  await admin.client.call("POST", `admin/proposals/${edit.id}/reject`, { note: "Patatas is right in Spain" });
  const again = await admin.client.call("POST", "admin/curation/review", { categoryId: "fruit-veg" });
  assert.ok(!again.body.proposals.some((/** @type {any} */ p) => p.kind === "edit"));
  assert.match(alpha.reviewCalls[1].rejected[0], /edit:potatoes:name \(admin: Patatas is right in Spain\)/);

  const flag = again.body.proposals.find((/** @type {any} */ p) => p.kind === "flag");
  assert.equal((await admin.client.call("POST", `admin/proposals/${flag.id}/approve`, {})).status, 400);
  assert.equal((await admin.client.call("POST", "admin/curation/review", { categoryId: "nope" })).status, 400);
});

test("approving a review edit changes the shared product for everyone", async () => {
  const { alpha, admin, anna } = await curationAlpha(USUAL);
  alpha.services.review = async () => ({
    answer: reviewAnswer([
      { kind: "edit", productId: "potatoes", product: { name: { en: "Potatoes", ca: "Patates", es: "Patatas" }, categoryId: "fruit-veg", variants: [], tags: ["organic"] } },
    ]),
    usage: { model: "claude-opus-5-5", inputTokens: 1, cachedTokens: 0, outputTokens: 1 },
  });
  const run = await admin.client.call("POST", "admin/curation/review", {});
  const approved = await admin.client.call("POST", `admin/proposals/${run.body.proposals[0].id}/approve`, {});
  assert.equal(approved.status, 200);
  const potatoes = (await anna.client.call("GET", "catalogue")).body.catalogue.products.find((/** @type {any} */ p) => p.id === "potatoes");
  assert.equal(potatoes.status ?? "public", "public");
  const stored = await alpha.db.collection("products").findOne({ _id: "potatoes" });
  assert.deepEqual(stored.tags, ["organic"]);
});
