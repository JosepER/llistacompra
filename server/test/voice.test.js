/**
 * Tests of speech to text (`POST voice/transcribe`) with a fake Whisper,
 * and of the Whisper client with a fake Workers AI binding. No network.
 * @module server/test/voice
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, createPerson } from "./helpers.js";
import { VOICE_REQUESTS_PER_DAY } from "../src/routes/voice.js";
import { transcribeWithWhisper, vocabularyHint, WHISPER_MODEL } from "../src/voice/whisper.js";

// Helpers --------------------------------------------------------------------

/**
 * An alpha whose speech to text is a fake that records its input.
 * @param {string} [text] - What the fake "hears".
 * @returns {Promise<any>} The alpha, with `calls` of the fake.
 */
async function voiceAlpha(text = "dues llets i pa") {
  const alpha = /** @type {any} */ (await createAlpha());
  alpha.calls = [];
  alpha.env = {};
  alpha.services = {
    transcribe: async (/** @type {any} */ env, /** @type {any} */ input) => {
      alpha.calls.push(input);
      return text;
    },
  };
  return alpha;
}

// Route ----------------------------------------------------------------------

test("a recording comes back as text, with the checklist's names as a hint", async () => {
  const alpha = await voiceAlpha();
  const anna = await createPerson(alpha, "Anna");
  const before = (await anna.client.call("GET", "list")).body;

  const response = await anna.client.call("POST", "voice/transcribe", { audio: "AAAA", language: "es" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { text: "dues llets i pa" });
  const [call] = alpha.calls;
  assert.equal(call.audio, "AAAA");
  assert.equal(call.language, "es");
  assert.ok(call.vocabulary.includes("Leche (brick)"));

  // Only the text: the list is not touched.
  assert.deepEqual((await anna.client.call("GET", "list")).body, before);
});

test("speech to text needs a login, audio, and a short recording", async () => {
  const alpha = await voiceAlpha();
  const anna = await createPerson(alpha, "Anna");
  anna.client.cookie = null;
  assert.equal((await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" })).status, 401);
  const bob = await createPerson(alpha, "Bob");
  assert.equal((await bob.client.call("POST", "voice/transcribe", {})).status, 400);
  assert.equal((await bob.client.call("POST", "voice/transcribe", { audio: "A".repeat(950_000) })).status, 413);
});

test("silence answers 'nothing heard'", async () => {
  const alpha = await voiceAlpha("");
  const anna = await createPerson(alpha, "Anna");
  const response = await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" });
  assert.equal(response.status, 422);
  assert.equal(response.body.error, "voice_nothing_heard");
});

test("each person has a daily allowance, and VOICE_ENABLED=false switches it off", async () => {
  const alpha = await voiceAlpha();
  const anna = await createPerson(alpha, "Anna");
  for (let index = 0; index < VOICE_REQUESTS_PER_DAY; index += 1) {
    assert.equal((await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" })).status, 200);
  }
  const over = await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" });
  assert.equal(over.status, 429);
  assert.equal(over.body.error, "voice_limit");
  alpha.advance(24 * 60 * 60 * 1000);
  assert.equal((await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" })).status, 200);

  alpha.env = { VOICE_ENABLED: "false" };
  assert.equal((await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" })).status, 503);
});

// Whisper client -------------------------------------------------------------

test("Whisper gets the audio, the language and a short vocabulary hint", async () => {
  /** @type {any[]} */
  const runs = [];
  const env = { AI: { run: async (/** @type {string} */ model, /** @type {any} */ input) => {
    runs.push({ model, input });
    return { text: " two milks " };
  } } };
  const text = await transcribeWithWhisper(env, { audio: "AAAA", language: "en", vocabulary: ["Milk", "Bread"] });
  assert.equal(text, "two milks");
  assert.equal(runs[0].model, WHISPER_MODEL);
  assert.deepEqual(runs[0].input, { audio: "AAAA", language: "en", initial_prompt: "Milk, Bread", vad_filter: true });
  assert.ok(vocabularyHint(Array(200).fill("Courgettes")).length <= 600);
});

test("Whisper fails cleanly without the binding or when Workers AI errors", async () => {
  await assert.rejects(
    transcribeWithWhisper({}, { audio: "A", language: "en", vocabulary: [] }),
    { code: "voice_not_configured" },
  );
  const broken = { AI: { run: async () => { throw new Error("boom"); } } };
  await assert.rejects(
    transcribeWithWhisper(broken, { audio: "A", language: "en", vocabulary: [] }),
    { code: "voice_failed" },
  );
});
