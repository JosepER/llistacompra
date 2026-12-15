/**
 * Saving and loading the app state in the browser's localStorage, and
 * loading the default catalogue shipped with the app (SPEC.md, 7.2).
 *
 * Everything read back is validated, so a corrupted or hand-edited entry
 * falls back to defaults instead of breaking the app.
 * @module state
 */

import { validateCatalogue } from "./catalogue.js";
import { isSupportedLanguage } from "./i18n.js";
import { sanitizeTicked } from "./shopping-list.js";
import { sanitizeSavedLists } from "./saved-lists.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./catalogue.js").Catalogue} Catalogue */
/** @typedef {import("./shopping-list.js").TickedItems} TickedItems */

/**
 * User settings.
 * @typedef {object} Settings
 * @property {boolean} groupByCategory - Category headings in the list text.
 */

/**
 * The part of the app state that is kept between visits.
 * @typedef {object} PersistedState
 * @property {Catalogue} catalogue - Product catalogue.
 * @property {TickedItems} ticked - Ticked products.
 * @property {Language} uiLanguage - Interface language.
 * @property {Language | null} listLanguage - Language of the list text;
 *   null means "same as the interface".
 * @property {Settings} settings - User settings.
 */

/**
 * What was found in localStorage; null where nothing valid was stored.
 * @typedef {object} StoredState
 * @property {Catalogue | null} catalogue - Stored catalogue.
 * @property {number} catalogueVersion - Format the stored catalogue was
 *   saved in (0 when there is none).
 * @property {TickedItems} ticked - Stored ticks ({} when none).
 * @property {Language | null} uiLanguage - Stored interface language.
 * @property {Language | null} listLanguage - Stored list language.
 * @property {Settings} settings - Stored settings (defaults when none).
 */

// Constants ------------------------------------------------------------------

const STORAGE_KEYS = Object.freeze({
  catalogue: "llistacompra.catalogue",
  ticked: "llistacompra.ticked",
  uiLanguage: "llistacompra.uiLanguage",
  listLanguage: "llistacompra.listLanguage",
  settings: "llistacompra.settings",
  // Saved lists without an account (SPEC.md, 6.5).
  savedLists: "llistacompra.savedLists",
});

const DEFAULT_CATALOGUE_PATH = "data/products.json";

/**
 * Alpha accounts keep their data apart from the guest data, so logging in
 * never overwrites what was saved on the device without an account
 * (docs/ALPHA_BACKEND_PLAN.md, 7.3).
 */
const ACCOUNT_KEYS = Object.freeze({
  cache: "llistacompra.account.cache",
  guest: "llistacompra.account.guest",
  broughtAsked: "llistacompra.account.broughtAsked",
});

/** @type {Readonly<Settings>} */
export const DEFAULT_SETTINGS = Object.freeze({ groupByCategory: true });

// localStorage helpers -------------------------------------------------------

/**
 * Read and parse a JSON value from localStorage.
 * @param {string} key - Storage key.
 * @returns {unknown} Parsed value, or null when missing or unreadable.
 */
function readJson(key) {
  try {
    const text = localStorage.getItem(key);
    return text === null ? null : JSON.parse(text);
  } catch {
    // Corrupted entry or storage blocked (e.g. private mode): use defaults.
    return null;
  }
}

/**
 * Write a value to localStorage as JSON, ignoring storage errors.
 * @param {string} key - Storage key.
 * @param {unknown} value - Value to store.
 * @returns {void}
 */
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app still works for this visit.
  }
}

// Load and save --------------------------------------------------------------

/**
 * Read the saved state from localStorage.
 * @returns {StoredState} Valid stored values, or nulls/defaults.
 */
export function loadStoredState() {
  const catalogueResult = validateCatalogue(readJson(STORAGE_KEYS.catalogue));
  const uiLanguage = readJson(STORAGE_KEYS.uiLanguage);
  const listLanguage = readJson(STORAGE_KEYS.listLanguage);
  const settings = readJson(STORAGE_KEYS.settings);
  return {
    catalogue: catalogueResult.valid ? catalogueResult.catalogue : null,
    catalogueVersion: catalogueResult.valid ? catalogueResult.sourceVersion : 0,
    ticked: sanitizeTicked(readJson(STORAGE_KEYS.ticked)),
    uiLanguage: isSupportedLanguage(uiLanguage) ? uiLanguage : null,
    listLanguage: isSupportedLanguage(listLanguage) ? listLanguage : null,
    settings: {
      groupByCategory:
        typeof settings?.groupByCategory === "boolean"
          ? settings.groupByCategory
          : DEFAULT_SETTINGS.groupByCategory,
    },
  };
}

/**
 * Save the persistent part of the state to localStorage.
 * @param {PersistedState} state - State to save.
 * @returns {void}
 */
