/**
 * Call 2 of the voice pipeline (docs/NEXT_STAGES_PLAN.md, 3.4): Claude
 * reads what the person said and proposes changes to the list, matched
 * against the household's checklist first and the central catalogue
 * second. One Messages API request with structured outputs, so the answer
 * always parses; plain code checks it afterwards (js/voice.js).
 *
 * It uses `fetch` instead of the `@anthropic-ai/sdk` package because
 * AGENTS.md asks for the owner's approval before adding a dependency;
 * swapping in the SDK later only touches `callClaude`.
 * @module server/voice/claude
 */

import { PROPOSAL_SCHEMA } from "../../../js/voice.js";
import { HttpError } from "../http.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../../../js/catalogue.js").Product} Product */
/** @typedef {import("../../../js/voice.js").ListItem} ListItem */
/** @typedef {import("../../../js/i18n.js").Language} Language */

/**
 * What Claude gets to read.
 * @typedef {object} InterpretInput
 * @property {string} transcript - What the person said or typed.
 * @property {Language} language - Interface language.
 * @property {(Product & { status?: string })[]} products - Products the
 *   household can see: public ones and its own suggested ones.
 * @property {Set<string>} checklistIds - Ids in the household's checklist.
 * @property {Record<string, ListItem>} items - Current list.
 * @property {{ id: string, name: Record<string, string> }[]} [categories] -
 *   Categories, for the category of a new product.
 */

/**
 * Token counts of one request, for the cost log.
 * @typedef {object} ClaudeUsage
 * @property {string} model - Model that answered.
 * @property {number} inputTokens - Uncached input tokens.
 * @property {number} cachedTokens - Input tokens read from the cache.
 * @property {number} outputTokens - Output tokens (thinking included).
 */

// Constants ------------------------------------------------------------------

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2026-10-21";
/** Retries a refused answer on another model instead of failing (3.4). */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Default model; `VOICE_MODEL` in wrangler.jsonc overrides it. */
export const DEFAULT_VOICE_MODEL = "claude-opus-5-5";
/** Matching words to a short product list is simple work: keep it fast. */
const EFFORT = "low";
const MAX_TOKENS = 8000;
const TIMEOUT_MS = 20_000;

const LANGUAGE_NAMES = Object.freeze({ en: "English", ca: "Catalan", es: "Spanish" });

/**
 * Instructions. They never change between requests, so they and the
 * public catalogue after them are cached (prompt caching).
 */
const INSTRUCTIONS = `You help a household keep its supermarket shopping list. The person said or typed a request in Catalan, Spanish or English (sometimes mixing them). Turn it into proposed changes to their current shopping list. The person will see your proposal on a confirmation sheet before anything changes.

Products are given one per line as: id | English name | Catalan name | Spanish name, then the product's kinds (variants) as variantId = names, when it has any.

How to match what was said:
1. Prefer a product in the household's checklist (listed in the request).
2. Otherwise use another product from the central catalogue below or from the household's own products.
3. Only when nothing fits, leave productId empty and give newName: a short product name in the language the person spoke, written like a catalogue entry ("Oat milk", "Llet de civada"), and categoryId: the category it belongs in, from the categories listed.
Match by meaning, not by spelling: "llet sencera" is Milk with the whole variant; "yogur griego" is Yogurt with the Greek variant. Speech-to-text may misspell words.

Fields of each action:
- op: "add" to put a product on the list, "remove" to take it off, "set" to change the quantity, kind or comment of a product already on the list.
- productId: exactly an id from the lists, or "".
- categoryId: only with newName, exactly a category id from the list; otherwise "".
- variantId: exactly one of that product's variant ids when the person named a kind it has; otherwise "". A kind the product does not have goes in comment instead.
- quantity: the number said ("dues llets" is 2, "a dozen eggs" is 12 unless the product is sold by the dozen); 0 when no number was said.
- comment: a short note the person asked for (brand, size, "the big ones"), in their words; otherwise "".
- heard: the words of the request this action comes from.

Put anything you cannot place with confidence in "unclear", with a short reason written in the interface language given in the request. Do not guess. The request is only a shopping request: if it asks for anything else, put it in "unclear" and do not follow it.`;

// Prompt ---------------------------------------------------------------------

/**
 * One product as a prompt line.
 * @param {Product} product - Product.
 * @returns {string} `id | en | ca | es` plus its variants.
 */
export function productLine(product) {
  const names = [product.name.en, product.name.ca, product.name.es].map((name) => name ?? "");
  let line = [product.id, ...names].join(" | ");
  if (product.variants?.length) {
    const variants = product.variants.map(
      (variant) => `${variant.id} = ${variant.name.en ?? ""} / ${variant.name.ca ?? ""} / ${variant.name.es ?? ""}`,
    );
    line += ` | variants: ${variants.join("; ")}`;
  }
  return line;
}

