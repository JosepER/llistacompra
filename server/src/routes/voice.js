/**
 * Voice for the alpha (docs/NEXT_STAGES_PLAN.md, section 3), in two steps:
 * `POST voice/transcribe` turns a short recording into text with Whisper
 * on Cloudflare Workers AI, and `POST voice/interpret` asks Claude what
 * that text wants changed on the list and returns checked suggestions.
 * Neither changes anything: applying the suggestions comes later.
 * `POST voice/feedback` takes a person's word that a request was
 * misunderstood.
 * @module server/routes/voice
 */

import { isSupportedLanguage, localizedName } from "../../../js/i18n.js";
import { checkProposal, FEEDBACK_REASONS, MAX_FEEDBACK_LENGTH, MAX_REQUEST_TEXT_LENGTH } from "../../../js/voice.js";
import { estimateCostUsd } from "../claude.js";
import { HttpError } from "../http.js";
import { addVoiceFeedback, recordVoice } from "../log.js";
import {
  activeItems,
  col,
  loadCategories,
  loadChecklistIds,
  loadCurrentList,
  loadVisibleProducts,
  toAppProduct,
} from "../store.js";
import { interpretWithClaude } from "../voice/claude.js";
import { transcribeWithWhisper } from "../voice/whisper.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

/**
 * The outside services voice uses. The Worker uses the real ones; tests
 * pass fakes through `handleApi`, so they need no network and cost
 * nothing.
 * @typedef {object} VoiceServices
 * @property {typeof transcribeWithWhisper} transcribe - Speech to text.
 * @property {(env: Record<string, any>, input: import("../voice/claude.js").InterpretInput) =>
 *   Promise<{ proposal: unknown, usage: import("../voice/claude.js").ClaudeUsage }>} interpret
 *   - Claude's proposal.
 */

// Constants ------------------------------------------------------------------

/** Recordings per person per day, to stay inside Workers AI's free
 * daily allowance (plan, 3.8). */
export const VOICE_REQUESTS_PER_DAY = 30;

/** Claude requests per person per day: each costs a few cents. */
export const INTERPRET_REQUESTS_PER_DAY = 30;

/** Largest recording accepted, in bytes before base64 (about 30 s). */
export const MAX_AUDIO_BYTES = 700_000;

/** Base64 makes a file a third bigger. */
const MAX_AUDIO_BASE64_LENGTH = Math.ceil((MAX_AUDIO_BYTES * 4) / 3);

/** @type {VoiceServices} */
export const DEFAULT_VOICE_SERVICES = Object.freeze({
  transcribe: transcribeWithWhisper,
  interpret: (env, input) => interpretWithClaude(env, input),
});

// Handler --------------------------------------------------------------------

/**
 * Count one request against today's allowance.
 * @param {Context} ctx - Request context.
 * @param {"voiceUsage" | "interpretUsage"} field - Counter on the user.
 * @param {number} perDay - Allowance.
 * @returns {Promise<void>}
 * @throws {HttpError} 429 when today's requests are used up.
 */
async function countRequest(ctx, field, perDay) {
  const user = currentUser(ctx);
  const day = ctx.now.toISOString().slice(0, 10);
  const used = user[field]?.day === day ? user[field].count : 0;
  if (used >= perDay) {
    throw new HttpError(429, "voice_limit", "No voice requests left today");
  }
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { [field]: { day, count: used + 1 } } });
}

/**
 * The error code of a failed service call, for the voice log.
 * @param {unknown} error - Thrown value.
 * @returns {string} Code, or "server_error".
 */
function errorCodeOf(error) {
  return error instanceof HttpError ? error.code : "server_error";
}

/**
 * Refuse voice when the Worker switched it off.
 * @param {Context} ctx - Request context.
 * @returns {void}
 * @throws {HttpError} 503 when `VOICE_ENABLED` is "false".
 */
function checkEnabled(ctx) {
  if (ctx.env.VOICE_ENABLED === "false") {
    throw new HttpError(503, "voice_not_configured", "Voice is switched off");
  }
}

/**
 * `POST voice/transcribe`: what was said in a recording. JSON body (so the
 * same-origin check still applies): `{ audio, language }`, with `audio` a
 * base64 WebM/Opus or MP4/AAC file.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ text: string, requestId: string | null }>} The text,
 *   and the id to report it with.
 */
