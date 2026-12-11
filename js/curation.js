/**
 * Pure functions of the catalogue agents (docs/CATALOGUE_AGENTS_PLAN.md):
 * the shapes Claude must answer in, and the checks that turn its answers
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
 * What approving a proposal does:
 * - `publish`: give a suggested product its names, category, variants and
 *   tags, and make it public;
 * - `merge`: fold a product into a public one;
 * - `mergeAsVariant`: the same, as a kind (variant) of the public one,
 *   which gets that variant if it lacks it;
 * - `edit`: change fields of a public product;
 * - `newCategory` / `newTag`: add a category or tag, and put the listed
 *   products in it;
 * - `flag` / `unclear`: nothing; the admin only looks.
 * @typedef {"publish" | "merge" | "mergeAsVariant" | "edit" | "newCategory"
 *   | "newTag" | "flag" | "unclear"} ProposalKind
 */

/**
 * Fields of a product a proposal can set.
 * @typedef {object} ProductFields
 * @property {Record<string, string>} [name] - Names by language.
 * @property {string} [categoryId] - Category.
 * @property {Variant[]} [variants] - Variants.
 * @property {string[]} [tags] - Tag ids.
 */

/**
 * A checked proposal, before it is stored.
 * @typedef {object} CheckedProposal
 * @property {ProposalKind} kind - What approving does.
 * @property {string[]} productIds - Products it is about (merge: the one
 *   that goes away first, then the one it goes into).
 * @property {Record<string, ProductFields> | null} changes - Fields to
 *   write, by product (publish, edit).
 * @property {string | null} intoId - Target of a merge.
 * @property {Variant | null} variant - Kind of a merge as variant.
 * @property {{ id: string, name: Record<string, string> } | null} category
 *   - The new category.
 * @property {{ id: string, kind: string, name: Record<string, string> } | null} tag
 *   - The new tag.
 * @property {string} reason - Why, for the admin.
 * @property {"high" | "medium" | "low"} confidence - How sure Claude is.
 */

/**
 * A product as the agents see it, with its tags.
 * @typedef {Product & { tags?: string[] }} AgentProduct
 */

/**
 * What exists, for the checks.
 * @typedef {object} CheckContext
 * @property {AgentProduct[]} publicProducts - Public catalogue.
 * @property {Set<string>} categoryIds - Category ids.
 * @property {Set<string>} tagIds - Tag ids.
 */

// Constants ------------------------------------------------------------------

/** Most suggested products sent to Claude in one request. */
export const MAX_PRODUCTS_PER_REQUEST = 10;

/** Tag kinds (alpha plan, 4.3). */
export const TAG_KINDS = Object.freeze(["label", "diet", "contains", "health"]);

/** Ids of new categories, tags and variants: lowercase words and dashes. */
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 40;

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

const VARIANT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["id", "name"],
  properties: { id: { type: "string" }, name: NAMES_SCHEMA },
});

const PRODUCT_FIELDS_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["name", "categoryId", "variants", "tags"],
  properties: {
    name: NAMES_SCHEMA,
    categoryId: { type: "string" },
    variants: { type: "array", items: VARIANT_SCHEMA },
    tags: { type: "array", items: { type: "string" } },
  },
});

const STRING_LIST = Object.freeze({ type: "array", items: { type: "string" } });

const NEW_CATEGORIES_SCHEMA = Object.freeze({
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "name", "productIds", "reason"],
    properties: { id: { type: "string" }, name: NAMES_SCHEMA, productIds: STRING_LIST, reason: { type: "string" } },
  },
});

const NEW_TAGS_SCHEMA = Object.freeze({
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind", "name", "productIds", "reason"],
    properties: {
      id: { type: "string" },
      kind: { type: "string", enum: [...TAG_KINDS] },
      name: NAMES_SCHEMA,
      productIds: STRING_LIST,
      reason: { type: "string" },
    },
  },
});

const CONFIDENCE_SCHEMA = Object.freeze({ type: "string", enum: [...CONFIDENCES] });

/**
 * The promote agent's answer (structured outputs). Every field is
 * required, so unused ones come back empty rather than missing.
 */
