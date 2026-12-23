/**
 * Saved lists: named sets of items, such as "Weekly basics" or "Bonpreu",
 * that are loaded into the current list in one tap (SPEC.md, 6.5).
 *
 * All functions are pure. The app uses them for the static pre-alpha
 * deployment (localStorage) and the Worker for the alpha, so both apply
 * the same limits and the same rules when a list is loaded.
 * @module saved-lists
 */

import { findSameLine, keyForItem, lineSuffix, productIdOfLine, sanitizeTicked, setTickedItem, tickedProductIds } from "./shopping-list.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./shopping-list.js").TickedItems} TickedItems */

/**
 * One saved list.
 * @typedef {object} SavedList
 * @property {string} id - Unique id.
 * @property {string} name - Name given by the person, e.g. "Weekly basics".
 * @property {TickedItems} items - Its items, in the shape of the current
 *   list (quantity, variant, comment), by line key.
 * @property {string} updatedAt - When it last changed (ISO 8601).
 */

/**
 * How loading a saved list goes: "add" keeps what is on the current list,
 * "replace" empties it first.
 * @typedef {"add" | "replace"} LoadMode
 */

/**
 * Result of loading a saved list into the current list.
 * @typedef {object} LoadResult
 * @property {TickedItems} ticked - The new current list.
 * @property {string[]} added - Lines that were added by the load.
 * @property {string[]} already - Lines that were on the list already and
 *   kept their own quantity and comment ("add" only).
 * @property {string[]} missing - Products of the saved list that are not
 *   in the checklist; they were left out.
 */

// Constants ------------------------------------------------------------------

/** Most saved lists one household (or one device) keeps. */
export const MAX_SAVED_LISTS = 10;

/** Most items in one saved list (the same as products one can tick). */
export const MAX_SAVED_LIST_ITEMS = 99;

/** Longest name of a saved list. */
export const MAX_SAVED_LIST_NAME_LENGTH = 40;

// Names ----------------------------------------------------------------------

/**
 * Tidy a typed name: trimmed, inner spaces collapsed, cut to 40 characters.
 * @param {unknown} raw - Typed or stored name.
 * @returns {string} Clean name ("" when nothing usable was typed).
 */
export function cleanSavedListName(raw) {
  if (typeof raw !== "string") {
    return "";
  }
  return raw.trim().replace(/\s+/g, " ").slice(0, MAX_SAVED_LIST_NAME_LENGTH).trim();
}

/**
 * Find a saved list by name, ignoring case and accents ("Mercadona" and
 * "mercadona" are the same list).
 * @param {SavedList[]} savedLists - Saved lists.
 * @param {string} name - Name to look for.
 * @returns {SavedList | null} The list, or null.
 */
export function findSavedListByName(savedLists, name) {
  const wanted = savedListNameKey(name);
  return savedLists.find((list) => savedListNameKey(list.name) === wanted) ?? null;
}

/**
 * Comparable form of a name: two lists whose keys match are the same list.
 * @param {string} name - Name.
 * @returns {string} Lower case, without accents or extra spaces.
 */
