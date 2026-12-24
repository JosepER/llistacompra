/**
 * Unit tests of the pure voice functions (js/voice.js): checking Claude's
 * proposal against the products and the list, and the words of each
 * confirmation-sheet line.
 * @module tests/voice
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyLines, checkProposal, describeVoiceLine, describeBrowser, isActionLine, microphoneErrorKey } from "../js/voice.js";
import { translate } from "../js/i18n.js";

// Fixtures -------------------------------------------------------------------

const PRODUCTS = [
  { id: "milk", categoryId: "dairy", name: { en: "Milk", ca: "Llet", es: "Leche" },
    variants: [
      { id: "whole", name: { en: "whole", ca: "sencera", es: "entera" } },
      { id: "skimmed", name: { en: "skimmed", ca: "desnatada", es: "desnatada" } },
    ] },
  { id: "bread", categoryId: "bakery", name: { en: "Bread", ca: "Pa", es: "Pan" } },
  { id: "tofu", categoryId: "protein", name: { en: "Tofu", ca: "Tofu", es: "Tofu" } },
];
const CHECKLIST = ["milk", "bread"];

/**
 * A proposed action with empty defaults.
 * @param {Record<string, unknown>} fields - Fields to set.
 * @returns {object} Action.
 */
function action(fields) {
  return { op: "add", productId: "", newName: "", categoryId: "", variantId: "", line: 0, quantity: 0, comment: "", heard: "", ...fields };
}

/**
 * Check a list of actions against an empty or given list.
 * @param {object[]} actions - Actions.
 * @param {Record<string, any>} [items] - Current list.
 * @returns {any[]} Lines.
 */
function check(actions, items = {}) {
  return checkProposal({ proposal: { actions, unclear: [] }, products: PRODUCTS, checklistIds: CHECKLIST, items });
}