export const PROMOTE_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["decisions", "newCategories", "newTags"],
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["productId", "decision", "product", "intoId", "variant", "reason", "confidence"],
        properties: {
          productId: { type: "string" },
          decision: { type: "string", enum: ["publish", "merge", "mergeAsVariant", "unclear"] },
          product: PRODUCT_FIELDS_SCHEMA,
          intoId: { type: "string" },
          variant: VARIANT_SCHEMA,
          reason: { type: "string" },
          confidence: CONFIDENCE_SCHEMA,
        },
      },
    },
    newCategories: NEW_CATEGORIES_SCHEMA,
    newTags: NEW_TAGS_SCHEMA,
  },
});

/** The review agent's answer (structured outputs). */
export const REVIEW_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["findings", "newCategories", "newTags"],
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "productId", "intoId", "variant", "product", "reason", "confidence"],
        properties: {
          kind: { type: "string", enum: ["merge", "mergeAsVariant", "edit", "flag"] },
          productId: { type: "string" },
          intoId: { type: "string" },
          variant: VARIANT_SCHEMA,
          product: PRODUCT_FIELDS_SCHEMA,
          reason: { type: "string" },
          confidence: CONFIDENCE_SCHEMA,
        },
      },
    },
    newCategories: NEW_CATEGORIES_SCHEMA,
    newTags: NEW_TAGS_SCHEMA,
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
 * @param {unknown} id - Untrusted id.
 * @returns {id is string} True for a short lowercase id with dashes.
 */