export function savedListNameKey(name) {
  return cleanSavedListName(name)
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

// Validation -----------------------------------------------------------------

/**
 * Clean the items of a saved list: valid details, at most 99 items.
 * @param {unknown} raw - Items as stored or sent.
 * @returns {TickedItems} Valid items.
 */
export function sanitizeSavedListItems(raw) {
  return Object.fromEntries(Object.entries(sanitizeTicked(raw)).slice(0, MAX_SAVED_LIST_ITEMS));
}

/**
 * Clean untrusted saved lists (e.g. read from localStorage): drops entries
 * without an id or a name, and keeps at most ten.
 * @param {unknown} raw - Stored value.
 * @returns {SavedList[]} Valid saved lists, sorted by name.
 */
export function sanitizeSavedLists(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  /** @type {SavedList[]} */
  const lists = [];
  for (const entry of raw) {
    const name = cleanSavedListName(entry?.name);
    if (typeof entry?.id !== "string" || entry.id === "" || name === "") {
      continue;
    }
    lists.push({
      id: entry.id,
      name,
      items: sanitizeSavedListItems(entry.items),
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
    });
  }
  return sortSavedLists(lists.slice(0, MAX_SAVED_LISTS));
}

/**
 * Saved lists in the order they are shown: by name.
 * @param {SavedList[]} savedLists - Saved lists.
 * @returns {SavedList[]} New, sorted array.
 */
export function sortSavedLists(savedLists) {
  return [...savedLists].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

// Changes --------------------------------------------------------------------

/**
 * Save items under a name. A list with the same name is updated (its id
 * stays), otherwise a new one is added, unless there are ten already.
 * @param {SavedList[]} savedLists - Current saved lists.
 * @param {{ id: string, name: string, items: TickedItems, now: string }} input -
 *   Id for a new list, typed name, items and the time (ISO 8601).
 * @returns {{ savedLists: SavedList[], saved: SavedList | null, replaced: boolean }}
 *   New saved lists, the list saved (null when the name was empty or the
 *   limit was reached), and whether an existing list was updated.
 */
export function saveList(savedLists, { id, name, items, now }) {
  const cleanName = cleanSavedListName(name);
  if (cleanName === "") {
    return { savedLists, saved: null, replaced: false };
  }
  const existing = findSavedListByName(savedLists, cleanName);
  if (!existing && savedLists.length >= MAX_SAVED_LISTS) {
    return { savedLists, saved: null, replaced: false };
  }
  /** @type {SavedList} */
  const saved = {
    id: existing?.id ?? id,
    name: cleanName,
    items: sanitizeSavedListItems(items),
    updatedAt: now,
  };
  const others = savedLists.filter((list) => list.id !== saved.id);
  return { savedLists: sortSavedLists([...others, saved]), saved, replaced: existing !== null };
}

/**
 * Give a saved list a new name. Refused (lists unchanged) when the name is
 * empty or another list already has it.
 * @param {SavedList[]} savedLists - Current saved lists.
 * @param {string} id - List to rename.
 * @param {string} name - New name.
 * @param {string} now - Time of the change (ISO 8601).
 * @returns {SavedList[]} New saved lists (the same array when refused).
 */
export function renameSavedList(savedLists, id, name, now) {
  const cleanName = cleanSavedListName(name);
  const clash = findSavedListByName(savedLists, cleanName);
  if (cleanName === "" || (clash && clash.id !== id)) {
    return savedLists;
  }
  return sortSavedLists(
    savedLists.map((list) => (list.id === id ? { ...list, name: cleanName, updatedAt: now } : list)),
  );
}

/**
 * Replace the items of a saved list (e.g. "Update from current list").
 * @param {SavedList[]} savedLists - Current saved lists.
 * @param {string} id - List to change.
 * @param {TickedItems} items - New items.
 * @param {string} now - Time of the change (ISO 8601).
 * @returns {SavedList[]} New saved lists.
 */
export function updateSavedListItems(savedLists, id, items, now) {
  return savedLists.map((list) =>
    list.id === id ? { ...list, items: sanitizeSavedListItems(items), updatedAt: now } : list,
  );
}

/**
 * Remove a saved list.
 * @param {SavedList[]} savedLists - Current saved lists.
 * @param {string} id - List to remove.
 * @returns {{ savedLists: SavedList[], removed: SavedList | null }} New
 *   saved lists and the one removed (for undo).
 */
export function removeSavedList(savedLists, id) {
  const removed = savedLists.find((list) => list.id === id) ?? null;
  return { savedLists: savedLists.filter((list) => list.id !== id), removed };
}

// Loading --------------------------------------------------------------------

/**
 * Put a saved list's items on the current list.
 *
 * With "add", lines already on the current list keep their quantity: the
 * person may have changed it on purpose today. The same product with
 * another kind or comment is another line, so it is added; but a saved line
 * with neither ("milk") is there already when any line of the product is.
 * With "replace", the current list is emptied first. Products that are not
 * in the checklist (`knownIds`) are left out and reported as missing, so
 * the caller can add them to the checklist and load again.
 * @param {TickedItems} ticked - The current list.
 * @param {SavedList} saved - Saved list to load.
 * @param {LoadMode} mode - "add" or "replace".
 * @param {Set<string>} knownIds - Products in the checklist.
 * @returns {LoadResult} New current list and what happened.
 */
export function loadSavedList(ticked, saved, mode, knownIds) {
  const current = mode === "replace" ? {} : ticked;
  const currentIds = tickedProductIds(current);
  let result = current;
  /** @type {string[]} */
  const added = [];
  /** @type {string[]} */
  const already = [];
  /** @type {Set<string>} */
  const missing = new Set();
  for (const [key, item] of Object.entries(saved.items)) {
    const productId = productIdOfLine(key);
    const isPlain = item.variantId === "" && item.comment.trim() === "";
    if (!knownIds.has(productId)) {
      missing.add(productId);
    } else if (findSameLine(current, productId, item) !== null || (isPlain && currentIds.has(productId))) {
      already.push(key);
    } else {
      const newKey = keyForItem(result, productId, item, lineSuffix(key));
      result = setTickedItem(result, newKey, { ...item });
      added.push(newKey);
    }
  }
  return { ticked: result, added, already, missing: [...missing] };
}

/**
 * Number of items of a saved list, for "Weekly basics · 14".
 * @param {SavedList} saved - Saved list.
 * @returns {number} Item count.
 */
export function savedListSize(saved) {
  return Object.keys(saved.items).length;
}
