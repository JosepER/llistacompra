/**
 * Tests of the app side of logging: error reports and the sentences and
 * costs of the admin page's Logs section.
 * @module tests/logs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describeError, shortWhere } from "../js/error-report.js";
import { activitySentence, feedbackText, formatCost, KNOWN_EVENTS } from "../js/render-logs.js";
import { translate } from "../js/i18n.js";
import { FEEDBACK_REASONS } from "../js/voice.js";

// Fixtures -------------------------------------------------------------------

const EN = JSON.parse(readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"));

/**
 * English text lookup.
 * @param {string} key - Message id.
 * @param {Record<string, string | number>} [params] - Values.
 * @returns {string} Text.
 */
const t = (key, params) => translate(EN, key, params);

// Error reports --------------------------------------------------------------

test("an error is described by its message and the file and line it came from", () => {
  const error = new TypeError("x is undefined");
  error.stack = "TypeError: x is undefined\n    at render (https://a.example/llistacompra/js/sync.js:42:7)";
  assert.deepEqual(describeError(error), { message: "TypeError: x is undefined", where: "sync.js:42" });
  assert.deepEqual(describeError("plain text", "main.js:3"), { message: "plain text", where: "main.js:3" });
  assert.equal(describeError("x".repeat(900)).message.length, 500);
  assert.equal(shortWhere("https://a.example/js/main.js?v=2", 10), "main.js:10");
  assert.equal(shortWhere("", 10), "");
});

// Logs section ---------------------------------------------------------------

test("activity entries read as sentences, with names in the interface language", () => {
  const entry = { event: "product.publish", user: "Josep", productId: "oat", productName: { en: "Oat drink", ca: "Beguda de civada" }, via: null };
  assert.equal(activitySentence(entry, "en", t), "Josep published Oat drink");
  assert.equal(activitySentence({ ...entry, via: { agent: "promote" } }, "en", t), "Josep published Oat drink (proposed by Claude)");
  assert.equal(activitySentence({ event: "made.up", user: "Anna" }, "en", t), "Anna: made.up");
  for (const event of KNOWN_EVENTS) {
    assert.ok(EN[`logs.event.${event}`], `missing sentence for ${event}`);
  }
});

test("costs below a cent keep three decimals", () => {
  assert.equal(formatCost(0.006), "$0.006");
  assert.equal(formatCost(1.5), "$1.50");
  assert.equal(formatCost(0), "$0.00");
});

test("a report says why and what was meant, when the person told", () => {
  assert.equal(feedbackText({ reason: "misheard", meant: "2 pears" }, t), "Not what they meant · words misheard · “2 pears”");
  assert.equal(feedbackText({ reason: "", meant: "" }, t), "Not what they meant");
  for (const reason of FEEDBACK_REASONS) {
    assert.ok(EN[`logs.reason.${reason}`] && EN[`voice.feedback.reason.${reason}`], `missing texts for ${reason}`);
  }
});
