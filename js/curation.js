/**
 * Pure functions of the catalogue agents (docs/CATALOGUE_AGENTS_PLAN.md):
 * the shape Claude must answer in, and the checks that turn its answer
 * into proposals the admin can approve. Nothing here trusts Claude: every
 * id, category, tag and name is checked, and anything that fails is
 * dropped with a reason. Used by the Worker and by the tests.
 * @module curation
 */

import { validateProduct } from "./catalogue.js";
import { SUPPORTED_LANGUAGES } from "./i18n.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./catalogue.js").Product} Product */
/** @typedef {import("./catalogue.js").Variant} Variant */

/**
 * What a proposal would do when approved. `publish` gives the product its
 * names in every language, category, variants and tags; `merge` folds it
 * into a public product; `unclear` only asks the admin to look.
 * @typedef {"publish" | "merge" | "unclear"} PromoteKind
 */

/**
 * A checked proposal of the promote agent, before it is stored.
 * @typedef {object} PromoteProposal
 * @property {PromoteKind} kind - What approving does.
 * @property {string} productId - The suggested product.
 * @property {{ name: Record<string, string>, categoryId: string,
 *   variants: Variant[], tags: string[] } | null} changes - Fields to
 *   write (publish only).
 * @property {string | null} intoId - Target of a merge.
 * @property {string} reason - Why, for the admin.
 * @property {"high" | "medium" | "low"} confidence - How sure Claude is.
 */

/**
 * A suggested product as the promote agent sees it.
 * @typedef {Product & { tags?: string[] }} SuggestedProduct
 */

// Constants ------------------------------------------------------------------

/** Most suggested products sent to Claude in one request. */
export const MAX_PRODUCTS_PER_REQUEST = 10;

/** Longest reason kept, in characters. */
const MAX_REASON_LENGTH = 300;

const CONFIDENCES = Object.freeze(["high", "medium", "low"]);

/** Three names, one per supported language. */
const NAMES_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["en", "ca", "es"],
  properties: { en: { type: "string" }, ca: { type: "string" }, es: { type: "string" } },
});

/**
 * The promote agent's answer (structured outputs). Every field is
 * required, so unused ones come back empty rather than missing.
 */
export const PROMOTE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["decisions"],
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["productId", "decision", "name", "categoryId", "variants", "tags", "intoId", "reason", "confidence"],
        properties: {
          productId: { type: "string" },
          decision: { type: "string", enum: ["publish", "merge", "unclear"] },
          name: NAMES_SCHEMA,
          categoryId: { type: "string" },
          variants: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["id", "name"],
              properties: { id: { type: "string" }, name: NAMES_SCHEMA },
            },
          },
          tags: { type: "array", items: { type: "string" } },
          intoId: { type: "string" },
          reason: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
      },
    },
  },
});

// Helpers --------------------------------------------------------------------

/**
 * A name compared loosely: lower case, no accents, single spaces.
 * @param {unknown} name - Name.
 * @returns {string} Comparable form ("" for anything but text).
 */
