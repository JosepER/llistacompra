/**
 * Tests of speech to text (`POST voice/transcribe`) and suggested actions
 * (`POST voice/interpret`) with fake Whisper and Claude, and of both
 * clients with fake bindings and a fake fetch. No network, no cost.
 * @module server/test/voice
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, createPerson, logLines } from "./helpers.js";
import { INTERPRET_REQUESTS_PER_DAY, VOICE_REQUESTS_PER_DAY } from "../src/routes/voice.js";
import { buildClaudeRequest, interpretWithClaude } from "../src/voice/claude.js";
import { transcribeWithWhisper, vocabularyHint, WHISPER_MODEL } from "../src/voice/whisper.js";

// Fixtures -------------------------------------------------------------------

const PROPOSAL = {
  actions: [
    { op: "add", productId: "milk-brick", newName: "", variantId: "whole", quantity: 2, comment: "", heard: "dues llets senceres" },
    { op: "remove", productId: "bread", newName: "", variantId: "", quantity: 0, comment: "", heard: "treu el pa" },
    { op: "add", productId: "", newName: "Llet de civada", variantId: "", quantity: 0, comment: "", heard: "llet de civada" },
  ],
  unclear: [{ heard: "kale chips", reason: "No sé què és" }],
};

// Helpers --------------------------------------------------------------------

/**
 * An alpha whose speech to text is a fake that records its input.
 * @param {string} [text] - What the fake "hears".
 * @returns {Promise<any>} The alpha, with `calls` of the fake.
 */
