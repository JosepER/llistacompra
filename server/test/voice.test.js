/**
 * Tests of voice requests up to the confirmation sheet
 * (docs/NEXT_STAGES_PLAN.md, section 3): who may use it, the daily limit,
 * typed and spoken requests with fake Whisper and Claude, the request sent
 * to Claude, and that nothing on the list changes. No network, no cost.
 * @module server/test/voice
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, createPerson } from "./helpers.js";
import { VOICE_REQUESTS_PER_DAY } from "../src/routes/voice.js";
import { buildClaudeRequest, interpretWithClaude } from "../src/voice/claude.js";
import { transcribeWithWhisper, vocabularyHint, WHISPER_MODEL } from "../src/voice/whisper.js";

// Helpers --------------------------------------------------------------------

/**
 * An alpha with fake voice services that record what they were given.
 * @param {unknown} proposal - What the fake Claude answers.
 * @returns {Promise<any>} The alpha, with `calls` of the fakes.
 */
async function voiceAlpha(proposal) {
  const alpha = /** @type {any} */ (await createAlpha());
  alpha.calls = { transcribe: [], interpret: [] };
  alpha.env = {};
  alpha.services = {
    transcribe: async (/** @type {any} */ env, /** @type {any} */ input) => {
      alpha.calls.transcribe.push(input);
      return "dues llets senceres i treu el pa";
    },
    interpret: async (/** @type {any} */ env, /** @type {any} */ input) => {
      alpha.calls.interpret.push(input);
      return { proposal, usage: { model: "fake", inputTokens: 1, cachedTokens: 0, outputTokens: 1 } };
    },
  };
  return alpha;
}

const PROPOSAL = {
  actions: [
    { op: "add", productId: "milk-brick", newName: "", variantId: "whole", quantity: 2, comment: "", heard: "dues llets senceres" },
    { op: "remove", productId: "bread", newName: "", variantId: "", quantity: 0, comment: "", heard: "treu el pa" },
    { op: "add", productId: "", newName: "Llet de civada", variantId: "", quantity: 0, comment: "", heard: "llet de civada" },
  ],
  unclear: [{ heard: "kale chips", reason: "No sé què és" }],
};

// Access ---------------------------------------------------------------------

test("voice is on for the admin, off for others until the admin switches it on", async () => {
  const alpha = await voiceAlpha(PROPOSAL);
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");

  assert.equal((await admin.client.call("GET", "me")).body.features.voice, true);
  assert.equal((await anna.client.call("GET", "me")).body.features.voice, false);
  const refused = await anna.client.call("POST", "voice/interpret", { text: "pa" });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, "voice_not_allowed");

  const users = (await admin.client.call("GET", "admin/users")).body.users;
  assert.equal(users.find((/** @type {any} */ user) => user.id === anna.userId).voice, false);
  const switched = await admin.client.call("PATCH", `admin/users/${anna.userId}/features`, { voice: true });
  assert.equal(switched.status, 200);
  assert.equal((await anna.client.call("GET", "me")).body.features.voice, true);
  assert.equal((await anna.client.call("POST", "voice/interpret", { text: "pa" })).status, 200);

  // Members cannot switch it on for themselves.
  assert.equal((await anna.client.call("PATCH", `admin/users/${anna.userId}/features`, { voice: true })).status, 403);
});

test("VOICE_ENABLED=false switches voice off for everyone", async () => {
  const alpha = await voiceAlpha(PROPOSAL);
  alpha.env = { VOICE_ENABLED: "false" };
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  assert.equal((await admin.client.call("GET", "me")).body.features.voice, false);
  assert.equal((await admin.client.call("POST", "voice/interpret", { text: "pa" })).status, 403);
});

test("each person has a daily allowance of voice requests", async () => {
  const alpha = await voiceAlpha(PROPOSAL);
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  for (let index = 0; index < VOICE_REQUESTS_PER_DAY; index += 1) {
    assert.equal((await admin.client.call("POST", "voice/interpret", { text: "pa" })).status, 200);
  }
  const over = await admin.client.call("POST", "voice/interpret", { text: "pa" });
  assert.equal(over.status, 429);
  assert.equal(over.body.error, "voice_limit");
  alpha.advance(24 * 60 * 60 * 1000);
  assert.equal((await admin.client.call("POST", "voice/interpret", { text: "pa" })).status, 200);
});

// Requests -------------------------------------------------------------------

test("a typed request comes back as checked lines and changes nothing", async () => {
  const alpha = await voiceAlpha(PROPOSAL);
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const now = alpha.clock.now.toISOString();
  await admin.client.call("PUT", "list/items/bread", { quantity: 1, variantId: "", comment: "", updatedAt: now });
  const before = (await admin.client.call("GET", "list")).body;

  const response = await admin.client.call("POST", "voice/interpret", { text: "dues llets senceres i treu el pa", language: "ca" });
  assert.equal(response.status, 200);
  assert.equal(response.body.transcript, "dues llets senceres i treu el pa");
  assert.deepEqual(
    response.body.lines.map((/** @type {any} */ line) => line.kind),
    ["add", "remove", "new", "unclear"],
  );
  assert.deepEqual(response.body.lines[0].item, { quantity: 2, variantId: "whole", comment: "" });
  assert.equal(response.body.lines[0].variantName.ca, "sencera");

  // Typed text skips speech to text; Claude gets the language and list.
  assert.equal(alpha.calls.transcribe.length, 0);
  const input = alpha.calls.interpret[0];
  assert.equal(input.language, "ca");
  assert.ok(input.checklistIds.has("milk-brick"));
  assert.deepEqual(Object.keys(input.items), ["bread"]);

  assert.deepEqual((await admin.client.call("GET", "list")).body, before);
  const suggested = await alpha.db.collection("products").countDocuments({ status: "suggested" });
  assert.equal(suggested, 0);
});

