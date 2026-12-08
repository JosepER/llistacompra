/**
 * Voice requests (docs/NEXT_STAGES_PLAN.md, section 3), up to the
 * confirmation sheet: `POST voice/interpret` transcribes a recording (or
 * takes typed text), asks Claude what to change and returns checked lines
 * for the sheet. It changes nothing; applying is the next step.
 * @module server/routes/voice
 */

import { isSupportedLanguage, localizedName } from "../../../js/i18n.js";
import { checkProposal, MAX_AUDIO_BYTES, MAX_REQUEST_TEXT_LENGTH } from "../../../js/voice.js";
import { HttpError } from "../http.js";
import { activeItems, col, loadChecklistIds, loadCurrentList, loadVisibleProducts, toAppProduct } from "../store.js";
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

/** Voice requests per person per day (plan, 3.8). */
export const VOICE_REQUESTS_PER_DAY = 30;

/** @type {VoiceServices} */
export const DEFAULT_VOICE_SERVICES = Object.freeze({
  transcribe: transcribeWithWhisper,
  interpret: (env, input) => interpretWithClaude(env, input),
});

/** Base64 makes a file a third bigger. */
const MAX_AUDIO_BASE64_LENGTH = Math.ceil((MAX_AUDIO_BYTES * 4) / 3);

// Access ---------------------------------------------------------------------

/**
 * True when this person may use voice: the admin always, others when the
 * admin switched it on for them (plan, question 9.3), and nobody when
 * `VOICE_ENABLED` is "false".
 * @param {Doc} user - User document.
 * @param {Record<string, any>} env - Worker env.
 * @returns {boolean} Allowed.
 */
export function canUseVoice(user, env) {
  if (env.VOICE_ENABLED === "false") {
    return false;
  }
  return user.role === "admin" || user.features?.voice === true;
}

/**
 * Count one request against today's allowance.
 * @param {Context} ctx - Request context.
 * @returns {Promise<void>}
 * @throws {HttpError} 429 when today's requests are used up.
 */
async function countRequest(ctx) {
  const user = currentUser(ctx);
  const day = ctx.now.toISOString().slice(0, 10);
  const used = user.voiceUsage?.day === day ? user.voiceUsage.count : 0;
  if (used >= VOICE_REQUESTS_PER_DAY) {
    throw new HttpError(429, "voice_limit", "No voice requests left today");
  }
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { voiceUsage: { day, count: used + 1 } } });
}

// Handler --------------------------------------------------------------------

/**
 * `POST voice/interpret`: what the person wants to change, as lines for
 * the confirmation sheet. JSON body (so the same-origin check still
 * applies): `{ text }` for a typed request, or `{ audio }` with a base64
 * recording.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ transcript, lines }`.
 */
async function interpret(ctx) {
  const user = currentUser(ctx);
  if (!canUseVoice(user, ctx.env)) {
    throw new HttpError(403, "voice_not_allowed", "Voice is not switched on for this account");
  }
  const text = typeof ctx.body.text === "string" ? ctx.body.text.trim() : "";
  const audio = typeof ctx.body.audio === "string" ? ctx.body.audio : "";
  if (!text && !audio) {
    throw new HttpError(400, "bad_request", "Send text or audio");
  }
  if (text.length > MAX_REQUEST_TEXT_LENGTH || audio.length > MAX_AUDIO_BASE64_LENGTH) {
    throw new HttpError(413, "too_large", "Request is too long");
  }
  const language = isSupportedLanguage(ctx.body.language) ? ctx.body.language : user.prefs?.uiLanguage ?? "en";
  await countRequest(ctx);

  const [docs, checklistIds, list] = await Promise.all([
    loadVisibleProducts(ctx.db, user.householdId),
    loadChecklistIds(ctx.db, user.householdId),
    loadCurrentList(ctx.db, user.householdId, ctx.now),
  ]);
  const products = docs.map((/** @type {Doc} */ doc) => ({ ...toAppProduct(doc), status: doc.status }));
  const items = activeItems(list);

  let transcript = text;
  if (!transcript) {
    const vocabulary = products
      .filter((product) => checklistIds.has(product.id))
      .map((product) => localizedName(product.name, language, product.createdIn));
    transcript = await ctx.services.transcribe(ctx.env, { audio, language, vocabulary });
  }
  if (!transcript) {
    throw new HttpError(422, "voice_nothing_heard", "Nothing was heard");
  }

  const started = Date.now();
  const { proposal, usage } = await ctx.services.interpret(ctx.env, { transcript, language, products, checklistIds, items });
  // Counts and timing only: the transcript stays out of the logs.
  console.log(JSON.stringify({ event: "voice.interpret", user: user._id.slice(0, 8), ms: Date.now() - started, ...usage }));
  return { transcript, lines: checkProposal({ proposal, products, checklistIds, items }) };
}

/** @type {Route[]} */
export const voiceRoutes = [{ method: "POST", path: "voice/interpret", access: "user", handler: interpret }];
