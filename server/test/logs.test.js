/**
 * Tests of logging (docs/NEXT_STAGES_PLAN.md, stage 6): request lines,
 * the error, activity and voice logs, the admin's Logs API, and the rule
 * that no secret ever reaches a log.
 * @module server/test/logs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, createPerson, logLines } from "./helpers.js";
import { CLIENT_ERRORS_PER_DAY } from "../src/routes/logs.js";
import { activityKind, recordVoice, redact } from "../src/log.js";

// Helpers --------------------------------------------------------------------

/**
 * Everything the logs hold: Workers Logs lines and the log collections.
 * @param {any} alpha - The alpha.
 * @returns {Promise<string>} One big text to search.
 */
async function allLogs(alpha) {
  const collections = ["errorLog", "auditLog", "voiceLogs", "voiceDaily"];
  const docs = await Promise.all(collections.map((name) => alpha.db.collection(name).find({}).toArray()));
  return logLines.join("\n") + JSON.stringify(docs);
}

/**
 * An alpha with fake voice services; `interpret` fails when asked to.
 * @returns {Promise<any>} The alpha.
 */
async function voiceAlpha() {
  const alpha = /** @type {any} */ (await createAlpha());
  alpha.env = {};
  alpha.failInterpret = false;
  alpha.services = {
    transcribe: async () => "dues llets",
    interpret: async () => {
      if (alpha.failInterpret) throw new Error("Claude exploded");
      return {
        proposal: { actions: [], unclear: [] },
        usage: { model: "claude-opus-5-5", inputTokens: 1000, cachedTokens: 0, outputTokens: 100 },
      };
    },
  };
  return alpha;
}

// Rules ----------------------------------------------------------------------

test("redact hides keys, link codes, cookies and API keys", () => {
  const text = "open https://a.example/#key=abcdefghijklmnopqrstuvwxyz and lc_session=xyz123; sk-ant-api03-secret link=Q1w2";
  const safe = redact(text);
  assert.ok(!safe.includes("abcdefghijklmnopqrstuvwxyz"));
  assert.ok(!safe.includes("xyz123"));
  assert.ok(!safe.includes("api03-secret"));
  assert.ok(!safe.includes("Q1w2"));
  assert.ok(safe.includes("#key=[hidden]"));
  assert.equal(redact("x".repeat(600)).length, 500);
  assert.equal(activityKind("account.create"), "accounts");
  assert.equal(activityKind("product.publish"), "catalogue");
});

test("no log line or log entry contains a personal key, link or session", async () => {
  const alpha = await voiceAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  const annaKey = new URL(anna.link).hash.replace("#key=", "");

  // A failed login with a real-looking key, an app error that quotes the
  // link, a new link made by the admin, and a server error.
  await anna.client.call("POST", "auth/key", { key: `${annaKey.slice(0, -2)}zz` });
  await anna.client.call("POST", "logs/client-error", { message: `Failed to open ${anna.link}`, where: "main.js:10" });
  const renewed = await admin.client.call("POST", `admin/users/${anna.userId}/new-link`);
  alpha.failInterpret = true;
  await admin.client.call("POST", "voice/interpret", { text: "milk" });

  const logs = await allLogs(alpha);
  const newKey = new URL(renewed.body.link).hash.replace("#key=", "");
  const cookie = String(admin.client.cookie).split("=")[1];
  for (const secret of [annaKey, annaKey.slice(0, -2), newKey, cookie]) {
    assert.ok(!logs.includes(secret), "a secret reached the logs");
  }
});

// Requests and errors --------------------------------------------------------

test("each request writes one JSON line with the route pattern, not the path", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  logLines.length = 0;
  await anna.client.call("PUT", "list/items/milk-brick", { quantity: 1, updatedAt: alpha.clock.now.toISOString() });
  const line = JSON.parse(logLines.at(-1) ?? "{}");
  assert.equal(line.event, "request");
  assert.equal(line.route, "list/items/:key");
  assert.equal(line.user, anna.userId.slice(0, 8));
  assert.equal(typeof line.ms, "number");
});

test("a server error is stored, grouped, and shown to the admin only", async () => {
  const alpha = await voiceAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  alpha.failInterpret = true;
  assert.equal((await anna.client.call("POST", "voice/interpret", { text: "milk" })).status, 500);
  await anna.client.call("POST", "voice/interpret", { text: "bread" });

  assert.equal((await anna.client.call("GET", "admin/logs/errors")).status, 403);
  const errors = (await admin.client.call("GET", "admin/logs/errors")).body;
  assert.equal(errors.total, 2);
  assert.equal(errors.groups.length, 1);
  const [group] = errors.groups;
  assert.equal(group.source, "server");
  assert.equal(group.count, 2);
  assert.match(group.message, /Claude exploded/);
  assert.match(group.where, /voice\/interpret/);
  assert.deepEqual(group.users, ["Anna"]);
});

