/**
 * The review agent's Claude request (docs/CATALOGUE_AGENTS_PLAN.md,
 * section 3): reads the shared catalogue, or one category of it, and
 * proposes merges of duplicates, fixes to names, categories, variants and
 * tags, things for the admin to look at, and new categories or tags. It
 * runs only when the admin starts it (owner's decision, 2026-12-11). The
 * answer is checked by `checkReviewAnswer` (js/curation.js), and nothing
 * is written until the admin approves.
 * @module server/curation/review
 */

import { REVIEW_SCHEMA } from "../../../js/curation.js";
import { askClaudeForJson, DEFAULT_CLAUDE_MODEL } from "../claude.js";
import { agentProductLine, catalogueText, PRODUCT_LINE_HELP, SHARED_RULES } from "./prompt.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../claude.js").ClaudeUsage} ClaudeUsage */

/**
 * What the review agent reads: the catalogue, which products to review,
 * and advice the admin rejected before.
 * @typedef {import("./prompt.js").CatalogueInput & {
 *   reviewIds: string[] | null, rejected: string[] }} ReviewInput
 */

// Constants ------------------------------------------------------------------

/** Finding duplicates and subtle mistakes across the catalogue is the
 * hardest job here, and it runs rarely: more thinking is worth it. */
const EFFORT = "high";
const MAX_TOKENS = 32000;
const TIMEOUT_MS = 120_000;

/** Instructions; cached with the catalogue after them. */
const INSTRUCTIONS = `You review the shared product catalogue of a shopping-list app used by households in Catalonia, in English, Catalan and Spanish. Find what is wrong and propose fixes, as findings:

- "merge": two products are the same thing (also across languages or with different wording). productId is the one to remove, intoId the one to keep (keep the better-named or more general one).
- "mergeAsVariant": productId is really a kind of intoId ("Lactose-free milk" is Milk, kind lactose-free). Give variant: the kind's id and names; when intoId already has that kind, use its variant id.
- "edit": a product has a wrong or clumsy name in a language (spelling, a literal translation, a word not used in Spain or Catalonia), a wrong category, missing or wrong variants, or tags that are not true. In product give the full corrected product: all three names, categoryId, variants and tags, with only the wrong parts changed.
- "flag": something the admin should look at that you should not fix yourself; say what in reason.

Do not merge different products that only look alike (chickpeas and hummus; yogurt and skyr). Most products are fine: only report real problems, and say nothing about matters of taste. Fewer, surer findings are better than many doubtful ones.

${PRODUCT_LINE_HELP}

${SHARED_RULES}`;

// Prompt ---------------------------------------------------------------------

/**
 * The request body for the Messages API.
 * @param {ReviewInput} input - What Claude reads.
 * @param {string} model - Model id.
 * @returns {object} JSON body.
 */
export function buildReviewRequest(input, model) {
  const scope = input.reviewIds
    ? `Review only these products (they are also in the catalogue above; use the whole catalogue to find duplicates):\n<review>\n${input.publicProducts
        .filter((product) => input.reviewIds?.includes(product.id))
        .map(agentProductLine)
        .join("\n")}\n</review>`
    : "Review the whole catalogue above.";
  const rejected = input.rejected.length
    ? `\n\nThe admin already rejected these proposals; do not make them again:\n<rejected>\n${input.rejected.join("\n")}\n</rejected>`
    : "";
  return {
    model,
    max_tokens: MAX_TOKENS,
    system: [
      { type: "text", text: INSTRUCTIONS },
      { type: "text", text: catalogueText(input), cache_control: { type: "ephemeral" } },
    ],
    messages: [{ role: "user", content: `${scope}${rejected}` }],
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: REVIEW_SCHEMA } },
    fallbacks: "default",
  };
}

// Request --------------------------------------------------------------------

/**
 * Ask Claude to review the catalogue. Streaming is not needed: the Worker
 * waits for the whole answer, and the request has its own long timeout.
 * @param {Record<string, any>} env - Worker env (`ANTHROPIC_API_KEY`,
 *   `CURATION_MODEL`).
 * @param {ReviewInput} input - What Claude reads.
 * @param {typeof fetch} [fetchImpl] - `fetch` (tests pass a fake).
 * @returns {Promise<{ answer: unknown, usage: ClaudeUsage }>} Claude's
 *   answer (still to be checked) and its token counts.
 * @throws {import("../http.js").HttpError} 503 without a key, 502 when
 *   the answer is unusable.
 */
export async function reviewWithClaude(env, input, fetchImpl = fetch) {
  const { data, usage } = await askClaudeForJson(
    env,
    buildReviewRequest(input, env.CURATION_MODEL || DEFAULT_CLAUDE_MODEL),
    { errorCode: "curation_failed", logPrefix: "curation", timeoutMs: TIMEOUT_MS, fetchImpl },
  );
  return { answer: data, usage };
}
