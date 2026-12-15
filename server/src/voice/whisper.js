/**
 * Step 1 of the voice pipeline (docs/NEXT_STAGES_PLAN.md, 3.3): speech to
 * text with Whisper on Cloudflare Workers AI, through the `AI` binding of
 * wrangler.jsonc. No account or key beyond Cloudflare's; audio is not
 * stored.
 * @module server/voice/whisper
 */

import { HttpError } from "../http.js";
import { logLine } from "../log.js";

// Constants ------------------------------------------------------------------

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** Whisper reads at most a short prompt; longer hints are cut. */
const MAX_HINT_LENGTH = 600;

// Transcription --------------------------------------------------------------

/**
 * The vocabulary hint: product names in the person's language, so Whisper
 * spells "skyr" or "pa de pagès" right.
 * @param {string[]} names - Product names, most relevant first.
 * @returns {string} Comma-separated names, cut to Whisper's limit.
 */
export function vocabularyHint(names) {
  let hint = "";
  for (const name of names) {
    const next = hint ? `${hint}, ${name}` : name;
    if (next.length > MAX_HINT_LENGTH) {
      break;
    }
    hint = next;
  }
  return hint;
}

/**
 * Turn a recording into text.
 * @param {Record<string, any>} env - Worker env (`AI` binding).
 * @param {object} input - The recording.
 * @param {string} input.audio - Audio file (WebM/Opus or MP4/AAC), base64.
 * @param {string} input.language - Expected language ("en", "ca", "es").
 * @param {string[]} input.vocabulary - Product names for the hint.
 * @returns {Promise<string>} What was said ("" when nothing).
 * @throws {HttpError} 503 without the binding, 502 when Whisper fails.
 */
export async function transcribeWithWhisper(env, { audio, language, vocabulary }) {
  if (!env.AI) {
    throw new HttpError(503, "voice_not_configured", "The Workers AI binding is missing");
  }
  try {
    const result = await env.AI.run(WHISPER_MODEL, {
      audio,
      language,
      initial_prompt: vocabularyHint(vocabulary),
      // Skips silence at the start and end, where Whisper tends to invent
      // words ("Thanks for watching").
      vad_filter: true,
    });
    return typeof result?.text === "string" ? result.text.trim() : "";
  } catch (error) {
    logLine("error", "voice.whisper_error", { message: String(error).slice(0, 200) });
    throw new HttpError(502, "voice_failed", "Speech to text failed");
  }
}