test("the app's error reports are stored, cleaned and limited per day", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  for (let i = 0; i < CLIENT_ERRORS_PER_DAY + 3; i += 1) {
    const response = await anna.client.call(
      "POST",
      "logs/client-error",
      { message: "TypeError: x is undefined", where: "sync.js:42", appVersion: "v2026.12.15" },
      { "user-agent": "Mozilla/5.0 (iPhone) Safari/605" },
    );
    assert.equal(response.status, 202);
    assert.equal(response.body.stored, i < CLIENT_ERRORS_PER_DAY);
  }
  assert.equal((await anna.client.call("POST", "logs/client-error", {})).status, 400);
  const [group] = (await admin.client.call("GET", "admin/logs/errors")).body.groups;
  assert.equal(group.source, "app");
  assert.equal(group.count, CLIENT_ERRORS_PER_DAY);
  assert.equal(group.where, "sync.js:42");
  assert.equal(group.browser, "iPhone, Safari");
  assert.equal(group.appVersion, "v2026.12.15");
});

// Activity -------------------------------------------------------------------

test("the activity log names people and products, and survives a deleted account", async () => {
  const alpha = await createAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const created = await admin.client.call("POST", "admin/users", { displayName: "Marta" });
  const anna = await createPerson(alpha, "Anna");
  alpha.advance(1000);
  const suggested = await anna.client.call("POST", "products", { name: { en: "Oat drink" }, categoryId: "drinks", createdIn: "en" });
  const productId = suggested.body.product.id;
  alpha.advance(1000);
  await admin.client.call("PATCH", `admin/products/${productId}`, {
    status: "public",
    name: { en: "Oat drink", ca: "Beguda de civada", es: "Bebida de avena" },
  });
  alpha.advance(1000);
  await admin.client.call("DELETE", `admin/users/${anna.userId}`);

  const activity = (await admin.client.call("GET", "admin/logs/activity")).body;
  const events = activity.entries.map((/** @type {any} */ entry) => entry.event);
  assert.deepEqual(events, ["account.delete", "product.publish", "product.suggest", "account.create"]);
  const publish = activity.entries[1];
  assert.equal(publish.user, "Josep");
  assert.equal(publish.productName.en, "Oat drink");
  assert.equal(activity.entries[2].user, "deleted account");
  assert.equal(activity.entries[3].target, "Marta");
  assert.equal(activity.next, null);
  assert.ok(!JSON.stringify(activity).includes(created.body.link));

  const accounts = (await admin.client.call("GET", "admin/logs/activity?kind=accounts")).body;
  assert.deepEqual(accounts.entries.map((/** @type {any} */ entry) => entry.event), ["account.delete", "account.create"]);
  assert.equal((await admin.client.call("GET", "admin/logs/activity?before=nonsense")).status, 400);
});

test("Export my data includes the person's own activity", async () => {
  const alpha = await createAlpha();
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("POST", "products", { name: { en: "Oat drink" }, categoryId: "drinks", createdIn: "en" });
  const exported = (await anna.client.call("GET", "me/export")).body;
  assert.equal(exported.activity.length, 1);
  assert.equal(exported.activity[0].event, "product.suggest");
});

// Voice ----------------------------------------------------------------------

test("voice requests are logged with what was said, time and cost", async () => {
  const alpha = await voiceAlpha();
  const admin = await createPerson(alpha, "Josep", { role: "admin" });
  const anna = await createPerson(alpha, "Anna");
  await anna.client.call("POST", "voice/transcribe", { audio: "AAAA", language: "ca" });
  alpha.advance(1000);
  await anna.client.call("POST", "voice/interpret", { text: "dues llets", language: "ca" });
  alpha.advance(1000);
  alpha.failInterpret = true;
  await anna.client.call("POST", "voice/interpret", { text: "pa", language: "ca" });

  const voice = (await admin.client.call("GET", "admin/logs/voice")).body;
  assert.deepEqual(voice.entries.map((/** @type {any} */ entry) => [entry.step, entry.ok]), [
    ["interpret", false],
    ["interpret", true],
    ["transcribe", true],
  ]);
  const interpreted = voice.entries[1];
  assert.equal(interpreted.user, "Anna");
  assert.equal(interpreted.transcript, "dues llets");
  assert.equal(interpreted.lineCount, 0);
  assert.deepEqual(interpreted.lines, []);
  // 1000 input tokens at $4 and 100 output at $20 per million.
  assert.equal(interpreted.costUsd, 0.006);
  assert.equal(voice.today.requests, 3);
  assert.equal(voice.today.failed, 1);
  assert.equal(voice.month.costUsd, 0.006);

  // Workers Logs get counts and timing, never the words.
  const lines = logLines.filter((line) => line.includes('"voice.'));
  assert.ok(lines.length > 0 && lines.every((line) => !line.includes("dues llets")));
});

test("the voice log keeps the suggestions, without secrets", async () => {
  const alpha = await createAlpha();
  const line = { kind: "add", heard: "pa, sk-ant-abc123", productId: "bread", name: { en: "Bread" },
    item: { quantity: 2, variantId: "", comment: "#key=abc123" } };
  await recordVoice(alpha.db, alpha.clock.now, { step: "interpret", user: "u-1", language: "ca", ok: true, ms: 5, transcript: "pa", lineCount: 1, lines: [line] });
  const [entry] = await alpha.db.collection("voiceLogs").find({}).toArray();
  assert.equal(entry.lines[0].productId, "bread");
  assert.equal(entry.lines[0].item.quantity, 2);
  assert.doesNotMatch(JSON.stringify(entry), /abc123/);
  assert.ok(logLines.every((text) => !text.includes("Bread")));
});