const en = JSON.parse(readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"));
const t = (/** @type {string} */ key, /** @type {any} */ params) => translate(en, key, params);

// Checking -------------------------------------------------------------------

test("adds a known product with its kind and clamps the quantity", () => {
  const [line] = check([action({ productId: "milk", variantId: "whole", quantity: 250, heard: "llet" })]);
  assert.equal(line.kind, "add");
  assert.equal(line.fromCatalogue, false);
  assert.deepEqual(line.item, { quantity: 99, variantId: "whole", comment: "" });
  assert.deepEqual(line.variantName, { en: "whole", ca: "sencera", es: "entera" });
});

test("drops a kind the product does not have and defaults the quantity to 1", () => {
  const [line] = check([action({ productId: "bread", variantId: "rye" })]);
  assert.deepEqual(line.item, { quantity: 1, variantId: "", comment: "" });
});

test("marks products found outside the checklist", () => {
  const [line] = check([action({ productId: "tofu" })]);
  assert.equal(line.fromCatalogue, true);
});

test("a product already on the list becomes a change, or 'already' when nothing changes", () => {
  const items = { milk: { quantity: 2, variantId: "", comment: "", updatedAt: "x" } };
  const [change] = check([action({ op: "set", productId: "milk", quantity: 3 })], items);
  assert.equal(change.kind, "change");
  assert.deepEqual(change.previous, { quantity: 2, variantId: "", comment: "" });
  assert.deepEqual(change.item, { quantity: 3, variantId: "", comment: "" });

  const [same] = check([action({ productId: "milk" })], items);
  assert.equal(same.kind, "already");
  assert.equal(isActionLine(same), false);
});

test("removing needs the product on the list", () => {
  const items = { bread: { quantity: 1, variantId: "", comment: "" } };
  assert.equal(check([action({ op: "remove", productId: "bread" })], items)[0].kind, "remove");
  const [missing] = check([action({ op: "remove", productId: "milk" })], items);
  assert.equal(missing.kind, "unclear");
  assert.equal(missing.reason, "notOnList");
});

test("unknown ids become 'new' with a name, 'unclear' without one", () => {
  const [created, unknown] = check([
    action({ productId: "", newName: "Oat milk", quantity: 2 }),
    action({ productId: "made-up", heard: "frobs" }),
  ]);
  assert.equal(created.kind, "new");
  assert.equal(created.newName, "Oat milk");
  assert.equal(created.item.quantity, 2);
  assert.equal(unknown.kind, "unclear");
  assert.equal(unknown.reason, "unknownProduct");
});

test("a new product keeps a known category, or goes in 'other'", () => {
  const actions = [
    action({ newName: "Oat milk", categoryId: "dairy" }),
    action({ newName: "Kale chips", categoryId: "snacks" }),
  ];
  const [known, unknown] = checkProposal({
    proposal: { actions, unclear: [] }, products: PRODUCTS, checklistIds: CHECKLIST, items: {}, categoryIds: ["dairy", "other"],
  });
  assert.equal(known.categoryId, "dairy");
  assert.equal(unknown.categoryId, "other");
});

test("the later action on a product wins, in the place of the first", () => {
  const lines = check([
    action({ productId: "milk", quantity: 1 }),
    action({ productId: "bread" }),
    action({ productId: "milk", quantity: 4 }),
  ]);
  assert.deepEqual(lines.map((line) => line.productId), ["milk", "bread"]);
  assert.equal(lines[0].item.quantity, 4);
});

test("garbage from the model is ignored", () => {
  assert.deepEqual(checkProposal({ proposal: null, products: PRODUCTS, checklistIds: CHECKLIST, items: {} }), []);
  const lines = checkProposal({
    proposal: { actions: [{ op: "delete-everything", productId: "milk" }, null], unclear: [{ heard: "" }, { heard: "hmm", reason: 5 }] },
    products: PRODUCTS,
    checklistIds: CHECKLIST,
    items: {},
  });
  assert.deepEqual(lines, [{ kind: "unclear", heard: "hmm", reason: "" }]);
});

// Several kinds of one product -----------------------------------------------

/** Whole milk on the list. */
const WHOLE = { "milk~whole": { quantity: 2, variantId: "whole", comment: "" } };
/** Whole and skimmed milk on the list. */
const BOTH = { ...WHOLE, "milk~skimmed": { quantity: 1, variantId: "skimmed", comment: "" } };

/**
 * The parts of a line these tests look at.
 * @param {any} line - Line.
 * @returns {unknown[]} Kind of line, kind of product and quantity.
 */
const brief = (line) => [line.kind, line.item?.variantId, line.item?.quantity];

test("two kinds in one request are two lines", () => {
  const said = [action({ productId: "milk", variantId: "whole" }), action({ productId: "milk", variantId: "skimmed", quantity: 2 })];
  assert.deepEqual(check(said).map(brief), [["add", "whole", 1], ["add", "skimmed", 2]]);
  // "Milk" on the list stays: adding never changes what is there.
  const any = { milk: { quantity: 1, variantId: "", comment: "" } };
  assert.deepEqual(check(said, any).map(brief), [["add", "whole", 1], ["add", "skimmed", 2]]);
});

test("adding another kind keeps the one on the list", () => {
  assert.deepEqual(check([action({ productId: "milk", variantId: "skimmed" })], WHOLE).map(brief), [["add", "skimmed", 1]]);
});

test("changing a kind moves its line, and joins one already there", () => {
  const swap = action({ op: "set", productId: "milk", variantId: "skimmed", line: 1 });
  const [moved] = check([swap], WHOLE);
  assert.deepEqual(brief(moved), ["change", "skimmed", 2]);
  assert.equal(moved.previous.variantId, "whole");
  // Lines are numbered by key: skimmed is 1, whole is 2.
  assert.deepEqual(check([{ ...swap, line: 2 }], BOTH).map(brief), [["change", "skimmed", 3]]);
  // "Change the milk to skimmed": the only milk there is.
  assert.deepEqual(check([{ ...swap, line: 0 }], WHOLE).map(brief), [["change", "skimmed", 2]]);
});

test("removing takes off the kind said, or every kind", () => {
  assert.deepEqual(check([action({ op: "remove", productId: "milk", variantId: "whole" })], BOTH).map(brief), [["remove", "whole", 2]]);
  const all = check([action({ op: "remove", productId: "milk" })], BOTH);
  assert.deepEqual(all.map(brief), [["remove", "whole", 2], ["remove", "skimmed", 1]]);
  assert.equal(describeVoiceLine(all[1], "en", t).text, "Remove Milk, skimmed");
  const [missing] = check([action({ op: "remove", productId: "milk", variantId: "skimmed" })], WHOLE);
  assert.equal(describeVoiceLine(missing, "en", t).note, "Milk, skimmed is not on the list.");
});

test("with several kinds on the list, a change must say which", () => {
  const [line] = check([action({ op: "set", productId: "milk", quantity: 4 })], BOTH);
  assert.equal(line.kind, "unclear");
  assert.equal(line.reason, "whichKind");
  assert.deepEqual(check([action({ productId: "milk" })], BOTH).map((entry) => entry.kind), ["already", "already"]);
  assert.deepEqual(check([action({ op: "set", productId: "milk", quantity: 4 })], WHOLE).map(brief), [["change", "whole", 4]]);
});

// The same product with different comments -----------------------------------

/** Bread with a comment on the list. */
const SLICED = { bread: { quantity: 2, variantId: "", comment: "sliced" } };

/**
 * What the list says after the suggestions are applied.
 * @param {object[]} actions - Proposed actions.
 * @param {Record<string, any>} items - Current list.
 * @returns {string[]} "quantity product kind comment" of each line, sorted.
 */
function listAfter(actions, items) {
  return Object.entries(applyLines(items, check(actions, items)))
    .map(([key, item]) => [item.quantity, key.split("~")[0], item.variantId, item.comment].filter(Boolean).join(" ")).sort();
}

test("two comments of one product are two lines", () => {
  const said = [action({ productId: "bread", comment: "normal" }), action({ productId: "bread", comment: "compost", quantity: 2 })];
  assert.deepEqual(listAfter(said, {}), ["1 bread normal", "2 bread compost"]);
});

test("adding with another comment never replaces what is on the list", () => {
  const normal = action({ productId: "bread", comment: "normal" });
  assert.deepEqual(check([normal], SLICED).map((line) => line.kind), ["add"]);
  assert.deepEqual(listAfter([normal], SLICED), ["1 bread normal", "2 bread sliced"]);
  // Said with other capitals it is the same line; without a comment, the
  // only one there is.
  assert.equal(check([action({ productId: "bread", comment: "Sliced" })], SLICED)[0].kind, "already");
  assert.equal(check([action({ productId: "bread" })], SLICED)[0].kind, "already");
  // The plain line stays next to the one with a comment.
  const plain = { bread: { quantity: 1, variantId: "", comment: "" } };
  assert.deepEqual(listAfter([normal], plain), ["1 bread", "1 bread normal"]);
});

test("a change and a removal go to the line with the number given", () => {
  const items = { ...SLICED, "bread~~x": { quantity: 1, variantId: "", comment: "rye" } };
  assert.deepEqual(listAfter([action({ op: "set", productId: "bread", line: 2, quantity: 5 })], items), ["2 bread sliced", "5 bread rye"]);
  assert.deepEqual(listAfter([action({ op: "remove", productId: "bread", line: 1 })], items), ["1 bread rye"]);
  assert.deepEqual(listAfter([action({ op: "remove", productId: "bread", comment: "rye" })], items), ["2 bread sliced"]);
  assert.deepEqual(listAfter([action({ op: "remove", productId: "bread" })], items), []);
  // A number of another product, or of no line, is not trusted.
  assert.equal(check([action({ op: "set", productId: "bread", line: 9, quantity: 5 })], items)[0].reason, "whichKind");
  assert.equal(check([action({ op: "set", productId: "milk", line: 1, quantity: 5 })], items)[0].kind, "add");
  assert.equal(check([action({ op: "remove", productId: "bread", comment: "white" })], items)[0].reason, "whichKind");
});

test("changing a comment into one already there joins the lines", () => {
  const items = { ...SLICED, "bread~~x": { quantity: 1, variantId: "", comment: "rye" } };
  assert.deepEqual(listAfter([action({ op: "set", productId: "bread", line: 2, comment: "sliced" })], items), ["3 bread sliced"]);
});

test("one request can move a line and add another in its place", () => {
  const said = [
    action({ op: "set", productId: "milk", line: 1, variantId: "skimmed" }),
    action({ productId: "milk", variantId: "whole" }),
  ];
  assert.deepEqual(listAfter(said, WHOLE), ["1 milk whole", "2 milk skimmed"]);
  // Two things about one line are one suggestion.
  const twice = [action({ op: "set", productId: "milk", line: 1, quantity: 4 }), action({ op: "set", productId: "milk", line: 1, comment: "big" })];
  assert.equal(check(twice, WHOLE).length, 1);
  assert.deepEqual(listAfter(twice, WHOLE), ["4 milk whole big"]);
});

test("adding and then removing in one request leaves nothing", () => {
  assert.deepEqual(check([action({ productId: "bread" }), action({ op: "remove", productId: "bread" })]), []);
});

test("applying works when a suggestion was left out or the list changed", () => {
  const lines = check([
    action({ op: "set", productId: "milk", line: 1, variantId: "skimmed" }),
    action({ productId: "milk", variantId: "whole", quantity: 3 }),
  ], WHOLE);
  // Without the change, the whole milk is still there: one line, not two.
  assert.deepEqual(applyLines(WHOLE, lines.slice(1)), { "milk~whole": { quantity: 3, variantId: "whole", comment: "" } });
  // The line to change was unticked by someone else meanwhile.
  assert.deepEqual(applyLines({}, lines.slice(0, 1)), { "milk~skimmed": { quantity: 2, variantId: "skimmed", comment: "" } });
});

// Display --------------------------------------------------------------------

test("lines read like the shopping list", () => {
  const items = { milk: { quantity: 2, variantId: "", comment: "" } };
  const [add] = check([action({ productId: "bread", quantity: 2, comment: "sliced" })]);
  assert.equal(describeVoiceLine(add, "en", t).text, "Add 2 × Bread (sliced)");

  const [change] = check([action({ op: "set", productId: "milk", variantId: "whole", quantity: 3 })], items);
  assert.equal(describeVoiceLine(change, "ca", t).text, "Change 2 × Llet to 3 × Llet, sencera");

  const [missing] = check([action({ op: "remove", productId: "bread" })]);
  assert.equal(describeVoiceLine(missing, "en", t).note, "Bread is not on the list.");

  const [created] = check([action({ newName: "Oat milk" })]);
  const described = describeVoiceLine(created, "en", t);
  assert.equal(described.icon, "✨");
  assert.equal(described.text, "New product: Oat milk");
});

const IPHONE_SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPHONE_GOOGLE_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/349.0.0 Mobile/15E148 Safari/604.1";
const IPAD_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

test("describeBrowser finds the app whose microphone switch counts", () => {
  assert.deepEqual(describeBrowser(IPHONE_SAFARI, 5), { apple: true, app: "Safari", label: "Safari, iPhone" });
  assert.deepEqual(describeBrowser(IPHONE_CHROME, 5), { apple: true, app: "Chrome", label: "Chrome, iPhone" });
  assert.deepEqual(describeBrowser(IPHONE_GOOGLE_APP, 5), { apple: true, app: "", label: "in-app browser, iPhone" });
  assert.equal(describeBrowser(IPAD_SAFARI, 5).label, "Safari, iPad");
  assert.equal(describeBrowser(IPAD_SAFARI, 0).apple, false);
  assert.deepEqual(describeBrowser(ANDROID_CHROME, 5), { apple: false, app: "", label: "Chrome/131, Android" });
});

test("microphoneErrorKey gives each refusal its own advice", () => {
  const android = describeBrowser(ANDROID_CHROME, 5);
  const iphone = describeBrowser(IPHONE_SAFARI, 5);
  const inApp = describeBrowser(IPHONE_GOOGLE_APP, 5);
  assert.equal(microphoneErrorKey("NotAllowedError", "prompt", android), "voice.micDenied");
  assert.equal(microphoneErrorKey("NotAllowedError", "unknown", android), "voice.micDenied");
  assert.equal(microphoneErrorKey("NotAllowedError", "denied", android), "voice.micBlocked");
  assert.equal(microphoneErrorKey("NotAllowedError", "prompt", iphone), "voice.micDeniedApple");
  assert.equal(microphoneErrorKey("NotAllowedError", "denied", iphone), "voice.micDeniedApple");
  assert.equal(microphoneErrorKey("NotAllowedError", "prompt", inApp), "voice.micInApp");
  assert.equal(microphoneErrorKey("NotAllowedError", "prompt", describeBrowser(IPHONE_CHROME, 5)), "voice.micDeniedAppleApp");
  // The home screen app looks like an in-app browser, but must not be told
  // to open Safari's settings.
  assert.equal(microphoneErrorKey("NotAllowedError", "prompt", inApp, true), "voice.micDeniedAppleHome");
  assert.equal(microphoneErrorKey("NotReadableError", "prompt", inApp, true), "voice.micBusy");
  assert.equal(microphoneErrorKey("NotFoundError", "granted", iphone), "voice.micMissing");
  assert.equal(microphoneErrorKey("NotReadableError", "granted", android), "voice.micBusy");
  assert.equal(microphoneErrorKey("", "unknown", android), "voice.micFailed");
});
