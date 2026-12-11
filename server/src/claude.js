/**
 * One Messages API request to Claude, shared by voice
 * (server/src/voice/claude.js) and the catalogue agents
 * (server/src/curation/promote.js). Structured outputs make the answer
 * JSON; this module sends the request, checks why Claude stopped and
 * parses the answer. Callers check its content with plain code.
 *
 * It uses `fetch` instead of the `@anthropic-ai/sdk` package because
 * AGENTS.md asks for the owner's approval before adding a dependency;
 * swapping in the SDK later only touches this file.
 * @module server/claude
 */

import { HttpError } from "./http.js";

// Types ----------------------------------------------------------------------

/**
 * Token counts of one request, for the cost log.
 * @typedef {object} ClaudeUsage
 * @property {string} model - Model that answered.
 * @property {number} inputTokens - Uncached input tokens.
 * @property {number} cachedTokens - Input tokens read from the cache.
 * @property {number} outputTokens - Output tokens (thinking included).
 */

/**
 * How one caller wants its request sent and its failures reported.
 * @typedef {object} ClaudeCallOptions
 * @property {string} errorCode - API error code when Claude fails
 *   (e.g. "voice_failed").
 * @property {string} logPrefix - Event prefix in Workers Logs
 *   (e.g. "voice").
 * @property {number} timeoutMs - Time allowed for one attempt.
 * @property {typeof fetch} [fetchImpl] - `fetch` (tests pass a fake).
 */

// Constants ------------------------------------------------------------------

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2026-10-21";
/** Retries a refused answer on another model instead of failing. */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Model used when the Worker sets none (the current default model). */
export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

/**
 * Price per million tokens in US dollars, for the cost shown to the
 * admin. Cached input is read from the prompt cache.
 */
const PRICES = Object.freeze({
  "claude-opus-5-5": { input: 4, cached: 0.2, output: 20 },
  "claude-sonnet-5-5": { input: 2, cached: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cached: 0.01, output: 0.5 },
});

// Cost -----------------------------------------------------------------------

/**
 * Estimated cost of one request. Unknown models are priced as Opus, so
 * the estimate errs on the high side.
 * @param {ClaudeUsage} usage - Token counts.
 * @returns {number} Dollars, rounded to a tenth of a cent.
 */
export function estimateCostUsd(usage) {
  const known = Object.keys(PRICES).find((model) => usage.model.startsWith(model));
  const price = PRICES[/** @type {keyof typeof PRICES} */ (known ?? DEFAULT_CLAUDE_MODEL)];
  const dollars =
    (usage.inputTokens * price.input + usage.cachedTokens * price.cached + usage.outputTokens * price.output) /
    1_000_000;
  return Math.round(dollars * 1000) / 1000;
}

// Request --------------------------------------------------------------------

/**
 * Send one request, retrying once when the API is busy.
 * @param {string} apiKey - The `ANTHROPIC_API_KEY` secret.
 * @param {object} body - Request body.
 * @param {ClaudeCallOptions} options - Caller settings.
 * @returns {Promise<any>} The parsed response.
 * @throws {HttpError} 502 when the API fails.
 */
async function send(apiKey, body, { errorCode, logPrefix, timeoutMs, fetchImpl = fetch }) {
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
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      return response.json();
    }
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 2) {
      // Only the status and Anthropic's error type are logged: never the
      // request, which holds what people typed or said, nor any header.
      const error = await response.json().catch(() => null);
      console.error(JSON.stringify({ event: `${logPrefix}.claude_error`, status: response.status, type: error?.error?.type }));
      throw new HttpError(502, errorCode, "Claude did not answer");
    }
  }
}

/**
 * Send a request whose answer is JSON (structured outputs) and parse it.
 * @param {Record<string, any>} env - Worker env (`ANTHROPIC_API_KEY`).
 * @param {object} body - Request body, with `output_config.format`.
 * @param {ClaudeCallOptions} options - Caller settings.
 * @returns {Promise<{ data: unknown, usage: ClaudeUsage }>} The parsed
 *   answer (still to be checked) and its token counts.
 * @throws {HttpError} 503 without a key, 502 when the answer is unusable.
 */
export async function askClaudeForJson(env, body, options) {
  if (!env.ANTHROPIC_API_KEY) {
    throw new HttpError(503, "claude_not_configured", "ANTHROPIC_API_KEY is not set");
  }
  const message = await send(env.ANTHROPIC_API_KEY, body, options);
  /** @type {ClaudeUsage} */
  const usage = {
    model: String(message.model ?? ""),
    inputTokens: message.usage?.input_tokens ?? 0,
    cachedTokens: message.usage?.cache_read_input_tokens ?? 0,
    outputTokens: message.usage?.output_tokens ?? 0,
  };
  // Check why it stopped before reading the answer: a refusal or a cut-off
  // answer has no usable JSON.
  if (message.stop_reason !== "end_turn") {
    console.error(JSON.stringify({ event: `${options.logPrefix}.claude_stopped`, stopReason: message.stop_reason, ...usage }));
    throw new HttpError(502, options.errorCode, `Claude stopped: ${message.stop_reason}`);
  }
  const text = (message.content ?? []).find((/** @type {any} */ block) => block.type === "text")?.text ?? "";
  try {
    return { data: JSON.parse(text), usage };
  } catch {
    throw new HttpError(502, options.errorCode, "Claude's answer is not JSON");
  }
}