async function voiceAlpha(text = "dues llets i pa", proposal = PROPOSAL) {
  const alpha = /** @type {any} */ (await createAlpha());
  alpha.calls = [];
  alpha.interpretCalls = [];
  alpha.env = {};
  alpha.services = {
    transcribe: async (/** @type {any} */ env, /** @type {any} */ input) => {
      alpha.calls.push(input);
      return text;
    },
    interpret: async (/** @type {any} */ env, /** @type {any} */ input) => {
      alpha.interpretCalls.push(input);
      return { proposal, usage: { model: "fake", inputTokens: 1, cachedTokens: 0, outputTokens: 1 } };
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
  assert.equal(response.body.text, "dues llets i pa");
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

// Suggested actions ----------------------------------------------------------

test("text comes back as checked suggestions, and nothing changes", async () => {
  const alpha = await voiceAlpha();
  const anna = await createPerson(alpha, "Anna");
  const now = alpha.clock.now.toISOString();
  await anna.client.call("PUT", "list/items/bread", { quantity: 1, variantId: "", comment: "", updatedAt: now });
  const before = (await anna.client.call("GET", "list")).body;

  const response = await anna.client.call("POST", "voice/interpret", { text: "dues llets senceres i treu el pa", language: "ca" });
  assert.equal(response.status, 200);
  assert.deepEqual(
    response.body.lines.map((/** @type {any} */ line) => line.kind),
    ["add", "remove", "new", "unclear"],
  );
  assert.deepEqual(response.body.lines[0].item, { quantity: 2, variantId: "whole", comment: "" });
  assert.equal(response.body.lines[0].variantName.ca, "sencera");

  const [input] = alpha.interpretCalls;
  assert.equal(input.transcript, "dues llets senceres i treu el pa");
  assert.equal(input.language, "ca");
  assert.ok(input.checklistIds.has("milk-brick"));
  assert.deepEqual(Object.keys(input.items), ["bread"]);
  assert.ok(input.categories.some((/** @type {any} */ category) => category.id === "other"));
  // Claude's new product named no category: it goes in "other".
  assert.equal(response.body.lines[2].categoryId, "other");

  assert.deepEqual((await anna.client.call("GET", "list")).body, before);
  assert.equal(await alpha.db.collection("products").countDocuments({ status: "suggested" }), 0);
});

test("products outside the checklist are found in the central catalogue", async () => {
  const alpha = await voiceAlpha("tofu fumat", {
    actions: [{ op: "add", productId: "tofu", newName: "", variantId: "smoked", quantity: 0, comment: "", heard: "tofu fumat" }],
    unclear: [],
  });
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("DELETE", "checklist/tofu");
  const [line] = (await anna.client.call("POST", "voice/interpret", { text: "tofu fumat" })).body.lines;
  assert.equal(line.kind, "add");
  assert.equal(line.fromCatalogue, true);
  assert.deepEqual(line.item, { quantity: 1, variantId: "smoked", comment: "" });
});

test("suggestions need text, short text, and stay within the daily allowance", async () => {
  const alpha = await voiceAlpha();
  const anna = await createPerson(alpha, "Anna");
  assert.equal((await anna.client.call("POST", "voice/interpret", {})).status, 400);
  assert.equal((await anna.client.call("POST", "voice/interpret", { text: "x".repeat(501) })).status, 413);
  for (let index = 0; index < INTERPRET_REQUESTS_PER_DAY; index += 1) {
    assert.equal((await anna.client.call("POST", "voice/interpret", { text: "pa" })).status, 200);
  }
  assert.equal((await anna.client.call("POST", "voice/interpret", { text: "pa" })).status, 429);
  // Recording has its own allowance.
  assert.equal((await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" })).status, 200);
});

// Claude client --------------------------------------------------------------

test("the Claude request caches the shared catalogue and asks for JSON", () => {
  const products = [
    { id: "own", categoryId: "pantry", name: { en: "Oat milk", ca: "Llet de civada", es: "Leche de avena" }, status: "suggested" },
    { id: "milk-brick", categoryId: "dairy-eggs", name: { en: "Milk", ca: "Llet", es: "Leche" }, status: "public",
      variants: [{ id: "whole", name: { en: "whole", ca: "sencera", es: "entera" } }] },
  ];
  const body = /** @type {any} */ (buildClaudeRequest(
    { transcript: "dues llets", language: "ca", products, checklistIds: new Set(["milk-brick"]), items: {},
      categories: [{ id: "dairy-eggs", name: { en: "Dairy and eggs" } }] },
    "claude-opus-5-5",
  ));
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.output_config.effort, "low");
  assert.equal(body.fallbacks, "default");
  const catalogue = body.system[1];
  assert.deepEqual(catalogue.cache_control, { type: "ephemeral" });
  assert.match(catalogue.text, /<categories>\ndairy-eggs \| Dairy and eggs\n<\/categories>/);
  assert.match(catalogue.text, /milk-brick \| Milk \| Llet \| Leche \| variants: whole = whole \/ sencera \/ entera/);
  // The household's own product and the text come after the cached part.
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
  await assert.rejects(interpretWithClaude({}, input), { code: "claude_not_configured" });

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

// Feedback -------------------------------------------------------------------

test("a person can say a request was misunderstood, and the admin sees it", async () => {
  const alpha = await voiceAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const heard = (await anna.client.call("POST", "voice/transcribe", { audio: "AAAA" })).body;
  assert.ok(heard.requestId);
  alpha.advance(1000);
  const { requestId } = (await anna.client.call("POST", "voice/interpret", { text: heard.text })).body;
  alpha.advance(1000);
  const sent = await anna.client.call("POST", "voice/feedback", {
    requestId, reason: "wrongChanges", meant: `  two pears #key=abc123 ${"x".repeat(400)}`,
  });
  assert.equal(sent.status, 200);

  const all = (await admin.client.call("GET", "admin/logs/voice")).body;
  assert.equal(all.entries.length, 2);
  assert.equal(all.reported, 1);
  const { entries } = (await admin.client.call("GET", "admin/logs/voice?reported=1")).body;
  assert.deepEqual(entries.map((/** @type {any} */ entry) => entry.id), [requestId]);
  assert.equal(entries[0].feedback.reason, "wrongChanges");
  assert.match(entries[0].feedback.meant, /^two pears #key=\[hidden\]/);
  assert.ok(entries[0].feedback.meant.length <= 310);
  // What the person wrote stays out of Workers Logs.
  assert.ok(logLines.every((line) => !line.includes("two pears")));
});

test("feedback needs a request of one's own; the reason and words are optional", async () => {
  const alpha = await voiceAlpha();
  const anna = await createPerson(alpha, "Anna");
  const bob = await createPerson(alpha, "Bob");
  const { requestId } = (await anna.client.call("POST", "voice/interpret", { text: "pa" })).body;
  assert.equal((await bob.client.call("POST", "voice/feedback", { requestId })).status, 404);
  assert.equal((await anna.client.call("POST", "voice/feedback", {})).status, 400);
  assert.equal((await anna.client.call("POST", "voice/feedback", { requestId: { $ne: "" } })).status, 400);
  assert.equal((await anna.client.call("POST", "voice/feedback", { requestId, reason: "made up" })).status, 200);
  const entry = await alpha.db.collection("voiceLogs").findOne({ _id: requestId });
  assert.deepEqual([entry.feedback.reason, entry.feedback.meant], ["", ""]);
});