export function saveState(state) {
  writeJson(STORAGE_KEYS.catalogue, state.catalogue);
  writeJson(STORAGE_KEYS.ticked, state.ticked);
  writeJson(STORAGE_KEYS.uiLanguage, state.uiLanguage);
  writeJson(STORAGE_KEYS.listLanguage, state.listLanguage);
  writeJson(STORAGE_KEYS.settings, state.settings);
}

/**
 * Read the saved lists kept in this browser (no account).
 * @returns {import("./saved-lists.js").SavedList[]} Valid saved lists.
 */
export function loadStoredSavedLists() {
  return sanitizeSavedLists(readJson(STORAGE_KEYS.savedLists));
}

/**
 * Keep the saved lists in this browser (no account).
 * @param {import("./saved-lists.js").SavedList[]} savedLists - Lists.
 * @returns {void}
 */
export function saveStoredSavedLists(savedLists) {
  writeJson(STORAGE_KEYS.savedLists, savedLists);
}

/**
 * Fetch and validate the default catalogue shipped with the app.
 * @returns {Promise<Catalogue>} The default catalogue.
 * @throws {Error} When the file cannot be loaded or is invalid.
 */
export async function fetchDefaultCatalogue() {
  const response = await fetch(DEFAULT_CATALOGUE_PATH);
  if (!response.ok) {
    throw new Error(`Could not load ${DEFAULT_CATALOGUE_PATH}`);
  }
  const result = validateCatalogue(await response.json());
  if (!result.valid) {
    throw new Error(`Invalid ${DEFAULT_CATALOGUE_PATH}: ${result.reason}`);
  }
  return result.catalogue;
}

// Alpha account --------------------------------------------------------------

/**
 * Last data of the logged-in account, so the app opens offline (e.g. in a
 * shop without signal).
 * @typedef {object} AccountCache
 * @property {string} userId - Whose data it is.
 * @property {any} me - Profile from `GET me`.
 * @property {Catalogue} catalogue - The household's checklist.
 * @property {TickedItems} ticked - Ticked items.
 * @property {Record<string, string>} tickedBy - Who last changed each
 *   ticked item (user id).
 * @property {number} version - List version.
 */

/**
 * Read the account cache.
 * @returns {AccountCache | null} The cache, or null when missing or broken.
 */
export function loadAccountCache() {
  const cache = readJson(ACCOUNT_KEYS.cache);
  const catalogue = validateCatalogue(cache?.catalogue);
  if (!catalogue.valid || typeof cache?.userId !== "string") {
    return null;
  }
  return {
    userId: cache.userId,
    me: cache.me,
    catalogue: catalogue.catalogue,
    ticked: sanitizeTicked(cache.ticked),
    tickedBy: typeof cache.tickedBy === "object" && cache.tickedBy !== null ? cache.tickedBy : {},
    version: Number(cache.version) || 0,
  };
}

/**
 * Save the account cache.
 * @param {AccountCache} cache - Data to keep.
 * @returns {void}
 */
export function saveAccountCache(cache) {
  writeJson(ACCOUNT_KEYS.cache, cache);
}

/**
 * Forget the account data on this device (on log out).
 * @returns {void}
 */
export function clearAccountCache() {
  try {
    localStorage.removeItem(ACCOUNT_KEYS.cache);
  } catch {
    // Storage blocked: nothing was saved either.
  }
}

/**
 * Whether the person chose "Continue without account" on the alpha.
 * @returns {boolean} True when they did.
 */
export function prefersGuest() {
  return readJson(ACCOUNT_KEYS.guest) === true;
}

/**
 * Remember (or forget) the choice to use the alpha without an account.
 * @param {boolean} value - Guest or not.
 * @returns {void}
 */
export function setPrefersGuest(value) {
  writeJson(ACCOUNT_KEYS.guest, value);
}

/**
 * Whether this device already offered to bring its guest data into the
 * account of a user.
 * @param {string} userId - User id.
 * @returns {boolean} True when already offered.
 */
export function wasBringOffered(userId) {
  const asked = readJson(ACCOUNT_KEYS.broughtAsked);
  return Array.isArray(asked) && asked.includes(userId);
}

/**
 * Remember that the device offered to bring its data into an account.
 * @param {string} userId - User id.
 * @returns {void}
 */
export function markBringOffered(userId) {
  const asked = readJson(ACCOUNT_KEYS.broughtAsked);
  writeJson(ACCOUNT_KEYS.broughtAsked, [...(Array.isArray(asked) ? asked : []), userId]);
}

/**
 * Whether the device holds guest data worth bringing into an account: a
 * saved catalogue or ticked items.
 * @returns {boolean} True when there is some.
 */
export function hasGuestData() {
  const stored = loadStoredState();
  return stored.catalogue !== null || Object.keys(stored.ticked).length > 0;
}