test("a recording is transcribed with the checklist's names as a hint", async () => {
  const alpha = await voiceAlpha(PROPOSAL);
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const response = await admin.client.call("POST", "voice/interpret", { audio: "AAAA", language: "es" });
  assert.equal(response.status, 200);
  assert.equal(response.body.transcript, "dues llets senceres i treu el pa");
  const call = alpha.calls.transcribe[0];
  assert.equal(call.audio, "AAAA");
  assert.equal(call.language, "es");
  assert.ok(call.vocabulary.includes("Leche (brick)"));
});

test("empty, oversized and silent requests are refused", async () => {
  const alpha = await voiceAlpha(PROPOSAL);
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  assert.equal((await admin.client.call("POST", "voice/interpret", {})).status, 400);
  assert.equal((await admin.client.call("POST", "voice/interpret", { text: "x".repeat(501) })).status, 413);
  alpha.services.transcribe = async () => "";
  const silent = await admin.client.call("POST", "voice/interpret", { audio: "AAAA" });
  assert.equal(silent.status, 422);
  assert.equal(silent.body.error, "voice_nothing_heard");
});

test("products outside the checklist are found in the central catalogue", async () => {
  const alpha = await voiceAlpha({
    actions: [{ op: "add", productId: "tofu", newName: "", variantId: "smoked", quantity: 0, comment: "", heard: "tofu fumat" }],
    unclear: [],
  });
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  await admin.client.call("DELETE", "checklist/tofu");
  const response = await admin.client.call("POST", "voice/interpret", { text: "tofu fumat" });
  const [line] = response.body.lines;
  assert.equal(line.kind, "add");
  assert.equal(line.fromCatalogue, true);
  assert.deepEqual(line.item, { quantity: 1, variantId: "smoked", comment: "" });
});

// Claude and Whisper clients -------------------------------------------------

test("the Claude request caches the shared catalogue and asks for JSON", () => {
  const products = [
    { id: "own", categoryId: "pantry", name: { en: "Oat milk", ca: "Llet de civada", es: "Leche de avena" }, status: "suggested" },
    { id: "milk-brick", categoryId: "dairy-eggs", name: { en: "Milk", ca: "Llet", es: "Leche" }, status: "public",
      variants: [{ id: "whole", name: { en: "whole", ca: "sencera", es: "entera" } }] },
  ];
  const body = /** @type {any} */ (buildClaudeRequest(
    { transcript: "dues llets", language: "ca", products, checklistIds: new Set(["milk-brick"]), items: {} },
    "claude-opus-5-5",
  ));
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.output_config.effort, "low");
  assert.equal(body.fallbacks, "default");
  const catalogue = body.system[1];
  assert.deepEqual(catalogue.cache_control, { type: "ephemeral" });
  assert.match(catalogue.text, /milk-brick \| Milk \| Llet \| Leche \| variants: whole = whole \/ sencera \/ entera/);
  // The household's own product and the transcript come after the cache.
  assert.doesNotMatch(catalogue.text, /Oat milk/);
  assert.match(body.messages[0].content, /own \| Oat milk/);
  assert.match(body.messages[0].content, /<request>\ndues llets\n<\/request>/);
});

test("interpretWithClaude sends the key in a header and reads the JSON answer", async () => {
  /** @type {any[]} */
  const sent = [];
  const fakeFetch = /** @type {typeof fetch} */ (async (url, init) => {
    sent.push({ url, init });
    return new Response(JSON.stringify({
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(PROPOSAL) }],
      usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 },
    }), { status: 200 });
  });
  const input = { transcript: "pa", language: /** @type {const} */ ("en"), products: [], checklistIds: new Set(), items: {} };
  const result = await interpretWithClaude({ ANTHROPIC_API_KEY: "sk-test" }, input, fakeFetch);
  assert.deepEqual(result.proposal, PROPOSAL);
  assert.deepEqual(result.usage, { model: "claude-opus-5-5", inputTokens: 100, cachedTokens: 900, outputTokens: 50 });
  assert.equal(sent[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(sent[0].init.headers["x-api-key"], "sk-test");
  assert.equal(sent[0].init.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
});

test("interpretWithClaude fails cleanly without a key, on refusals and on errors", async () => {
  const input = { transcript: "pa", language: /** @type {const} */ ("en"), products: [], checklistIds: new Set(), items: {} };
  await assert.rejects(interpretWithClaude({}, input), { code: "voice_not_configured" });

  const refusal = /** @type {typeof fetch} */ (async () =>
    new Response(JSON.stringify({ stop_reason: "refusal", content: [], usage: {} }), { status: 200 }));
  await assert.rejects(interpretWithClaude({ ANTHROPIC_API_KEY: "k" }, input, refusal), { code: "voice_failed" });

  let attempts = 0;
  const busy = /** @type {typeof fetch} */ (async () => {
    attempts += 1;
    return new Response(JSON.stringify({ error: { type: "overloaded_error" } }), { status: 529 });
  });
  await assert.rejects(interpretWithClaude({ ANTHROPIC_API_KEY: "k" }, input, busy), { code: "voice_failed" });
  assert.equal(attempts, 2);
});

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
  await assert.rejects(transcribeWithWhisper({}, { audio: "A", language: "en", vocabulary: [] }), { code: "voice_not_configured" });
  assert.ok(vocabularyHint(Array(200).fill("Courgettes")).length <= 600);
});
