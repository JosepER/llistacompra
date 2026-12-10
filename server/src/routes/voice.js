/**
 * Speech to text for the alpha (docs/NEXT_STAGES_PLAN.md, section 3, first
 * step): `POST voice/transcribe` turns a short recording into text with
 * Whisper on Cloudflare Workers AI and returns it. Nothing else happens
 * with the text yet.
 * @module server/routes/voice
 */

import { isSupportedLanguage, localizedName } from "../../../js/i18n.js";
import { HttpError } from "../http.js";
import { col, loadChecklistIds, loadVisibleProducts, toAppProduct } from "../store.js";
import { transcribeWithWhisper } from "../voice/whisper.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

/**
 * The outside services voice uses. The Worker uses the real one; tests
 * pass a fake through `handleApi`, so they need no network.
 * @typedef {object} VoiceServices
 * @property {typeof transcribeWithWhisper} transcribe - Speech to text.
 */

// Constants ------------------------------------------------------------------

/** Recordings per person per day, to stay inside Workers AI's free
 * daily allowance (plan, 3.8). */
export const VOICE_REQUESTS_PER_DAY = 30;

/** Largest recording accepted, in bytes before base64 (about 30 s). */
export const MAX_AUDIO_BYTES = 700_000;

/** Base64 makes a file a third bigger. */
const MAX_AUDIO_BASE64_LENGTH = Math.ceil((MAX_AUDIO_BYTES * 4) / 3);

/** @type {VoiceServices} */
export const DEFAULT_VOICE_SERVICES = Object.freeze({ transcribe: transcribeWithWhisper });

// Handler --------------------------------------------------------------------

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

/**
 * `POST voice/transcribe`: what was said in a recording. JSON body (so the
 * same-origin check still applies): `{ audio, language }`, with `audio` a
 * base64 WebM/Opus or MP4/AAC file.
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ text: string }>} The text.
 */
async function transcribe(ctx) {
  if (ctx.env.VOICE_ENABLED === "false") {
    throw new HttpError(503, "voice_not_configured", "Voice is switched off");
  }
  const user = currentUser(ctx);
  const audio = typeof ctx.body.audio === "string" ? ctx.body.audio : "";
  if (!audio) {
    throw new HttpError(400, "bad_request", "Send { audio }");
  }
  if (audio.length > MAX_AUDIO_BASE64_LENGTH) {
    throw new HttpError(413, "too_large", "Recording is too long");
  }
  const language = isSupportedLanguage(ctx.body.language) ? ctx.body.language : user.prefs?.uiLanguage ?? "en";
  await countRequest(ctx);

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
  const text = await ctx.services.transcribe(ctx.env, { audio, language, vocabulary });
  // Timing and size only: what was said stays out of the logs.
  console.log(JSON.stringify({ event: "voice.transcribe", user: user._id.slice(0, 8), ms: Date.now() - started, chars: text.length }));
  if (!text) {
    throw new HttpError(422, "voice_nothing_heard", "Nothing was heard");
  }
  return { text };
}

/** @type {Route[]} */
export const voiceRoutes = [{ method: "POST", path: "voice/transcribe", access: "user", handler: transcribe }];