export function comparableName(name) {
  if (typeof name !== "string") {
    return "";
  }
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @param {unknown} value - Untrusted value.
 * @returns {value is Record<string, any>} True for a plain object.
 */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Clean Claude's reason for the admin.
 * @param {unknown} reason - Untrusted text.
 * @returns {string} Trimmed, at most 300 characters.
 */
function cleanReason(reason) {
  return typeof reason === "string" ? reason.trim().slice(0, MAX_REASON_LENGTH) : "";
}

/**
 * Find a public product with the same name, in any language, as one of
 * the given names.
 * @param {Record<string, string>} names - Names to look for.
 * @param {Product[]} publicProducts - Public catalogue.
 * @returns {Product | undefined} The product with that name.
 */
export function findSameName(names, publicProducts) {
  const wanted = new Set(Object.values(names).map(comparableName).filter(Boolean));
  return publicProducts.find((product) =>
    Object.values(product.name).some((name) => wanted.has(comparableName(name))),
  );
}

// Checks ---------------------------------------------------------------------

/**
 * Check one `publish` decision.
 * @param {Record<string, any>} decision - Claude's decision.
 * @param {SuggestedProduct} product - The suggested product.
 * @param {{ publicProducts: Product[], categoryIds: Set<string>,
 *   tagIds: Set<string> }} context - What exists.
 * @param {string[]} notes - Problems found (appended to).
 * @returns {PromoteProposal | null} The proposal, or null when dropped.
 */
function checkPublish(decision, product, { publicProducts, categoryIds, tagIds }, notes) {
  const variants = Array.isArray(decision.variants) ? decision.variants : [];
  const validated = validateProduct(
    { id: product.id, categoryId: decision.categoryId, name: decision.name, variants },
    categoryIds,
  );
  if (typeof validated === "string") {
    notes.push(`${product.id}: ${validated}`);
    return null;
  }
  const missing = SUPPORTED_LANGUAGES.filter((language) => !validated.name[language]);
  if (missing.length > 0) {
    notes.push(`${product.id}: no name in ${missing.join(", ")}`);
    return null;
  }
  const rawTags = Array.isArray(decision.tags) ? decision.tags.filter((tag) => typeof tag === "string") : [];
  const tags = [...new Set(rawTags.filter((tag) => tagIds.has(tag)))];
  const unknownTags = rawTags.filter((tag) => !tagIds.has(tag));
  if (unknownTags.length > 0) {
    notes.push(`${product.id}: unknown tags left out (${unknownTags.join(", ")})`);
  }

  // A product with the same name already exists: suggest merging into it
  // instead, but say it was not Claude's choice.
  const sameName = findSameName(validated.name, publicProducts);
  if (sameName) {
    return {
      kind: "merge",
      productId: product.id,
      changes: null,
      intoId: sameName.id,
      reason: `Same name as the shared product “${sameName.name.en ?? sameName.id}”.`,
      confidence: "low",
    };
  }
  return {
    kind: "publish",
    productId: product.id,
    changes: {
      name: validated.name,
      categoryId: validated.categoryId,
      variants: validated.variants ?? [],
      tags,
    },
    intoId: null,
    reason: cleanReason(decision.reason),
    confidence: CONFIDENCES.includes(decision.confidence) ? decision.confidence : "low",
  };
}

/**
 * Turn Claude's answer into proposals, one per suggested product that was
 * asked about. Unknown products, categories and targets are dropped;
 * unknown tags are left out.
 * @param {unknown} answer - Claude's parsed answer (untrusted).
 * @param {object} context - What exists.
 * @param {SuggestedProduct[]} context.suggested - Products that were sent.
 * @param {Product[]} context.publicProducts - Public catalogue.
 * @param {Set<string>} context.categoryIds - Category ids.
 * @param {Set<string>} context.tagIds - Tag ids.
 * @returns {{ proposals: PromoteProposal[], notes: string[] }} Checked
 *   proposals, and what was dropped or changed and why.
 */
export function checkPromoteAnswer(answer, { suggested, publicProducts, categoryIds, tagIds }) {
  /** @type {string[]} */
  const notes = [];
  /** @type {PromoteProposal[]} */
  const proposals = [];
  const decisions = isObject(answer) && Array.isArray(answer.decisions) ? answer.decisions.filter(isObject) : [];
  const publicIds = new Set(publicProducts.map((product) => product.id));

  for (const product of suggested) {
    const decision = decisions.find((candidate) => candidate.productId === product.id);
    if (!decision) {
      notes.push(`${product.id}: no decision`);
      continue;
    }
    const reason = cleanReason(decision.reason);
    const confidence = CONFIDENCES.includes(decision.confidence) ? decision.confidence : "low";

    if (decision.decision === "merge") {
      if (!publicIds.has(decision.intoId) || decision.intoId === product.id) {
        notes.push(`${product.id}: merge target ${String(decision.intoId)} is not a shared product`);
        continue;
      }
      proposals.push({ kind: "merge", productId: product.id, changes: null, intoId: decision.intoId, reason, confidence });
    } else if (decision.decision === "publish") {
      const proposal = checkPublish(decision, product, { publicProducts, categoryIds, tagIds }, notes);
      if (proposal) proposals.push(proposal);
    } else if (decision.decision === "unclear") {
      proposals.push({ kind: "unclear", productId: product.id, changes: null, intoId: null, reason, confidence: "low" });
    } else {
      notes.push(`${product.id}: unknown decision`);
    }
  }
  return { proposals, notes };
}