export function isSlug(id) {
  return typeof id === "string" && id.length <= MAX_SLUG_LENGTH && SLUG.test(id);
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
 * @param {unknown} confidence - Untrusted value.
 * @returns {"high" | "medium" | "low"} The value, or "low".
 */
function cleanConfidence(confidence) {
  return CONFIDENCES.includes(/** @type {string} */ (confidence)) ? /** @type {any} */ (confidence) : "low";
}

/**
 * Names in all three languages, trimmed, or null when one is missing.
 * @param {unknown} raw - Untrusted names.
 * @returns {Record<string, string> | null} Names.
 */
export function threeNames(raw) {
  if (!isObject(raw)) {
    return null;
  }
  /** @type {Record<string, string>} */
  const names = {};
  for (const language of SUPPORTED_LANGUAGES) {
    const value = typeof raw[language] === "string" ? raw[language].trim().slice(0, 60) : "";
    if (!value) {
      return null;
    }
    names[language] = value;
  }
  return names;
}

/**
 * A proposal with every field, so callers only set what they use.
 * @param {Partial<CheckedProposal> & { kind: ProposalKind, productIds: string[] }} fields
 *   - Fields to set.
 * @returns {CheckedProposal} Proposal.
 */
function proposal(fields) {
  return {
    changes: null,
    intoId: null,
    variant: null,
    category: null,
    tag: null,
    reason: "",
    confidence: "low",
    ...fields,
  };
}

/**
 * Find a public product with the same name, in any language, as one of
 * the given names.
 * @param {Record<string, string>} names - Names to look for.
 * @param {Product[]} publicProducts - Public catalogue.
 * @param {string} [exceptId] - A product to leave out (itself).
 * @returns {Product | undefined} The product with that name.
 */
export function findSameName(names, publicProducts, exceptId) {
  const wanted = new Set(Object.values(names).map(comparableName).filter(Boolean));
  return publicProducts.find(
    (product) => product.id !== exceptId && Object.values(product.name).some((name) => wanted.has(comparableName(name))),
  );
}

/**
 * The text a fingerprint is made of, so the same advice is recognised
 * when Claude gives it again (and not offered again once rejected).
 * @param {CheckedProposal} checked - Proposal.
 * @returns {string} Fingerprint, e.g. "merge:p-1>potatoes".
 */
export function fingerprint(checked) {
  const [first] = checked.productIds;
  switch (checked.kind) {
    case "merge":
    case "mergeAsVariant":
      return `${checked.kind}:${first}>${checked.intoId}`;
    case "edit":
      return `edit:${first}:${Object.keys(checked.changes?.[first] ?? {}).sort().join(",")}`;
    case "newCategory":
      return `newCategory:${checked.category?.id}`;
    case "newTag":
      return `newTag:${checked.tag?.id}`;
    default:
      return `${checked.kind}:${first}`;
  }
}

// Shared checks --------------------------------------------------------------

/**
 * Check a product's full set of fields (names in all three languages,
 * category, variants, known tags).
 * @param {string} productId - Product id.
 * @param {unknown} raw - Claude's fields (untrusted).
 * @param {CheckContext} context - What exists.
 * @param {string[]} notes - Problems found (appended to).
 * @returns {Required<ProductFields> | null} Clean fields, or null.
 */
function checkFields(productId, raw, { categoryIds, tagIds }, notes) {
  const fields = isObject(raw) ? raw : {};
  const variants = Array.isArray(fields.variants) ? fields.variants : [];
  const validated = validateProduct({ id: productId, categoryId: fields.categoryId, name: fields.name, variants }, categoryIds);
  if (typeof validated === "string") {
    notes.push(`${productId}: ${validated}`);
    return null;
  }
  const missing = SUPPORTED_LANGUAGES.filter((language) => !validated.name[language]);
  if (missing.length > 0) {
    notes.push(`${productId}: no name in ${missing.join(", ")}`);
    return null;
  }
  const badVariant = (validated.variants ?? []).find((variant) => !isSlug(variant.id));
  if (badVariant) {
    notes.push(`${productId}: variant id ${badVariant.id} is not a short lowercase id`);
    return null;
  }
  const rawTags = Array.isArray(fields.tags) ? fields.tags.filter((tag) => typeof tag === "string") : [];
  const unknownTags = rawTags.filter((tag) => !tagIds.has(tag));
  if (unknownTags.length > 0) {
    notes.push(`${productId}: unknown tags left out (${unknownTags.join(", ")})`);
  }
  return {
    name: validated.name,
    categoryId: validated.categoryId,
    variants: validated.variants ?? [],
    tags: [...new Set(rawTags.filter((tag) => tagIds.has(tag)))],
  };
}

/**
 * Check a merge as a variant: the target is public, and the variant has a
 * short id and names in all three languages. When the target already has
 * a variant with that id, that one is used.
 * @param {string} productId - Product that goes away.
 * @param {Record<string, any>} raw - Claude's decision.
 * @param {Map<string, AgentProduct>} publicById - Public products.
 * @param {string[]} notes - Problems found (appended to).
 * @returns {CheckedProposal | null} Proposal, or null.
 */
function checkVariantMerge(productId, raw, publicById, notes) {
  const into = publicById.get(raw.intoId);
  if (!into || raw.intoId === productId) {
    notes.push(`${productId}: merge target ${String(raw.intoId)} is not another shared product`);
    return null;
  }
  const variantId = isObject(raw.variant) ? raw.variant.id : undefined;
  const existing = into.variants?.find((variant) => variant.id === variantId);
  const names = existing ? existing.name : threeNames(raw.variant?.name);
  if (!isSlug(variantId) || !names) {
    notes.push(`${productId}: the new kind needs a short id and names in en, ca and es`);
    return null;
  }
  return proposal({
    kind: "mergeAsVariant",
    productIds: [productId, into.id],
    intoId: into.id,
    variant: { id: variantId, name: names },
    reason: cleanReason(raw.reason),
    confidence: cleanConfidence(raw.confidence),
  });
}

/**
 * Check new categories and tags Claude suggests. Ids must be new, short
 * and lowercase; names in all three languages; listed products must be
 * among those given.
 * @param {Record<string, any>} answer - Claude's answer.
 * @param {CheckContext} context - What exists.
 * @param {Set<string>} productIds - Products the new ones may list.
 * @param {string[]} notes - Problems found (appended to).
 * @returns {CheckedProposal[]} Proposals.
 */
function checkNewCategoriesAndTags(answer, { categoryIds, tagIds }, productIds, notes) {
  /** @type {CheckedProposal[]} */
  const proposals = [];
  const newCategories = Array.isArray(answer.newCategories) ? answer.newCategories.filter(isObject) : [];
  for (const raw of newCategories) {
    const name = threeNames(raw.name);
    if (!isSlug(raw.id) || categoryIds.has(raw.id) || !name) {
      notes.push(`new category ${String(raw.id)}: needs a new short id and names in en, ca and es`);
      continue;
    }
    proposals.push(
      proposal({
        kind: "newCategory",
        productIds: (Array.isArray(raw.productIds) ? raw.productIds : []).filter((id) => productIds.has(id)),
        category: { id: raw.id, name },
        reason: cleanReason(raw.reason),
        confidence: "medium",
      }),
    );
  }
  const newTags = Array.isArray(answer.newTags) ? answer.newTags.filter(isObject) : [];
  for (const raw of newTags) {
    const name = threeNames(raw.name);
    if (!isSlug(raw.id) || tagIds.has(raw.id) || !TAG_KINDS.includes(raw.kind) || !name) {
      notes.push(`new tag ${String(raw.id)}: needs a new short id, a known kind and names in en, ca and es`);
      continue;
    }
    proposals.push(
      proposal({
        kind: "newTag",
        productIds: (Array.isArray(raw.productIds) ? raw.productIds : []).filter((id) => productIds.has(id)),
        tag: { id: raw.id, kind: raw.kind, name },
        reason: cleanReason(raw.reason),
        confidence: "medium",
      }),
    );
  }
  return proposals;
}

// Promote agent --------------------------------------------------------------

/**
 * Turn the promote agent's answer into proposals, one per suggested
 * product that was asked about, plus any new categories and tags.
 * Unknown products, categories and targets are dropped; unknown tags are
 * left out; a publish whose name a shared product already has becomes a
 * low-confidence merge.
 * @param {unknown} answer - Claude's parsed answer (untrusted).
 * @param {CheckContext & { suggested: AgentProduct[] }} context - What
 *   exists, and the products that were sent.
 * @returns {{ proposals: CheckedProposal[], notes: string[] }} Checked
 *   proposals, and what was dropped or changed and why.
 */
export function checkPromoteAnswer(answer, context) {
  /** @type {string[]} */
  const notes = [];
  /** @type {CheckedProposal[]} */
  const proposals = [];
  const parsed = isObject(answer) ? answer : {};
  const decisions = Array.isArray(parsed.decisions) ? parsed.decisions.filter(isObject) : [];
  const publicById = new Map(context.publicProducts.map((product) => [product.id, product]));

  for (const product of context.suggested) {
    const decision = decisions.find((candidate) => candidate.productId === product.id);
    if (!decision) {
      notes.push(`${product.id}: no decision`);
      continue;
    }
    const reason = cleanReason(decision.reason);
    const confidence = cleanConfidence(decision.confidence);

    if (decision.decision === "merge") {
      if (!publicById.has(decision.intoId)) {
        notes.push(`${product.id}: merge target ${String(decision.intoId)} is not a shared product`);
        continue;
      }
      proposals.push(
        proposal({ kind: "merge", productIds: [product.id, decision.intoId], intoId: decision.intoId, reason, confidence }),
      );
    } else if (decision.decision === "mergeAsVariant") {
      const checked = checkVariantMerge(product.id, decision, publicById, notes);
      if (checked) proposals.push(checked);
    } else if (decision.decision === "publish") {
      const fields = checkFields(product.id, decision.product, context, notes);
      if (!fields) continue;
      // A product with the same name already exists: suggest merging into
      // it instead, but say it was not Claude's choice.
      const sameName = findSameName(fields.name, context.publicProducts);
      if (sameName) {
        proposals.push(
          proposal({
            kind: "merge",
            productIds: [product.id, sameName.id],
            intoId: sameName.id,
            reason: `Same name as the shared product “${sameName.name.en ?? sameName.id}”.`,
          }),
        );
        continue;
      }
      proposals.push(
        proposal({ kind: "publish", productIds: [product.id], changes: { [product.id]: fields }, reason, confidence }),
      );
    } else if (decision.decision === "unclear") {
      proposals.push(proposal({ kind: "unclear", productIds: [product.id], reason }));
    } else {
      notes.push(`${product.id}: unknown decision`);
    }
  }
  const allowed = new Set(context.suggested.map((product) => product.id));
  proposals.push(...checkNewCategoriesAndTags(parsed, context, allowed, notes));
  return { proposals, notes };
}

// Review agent ---------------------------------------------------------------

/**
 * Only the fields that differ from the product as it is.
 * @param {AgentProduct} product - Current product.
 * @param {Required<ProductFields>} fields - Proposed fields.
 * @returns {ProductFields} Changed fields (empty when nothing changes).
 */
function changedFields(product, fields) {
  /** @type {Record<string, unknown>} */
  const changed = {};
  /** @type {Record<string, unknown>} */
  const current = { name: product.name, categoryId: product.categoryId, variants: product.variants ?? [], tags: [...(product.tags ?? [])].sort() };
  /** @type {Record<string, unknown>} */
  const proposed = { ...fields, tags: [...fields.tags].sort() };
  for (const key of ["name", "categoryId", "variants", "tags"]) {
    if (JSON.stringify(current[key]) !== JSON.stringify(proposed[key])) {
      changed[key] = /** @type {Record<string, unknown>} */ (fields)[key];
    }
  }
  return changed;
}

/**
 * Turn the review agent's answer into proposals. Products must be public
 * (and in the reviewed set); an edit keeps only the fields that change and
 * is dropped when nothing does; advice the admin already rejected is not
 * offered again.
 * @param {unknown} answer - Claude's parsed answer (untrusted).
 * @param {CheckContext & { reviewedIds: Set<string>,
 *   rejectedFingerprints: Set<string> }} context - What exists, what was
 *   reviewed and what was rejected before.
 * @returns {{ proposals: CheckedProposal[], notes: string[] }} Checked
 *   proposals, and what was dropped and why.
 */
export function checkReviewAnswer(answer, context) {
  /** @type {string[]} */
  const notes = [];
  /** @type {CheckedProposal[]} */
  const proposals = [];
  const parsed = isObject(answer) ? answer : {};
  const findings = Array.isArray(parsed.findings) ? parsed.findings.filter(isObject) : [];
  const publicById = new Map(context.publicProducts.map((product) => [product.id, product]));

  for (const finding of findings) {
    const product = publicById.get(finding.productId);
    if (!product || !context.reviewedIds.has(product.id)) {
      notes.push(`${String(finding.productId)}: not a reviewed shared product`);
      continue;
    }
    const reason = cleanReason(finding.reason);
    const confidence = cleanConfidence(finding.confidence);

    if (finding.kind === "merge") {
      if (!publicById.has(finding.intoId) || finding.intoId === product.id) {
        notes.push(`${product.id}: merge target ${String(finding.intoId)} is not another shared product`);
        continue;
      }
      proposals.push(
        proposal({ kind: "merge", productIds: [product.id, finding.intoId], intoId: finding.intoId, reason, confidence }),
      );
    } else if (finding.kind === "mergeAsVariant") {
      const checked = checkVariantMerge(product.id, finding, publicById, notes);
      if (checked) proposals.push(checked);
    } else if (finding.kind === "edit") {
      const fields = checkFields(product.id, finding.product, context, notes);
      if (!fields) continue;
      const changed = changedFields(product, fields);
      if (Object.keys(changed).length === 0) {
        notes.push(`${product.id}: the edit changes nothing`);
        continue;
      }
      proposals.push(proposal({ kind: "edit", productIds: [product.id], changes: { [product.id]: changed }, reason, confidence }));
    } else if (finding.kind === "flag") {
      proposals.push(proposal({ kind: "flag", productIds: [product.id], reason, confidence }));
    } else {
      notes.push(`${product.id}: unknown kind`);
    }
  }
  proposals.push(...checkNewCategoriesAndTags(parsed, context, context.reviewedIds, notes));

  const kept = proposals.filter((checked) => !context.rejectedFingerprints.has(fingerprint(checked)));
  if (kept.length < proposals.length) {
    notes.push(`${proposals.length - kept.length} already rejected before, left out`);
  }
  return { proposals: kept, notes };
}
