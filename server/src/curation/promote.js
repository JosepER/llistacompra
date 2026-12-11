/**
 * The promote agent's Claude request (docs/CATALOGUE_AGENTS_PLAN.md,
 * section 2): for each suggested product, either names in English,
 * Catalan and Spanish with a category, variants and tags, or a merge into
 * a shared product. One Messages API request with structured outputs; the
 * answer is checked by `checkPromoteAnswer` (js/curation.js) before
 * anything is stored, and nothing is written until the admin approves.
 * @module server/curation/promote
 */

import { PROMOTE_SCHEMA } from "../../../js/curation.js";
import { askClaudeForJson, DEFAULT_CLAUDE_MODEL } from "../claude.js";
import { catalogueText, PRODUCT_LINE_HELP, SHARED_RULES } from "./prompt.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../../../js/curation.js").AgentProduct} SuggestedProduct */
/** @typedef {import("../claude.js").ClaudeUsage} ClaudeUsage */

/**
 * What the promote agent reads: the catalogue, and the products to
 * decide on.
 * @typedef {import("./prompt.js").CatalogueInput & { suggested: SuggestedProduct[] }} PromoteInput
 */

// Constants ------------------------------------------------------------------

/** Translating and judging duplicates needs some care: not the lowest. */
const EFFORT = "medium";
const MAX_TOKENS = 16000;
const TIMEOUT_MS = 90_000;

const LANGUAGE_NAMES = Object.freeze({ en: "English", ca: "Catalan", es: "Spanish" });

/**
 * Instructions. They never change between requests, so they and the
 * catalogue after them are cached (prompt caching).
 */
const INSTRUCTIONS = `You look after the shared product catalogue of a shopping-list app used by households in Catalonia. Households can create products that are missing; these "suggested products" have a name in one language only, typed by a person. For each suggested product you get, decide one of:

- "publish": it is a real product that the catalogue does not have yet. In product, give its name in English, Catalan and Spanish (correct the person's spelling), its categoryId, its variants and its tags.
- "merge": the catalogue already has the same product, maybe under another name or in another language ("llet de civada" is "Oat milk"; "pa de motlle" is "Sliced bread"). Give intoId: the id of that shared product.
- "mergeAsVariant": it is a kind of a shared product ("llet sense lactosa" is Milk, kind lactose-free). Give intoId and variant: the kind's id and names. When that product already has the kind, use its variant id.
- "unclear": you cannot tell what it is, or it is not a product (a note, a person's name, a joke). Say why in reason.

Prefer merging when the product means the same as a shared one in any language, even if the words differ. Do not merge different products that only look alike (chickpeas and hummus). When the person's category looks wrong, use the right one.

${PRODUCT_LINE_HELP}

${SHARED_RULES}`;

// Prompt ---------------------------------------------------------------------

/**
 * One suggested product as a prompt line.
 * @param {SuggestedProduct} product - Product.
 * @returns {string} `id | name (language) | category | kinds`.
 */
function suggestedLine(product) {
  const language = product.createdIn ?? "en";
  const name = product.name[language] ?? Object.values(product.name)[0] ?? "";
  let line = `${product.id} | ${name} (typed in ${LANGUAGE_NAMES[language] ?? "English"}) | category ${product.categoryId}`;
  if (product.variants?.length) {
    line += ` | kinds: ${product.variants.map((variant) => Object.values(variant.name)[0] ?? variant.id).join(", ")}`;
  }
  return line;
}

/**
 * The request body for the Messages API.
 * @param {PromoteInput} input - What Claude reads.
 * @param {string} model - Model id.
 * @returns {object} JSON body.
 */
export function buildPromoteRequest(input, model) {
  return {
    model,
    max_tokens: MAX_TOKENS,
    system: [
      { type: "text", text: INSTRUCTIONS },
      { type: "text", text: catalogueText(input), cache_control: { type: "ephemeral" } },
    ],
    messages: [
      {
        role: "user",
        content: `Decide on each of these suggested products, one per line: id | name as typed | category the person chose | kinds they gave.\n<suggested_products>\n${input.suggested.map(suggestedLine).join("\n")}\n</suggested_products>`,
      },
    ],
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: PROMOTE_SCHEMA } },
    fallbacks: "default",
  };
}

// Request --------------------------------------------------------------------

/**
 * Ask Claude to decide on suggested products.
 * @param {Record<string, any>} env - Worker env (`ANTHROPIC_API_KEY`,
 *   `CURATION_MODEL`).
 * @param {PromoteInput} input - What Claude reads.
 * @param {typeof fetch} [fetchImpl] - `fetch` (tests pass a fake).
 * @returns {Promise<{ answer: unknown, usage: ClaudeUsage }>} Claude's
 *   answer (still to be checked) and its token counts.
 * @throws {import("../http.js").HttpError} 503 without a key, 502 when
 *   the answer is unusable.
 */
export async function promoteWithClaude(env, input, fetchImpl = fetch) {
  const { data, usage } = await askClaudeForJson(
    env,
    buildPromoteRequest(input, env.CURATION_MODEL || DEFAULT_CLAUDE_MODEL),
    { errorCode: "curation_failed", logPrefix: "curation", timeoutMs: TIMEOUT_MS, fetchImpl },
  );
  return { answer: data, usage };
}