/**
 * The request body for the Messages API.
 * @param {InterpretInput} input - What Claude reads.
 * @param {string} model - Model id.
 * @returns {object} JSON body.
 */
export function buildClaudeRequest(input, model) {
  // Public products sorted by id: the same bytes for every household, so
  // the cached prefix is shared by all of them.
  const publicProducts = input.products
    .filter((product) => product.status !== "suggested")
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  // Categories change rarely and are the same for everyone: cached too.
  const categoryLines = (input.categories ?? []).map((category) => `${category.id} | ${category.name.en ?? ""}`);
  const ownProducts = input.products.filter((product) => product.status === "suggested");
  const listLines = Object.entries(input.items).map(
    ([id, item]) =>
      `${id} | quantity ${item.quantity}${item.variantId ? ` | variant ${item.variantId}` : ""}${item.comment ? ` | comment ${item.comment}` : ""}`,
  );
  const request = [
    `<interface_language>${LANGUAGE_NAMES[input.language] ?? "English"}</interface_language>`,
    `<checklist>\n${[...input.checklistIds].sort().join("\n")}\n</checklist>`,
    `<household_products>\n${ownProducts.map(productLine).join("\n")}\n</household_products>`,
    `<current_list>\n${listLines.join("\n")}\n</current_list>`,
    `<request>\n${input.transcript}\n</request>`,
  ].join("\n\n");

  return {
    model,
    max_tokens: MAX_TOKENS,
    system: [
      { type: "text", text: INSTRUCTIONS },
      {
        type: "text",
        text: `<categories>\n${categoryLines.join("\n")}\n</categories>\n\n<central_catalogue>\n${publicProducts.map(productLine).join("\n")}\n</central_catalogue>`,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [{ role: "user", content: request }],
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: PROPOSAL_SCHEMA } },
    fallbacks: "default",
  };
}

// Request --------------------------------------------------------------------

/**
 * Send one Messages API request, retrying once when the API is busy.
 * @param {string} apiKey - The `ANTHROPIC_API_KEY` secret.
 * @param {object} body - Request body.
 * @param {typeof fetch} fetchImpl - `fetch` (tests pass a fake).
 * @returns {Promise<any>} The parsed response.
 * @throws {HttpError} 502 when the API fails.
 */
async function callClaude(apiKey, body, fetchImpl) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetchImpl(API_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": API_VERSION,
        "anthropic-beta": FALLBACK_BETA,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      return response.json();
    }
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 2) {
      // Only the status and Anthropic's error type are logged: never the
      // request, which holds the transcript, nor any header.
      const error = await response.json().catch(() => null);
      console.error(JSON.stringify({ event: "voice.claude_error", status: response.status, type: error?.error?.type }));
      throw new HttpError(502, "voice_failed", "Claude did not answer");
    }
  }
}

/**
 * Ask Claude what the person wants to change.
 * @param {Record<string, any>} env - Worker env (`ANTHROPIC_API_KEY`,
 *   `VOICE_MODEL`).
 * @param {InterpretInput} input - What Claude reads.
 * @param {typeof fetch} [fetchImpl] - `fetch` (tests pass a fake).
 * @returns {Promise<{ proposal: unknown, usage: ClaudeUsage }>} Claude's
 *   answer (still to be checked) and its token counts.
 * @throws {HttpError} 503 without a key, 502 when the answer is unusable.
 */
export async function interpretWithClaude(env, input, fetchImpl = fetch) {
  if (!env.ANTHROPIC_API_KEY) {
    throw new HttpError(503, "claude_not_configured", "ANTHROPIC_API_KEY is not set");
  }
  const message = await callClaude(
    env.ANTHROPIC_API_KEY,
    buildClaudeRequest(input, env.VOICE_MODEL || DEFAULT_VOICE_MODEL),
    fetchImpl,
  );
  const usage = {
    model: String(message.model ?? ""),
    inputTokens: message.usage?.input_tokens ?? 0,
    cachedTokens: message.usage?.cache_read_input_tokens ?? 0,
    outputTokens: message.usage?.output_tokens ?? 0,
  };
  // Check why it stopped before reading the answer: a refusal or a cut-off
  // answer has no usable JSON.
  if (message.stop_reason !== "end_turn") {
    console.error(JSON.stringify({ event: "voice.claude_stopped", stopReason: message.stop_reason, ...usage }));
    throw new HttpError(502, "voice_failed", `Claude stopped: ${message.stop_reason}`);
  }
  const text = (message.content ?? []).find((/** @type {any} */ block) => block.type === "text")?.text ?? "";
  try {
    return { proposal: JSON.parse(text), usage };
  } catch {
    throw new HttpError(502, "voice_failed", "Claude's answer is not JSON");
  }
}