async function transcribe(ctx) {
  checkEnabled(ctx);
  const user = currentUser(ctx);
  const audio = typeof ctx.body.audio === "string" ? ctx.body.audio : "";
  if (!audio) {
    throw new HttpError(400, "bad_request", "Send { audio }");
  }
  if (audio.length > MAX_AUDIO_BASE64_LENGTH) {
    throw new HttpError(413, "too_large", "Recording is too long");
  }
  const language = isSupportedLanguage(ctx.body.language) ? ctx.body.language : user.prefs?.uiLanguage ?? "en";
  await countRequest(ctx, "voiceUsage", VOICE_REQUESTS_PER_DAY);

  // The household's product names help Whisper spell "skyr" or "pa de
  // pagès" right.
  const [docs, checklistIds] = await Promise.all([
    loadVisibleProducts(ctx.db, user.householdId),
    loadChecklistIds(ctx.db, user.householdId),
  ]);
  const vocabulary = docs
    .filter((/** @type {Doc} */ doc) => checklistIds.has(doc._id))
    .map((/** @type {Doc} */ doc) => {
      const product = toAppProduct(doc);
      return localizedName(product.name, language, product.createdIn);
    });

  const started = Date.now();
  const base = { step: /** @type {const} */ ("transcribe"), user: user._id, language };
  let text;
  try {
    text = await ctx.services.transcribe(ctx.env, { audio, language, vocabulary });
  } catch (error) {
    await recordVoice(ctx.db, ctx.now, { ...base, ok: false, ms: Date.now() - started, error: errorCodeOf(error) });
    throw error;
  }
  const requestId = await recordVoice(ctx.db, ctx.now, { ...base, ok: Boolean(text), ms: Date.now() - started, transcript: text, ...(text ? {} : { error: "voice_nothing_heard" }) });
  if (!text) {
    throw new HttpError(422, "voice_nothing_heard", "Nothing was heard");
  }
  return { text, requestId };
}

/**
 * `POST voice/interpret`: what the text wants changed on the list, as
 * suggested actions. Claude matches it against the household's checklist
 * first and the central catalogue second; `checkProposal` then checks
 * every line against the real products and list. Changes nothing.
 * @param {Context} ctx - Request context; body `{ text, language }`.
 * @returns {Promise<{ lines: import("../../../js/voice.js").VoiceLine[], requestId: string | null }>}
 *   Suggested actions, and the id to report them with.
 */
async function interpret(ctx) {
  checkEnabled(ctx);
  const user = currentUser(ctx);
  const text = typeof ctx.body.text === "string" ? ctx.body.text.trim() : "";
  if (!text) {
    throw new HttpError(400, "bad_request", "Send { text }");
  }
  if (text.length > MAX_REQUEST_TEXT_LENGTH) {
    throw new HttpError(413, "too_large", "Text is too long");
  }
  const language = isSupportedLanguage(ctx.body.language) ? ctx.body.language : user.prefs?.uiLanguage ?? "en";
  await countRequest(ctx, "interpretUsage", INTERPRET_REQUESTS_PER_DAY);

  const [docs, checklistIds, list, categories] = await Promise.all([
    loadVisibleProducts(ctx.db, user.householdId),
    loadChecklistIds(ctx.db, user.householdId),
    loadCurrentList(ctx.db, user.householdId, ctx.now),
    loadCategories(ctx.db),
  ]);
  const products = docs.map((/** @type {Doc} */ doc) => ({ ...toAppProduct(doc), status: doc.status }));
  const items = activeItems(list);

  const started = Date.now();
  const base = { step: /** @type {const} */ ("interpret"), user: user._id, language, transcript: text };
  let answer;
  try {
    answer = await ctx.services.interpret(ctx.env, { transcript: text, language, products, checklistIds, items, categories });
  } catch (error) {
    await recordVoice(ctx.db, ctx.now, { ...base, ok: false, ms: Date.now() - started, error: errorCodeOf(error) });
    throw error;
  }
  const { proposal, usage } = answer;
  const categoryIds = categories.map((category) => category.id);
  const lines = checkProposal({ proposal, products, checklistIds, items, categoryIds });
  const requestId = await recordVoice(ctx.db, ctx.now, {
    ...base,
    ok: true,
    ms: Date.now() - started,
    lineCount: lines.length,
    lines,
    usage,
    costUsd: usage?.model ? estimateCostUsd(usage) : 0,
  });
  return { lines, requestId };
}

/**
 * `POST voice/feedback`: "That's not what I meant", about one of the
 * person's own voice requests. It works with voice switched off too, as
 * the request it is about was already made.
 * @param {Context} ctx - Request context; body
 *   `{ requestId, reason, meant }`, the last two optional.
 * @returns {Promise<{ ok: true }>} Done.
 */
async function feedback(ctx) {
  const { requestId, reason } = ctx.body;
  if (typeof requestId !== "string" || !requestId) {
    throw new HttpError(400, "bad_request", "Send { requestId }");
  }
  const meant = typeof ctx.body.meant === "string" ? ctx.body.meant.trim().slice(0, MAX_FEEDBACK_LENGTH) : "";
  const found = await addVoiceFeedback(ctx.db, ctx.now, {
    requestId,
    user: currentUser(ctx)._id,
    reason: FEEDBACK_REASONS.includes(reason) ? reason : "",
    meant,
  });
  if (!found) {
    throw new HttpError(404, "not_found", "Voice request not found");
  }
  return { ok: true };
}

/** @type {Route[]} */
export const voiceRoutes = [
  { method: "POST", path: "voice/transcribe", access: "user", handler: transcribe },
  { method: "POST", path: "voice/interpret", access: "user", handler: interpret },
  { method: "POST", path: "voice/feedback", access: "user", handler: feedback },
];
