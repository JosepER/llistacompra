/**
 * Unit tests for saved lists (js/saved-lists.js): names, limits, saving,
 * renaming and loading into the current list.
 * @module tests/saved-lists
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  cleanSavedListName,
  loadSavedList,
  MAX_SAVED_LISTS,
  removeSavedList,
  renameSavedList,
  sanitizeSavedLists,
  saveList,
  updateSavedListItems,
} from "../js/saved-lists.js";

// Helpers --------------------------------------------------------------------

const NOW = "2026-12-15T10:00:00.000Z";

/**
 * A ticked item.
 * @param {number} quantity - How many.
 * @param {string} [variantId] - Variant.
 * @param {string} [comment] - Comment.
 * @returns {import("../js/shopping-list.js").TickedItem} Item.
 */
function item(quantity, variantId = "", comment = "") {
  return { quantity, variantId, comment };
}

// Names and validation -------------------------------------------------------

test("names are tidied and cut to 40 characters", () => {
  assert.equal(cleanSavedListName("  Weekly   basics "), "Weekly basics");
  assert.equal(cleanSavedListName("x".repeat(60)).length, 40);
  assert.equal(cleanSavedListName(42), "");
});

test("stored saved lists are validated", () => {
  const lists = sanitizeSavedLists([
    { id: "b", name: "Mercadona", items: { milk: { quantity: 500 } } },
    { id: "", name: "No id" },
    { id: "c", name: "   " },
    "junk",
    { id: "a", name: "Bonpreu", items: null },
  ]);
  assert.deepEqual(lists.map((list) => list.name), ["Bonpreu", "Mercadona"]);
  assert.deepEqual(lists[1].items.milk, item(99));
  assert.deepEqual(sanitizeSavedLists("nope"), []);
});

// Saving ---------------------------------------------------------------------

test("saving with a name that exists updates that list", () => {
  const first = saveList([], { id: "1", name: "Weekly", items: { eggs: item(12) }, now: NOW });
  assert.equal(first.replaced, false);
  const second = saveList(first.savedLists, { id: "2", name: "weekly", items: { bread: item(1) }, now: NOW });
  assert.equal(second.replaced, true);
  assert.equal(second.savedLists.length, 1);
  assert.equal(second.saved?.id, "1");
  assert.deepEqual(Object.keys(second.savedLists[0].items), ["bread"]);
});

test("an empty name or an eleventh list is refused", () => {
  assert.equal(saveList([], { id: "1", name: " ", items: {}, now: NOW }).saved, null);
  let lists = /** @type {import("../js/saved-lists.js").SavedList[]} */ ([]);
  for (let index = 0; index < MAX_SAVED_LISTS; index += 1) {
    lists = saveList(lists, { id: `${index}`, name: `List ${index}`, items: {}, now: NOW }).savedLists;
  }
  const refused = saveList(lists, { id: "x", name: "One more", items: {}, now: NOW });
  assert.equal(refused.saved, null);
  assert.equal(refused.savedLists, lists);
  // Updating an existing one still works when full.
  assert.notEqual(saveList(lists, { id: "x", name: "List 3", items: {}, now: NOW }).saved, null);
});

test("renaming refuses a name another list has", () => {
  let lists = saveList([], { id: "1", name: "Bonpreu", items: {}, now: NOW }).savedLists;
  lists = saveList(lists, { id: "2", name: "Mercadona", items: {}, now: NOW }).savedLists;
  assert.equal(renameSavedList(lists, "2", "bonpreu", NOW), lists);
  const renamed = renameSavedList(lists, "2", "Lidl", NOW);
  assert.deepEqual(renamed.map((list) => list.name), ["Bonpreu", "Lidl"]);
});

test("items can be replaced and a list removed", () => {
  const lists = saveList([], { id: "1", name: "Weekly", items: { eggs: item(12) }, now: NOW }).savedLists;
  const updated = updateSavedListItems(lists, "1", { "milk~whole": item(2, "whole") }, NOW);
  assert.deepEqual(updated[0].items, { "milk~whole": item(2, "whole") });
  const { savedLists, removed } = removeSavedList(updated, "1");
  assert.deepEqual(savedLists, []);
  assert.equal(removed?.name, "Weekly");
});

// Loading --------------------------------------------------------------------

test("adding a saved list keeps what is already on the list", () => {
  const saved = { id: "1", name: "Weekly", updatedAt: NOW, items: { eggs: item(12), "milk~whole": item(6, "whole"), gone: item(1) } };
  const result = loadSavedList({ milk: item(1, "", "today") }, saved, "add", new Set(["eggs", "milk", "bread"]));
  assert.deepEqual(result.ticked, { milk: item(1, "", "today"), eggs: item(12), "milk~whole": item(6, "whole") });
  assert.deepEqual(result.added, ["eggs", "milk~whole"]);
  assert.deepEqual(result.already, []);
  assert.deepEqual(result.missing, ["gone"]);
});

test("adding a saved list adds other kinds of a product on the list", () => {
  const items = { "milk~whole": item(6, "whole"), "milk~skimmed": item(2, "skimmed"), bread: item(1) };
  const saved = { id: "1", name: "Weekly", updatedAt: NOW, items };
  const ticked = { "milk~whole": item(1, "whole"), "bread~white": item(3, "white") };
  const result = loadSavedList(ticked, saved, "add", new Set(["milk", "bread"]));
  assert.deepEqual(result.ticked, { ...ticked, "milk~skimmed": item(2, "skimmed") });
  assert.deepEqual(result.already, ["milk~whole", "bread"]);
});

test("adding a saved list repeats a product only when its comment differs", () => {
  const items = { "bags~~a": item(1, "", "organic"), "bags~~b": item(2, "", "normal") };
  const saved = { id: "1", name: "Weekly", updatedAt: NOW, items };
  const result = loadSavedList({ bags: item(3, "", "Organic") }, saved, "add", new Set(["bags"]));
  assert.deepEqual(result.ticked, { bags: item(3, "", "Organic"), "bags~~b": item(2, "", "normal") });
  assert.deepEqual(result.already, ["bags~~a"]);
});

test("replacing empties the list first", () => {
  const saved = { id: "1", name: "Weekly", updatedAt: NOW, items: { "milk~whole": item(6, "whole") } };
  const ticked = { bread: item(1), milk: item(1) };
  const result = loadSavedList(ticked, saved, "replace", new Set(["milk", "bread"]));
  assert.deepEqual(result.ticked, { "milk~whole": item(6, "whole") });
  assert.deepEqual(result.added, ["milk~whole"]);
  // The input is not changed.
  assert.deepEqual(ticked, { bread: item(1), milk: item(1) });
});
