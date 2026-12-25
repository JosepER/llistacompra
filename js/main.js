/**
 * Entry point of llistacompra: loads the data, owns the app state and
 * connects user actions to state changes.
 *
 * Pattern: one state object plus "state → render". Each user action builds
 * a new state with the pure functions of catalogue.js and shopping-list.js,
 * saves it, and redraws the parts of the page that depend on it.
 * @module main
 */

import {
  addProduct,
  createUserProduct,
  exportFileName,
  FALLBACK_CATEGORY_ID,
  groupProducts,
  showTickedOnly,
  categoriesFirst,
  isDuplicateName,
  MAX_IMPORT_BYTES,
  mergeCatalogues,
  removeProduct,
  restoreProduct,
  SCHEMA_VERSION,
  toExportFile,
  upgradeCatalogue,
  validateCatalogue,
} from "./catalogue.js";
import {
  detectLanguage,
  greetingText,
  isSupportedLanguage,
  loadTranslations,
  localizedName,
  translate,
} from "./i18n.js";
import {
  applyStaticTranslations,
  renderCategoryOptions,
  renderChecklist,
  renderLanguageSwitcher,
  renderOutput,
  renderVersionTag,
  renderTranslationFields,
} from "./render.js";
import {
  addAnotherLine,
  buildShoppingListText,
  clampQuantity,
  MAX_COMMENT_LENGTH,
  NEW_TICKED_ITEM,
  pruneTicked,
  setTickedItem,
  joinRepeatedLine,
  linesOfProduct,
  listDifferences,
  productIdOfLine,
  tickedProductIds,
  toggleVariant,
} from "./shopping-list.js";
import {
  fetchDefaultCatalogue,
  loadStoredSavedLists,
  loadStoredState,
  prefersGuest,
  saveState,
  saveStoredSavedLists,
} from "./state.js";
import { ApiError, apiRequest, NetworkError, readHashParams } from "./api.js";
import {
  cleanSavedListName,
  loadSavedList,
  MAX_SAVED_LISTS,
  removeSavedList,
  renameSavedList,
  saveList,
  updateSavedListItems,
} from "./saved-lists.js";
import { renderSavedLists } from "./render-saved-lists.js";
import { BUILD_INFO } from "./build-info.js";
import { installErrorReporting } from "./error-report.js";
import { isInstalledOnApple, setUpInstall } from "./install.js";
import { versionTag, versionText } from "./version.js";
import {
  AccountSession,
  cachedAccountData,
  COMMENT_SEND_DELAY_MS,
  confirmDialog,
  loadAccountData,
  prepareAlpha,
  showGuestAccountCard,
  showWelcome,
} from "./account.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./i18n.js").Translations} Translations */
/** @typedef {import("./catalogue.js").Catalogue} Catalogue */

/**
 * Full app state: the saved part plus what only lasts for this visit.
 * @typedef {import("./state.js").PersistedState & {
 *   editMode: boolean,
 *   search: string,
 *   openCommentId: string | null,
 *   openOptionsIds: string[],
 *   openCategoryIds: string[],
 *   keepShownIds: string[],
 *   firstCategoryIds: string[],
 * }} AppState
 */

/**
 * Optional "Undo" action of a toast message.
 * @typedef {object} UndoAction
 * @property {() => void} onUndo - What to do when "Undo" is pressed.
 * @property {string} [label] - Button text instead of "Undo".
 */

// Constants ------------------------------------------------------------------

const TOAST_DURATION_MS = 5000;

/** Pause before two lines with the same comment become one: the tap that
 * left the comment field must land before the rows move. */
const JOIN_LINES_DELAY_MS = 400;

// DOM elements ---------------------------------------------------------------

/**
 * Get an element by id, failing loudly if the page is missing it.
 * @template {HTMLElement} T
 * @param {string} id - Element id.
 * @returns {T} The element.
 */
function byId(id) {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id}`);
  }
  return /** @type {T} */ (element);
}

// Module scripts run after the page is parsed, so the elements exist.
const dom = {
  app: byId("app"),
  loadError: byId("load-error"),
  greeting: byId("greeting"),
  versionTag: byId("version-tag"),
  uiLanguage: byId("ui-language"),
  search: /** @type {HTMLInputElement} */ (byId("search")),
  editToggle: /** @type {HTMLButtonElement} */ (byId("edit-toggle")),
  editList: byId("edit-list"),
  addForm: /** @type {HTMLFormElement} */ (byId("add-form")),
  addName: /** @type {HTMLInputElement} */ (byId("add-name")),
  addCategory: /** @type {HTMLSelectElement} */ (byId("add-category")),
  addTranslations: byId("add-translations"),
  addError: byId("add-error"),
  checklist: byId("checklist"),
  closeCategories: /** @type {HTMLButtonElement} */ (byId("close-categories")),
  checklistHint: byId("checklist-hint"),
  listLanguage: byId("list-language"),
  groupToggle: /** @type {HTMLInputElement} */ (byId("group-toggle")),
  importFile: /** @type {HTMLInputElement} */ (byId("import-file")),
  importButton: byId("import-button"),
  exportButton: byId("export-button"),
  restoreButton: byId("restore-button"),
  howtoOpen: byId("howto-open"),
  howtoDialog: /** @type {HTMLDialogElement} */ (byId("howto-dialog")),
  restoreDialog: /** @type {HTMLDialogElement} */ (byId("restore-dialog")),
  importDialog: /** @type {HTMLDialogElement} */ (byId("import-dialog")),
  importQuestion: byId("import-question"),
  toast: byId("toast"),
  toastMessage: byId("toast-message"),
  toastUndo: /** @type {HTMLButtonElement} */ (byId("toast-undo")),
  output: {
    textArea: /** @type {HTMLTextAreaElement} */ (byId("output-text")),
    emptyHint: byId("output-empty"),
    count: byId("ticked-count"),
    whatsappLink: /** @type {HTMLAnchorElement} */ (byId("whatsapp-link")),
    copyButton: /** @type {HTMLButtonElement} */ (byId("copy-button")),
    shareButton: /** @type {HTMLButtonElement} */ (byId("share-button")),
    clearButton: /** @type {HTMLButtonElement} */ (byId("clear-ticks")),
    jumpBar: byId("jump-bar"),
    jumpCount: byId("jump-count"),
  },
  saved: {
    open: /** @type {HTMLButtonElement} */ (byId("saved-open")),
    dialog: /** @type {HTMLDialogElement} */ (byId("saved-dialog")),
    form: /** @type {HTMLFormElement} */ (byId("saved-form")),
    name: /** @type {HTMLInputElement} */ (byId("saved-name")),
    error: byId("saved-error"),
    status: byId("saved-status"),
    none: byId("saved-none"),
    list: byId("saved-lists"),
  },
};

// App state ------------------------------------------------------------------

/** @type {AppState} */
let state;

/** @type {Record<Language, Translations>} */
let translations;

/**
 * The logged-in alpha account, or null in guest mode (always null on
 * GitHub Pages). With an account, changes are saved to the account
 * instead of the guest data in localStorage.
 * @type {AccountSession | null}
 */
let account = null;

/**
 * Replace parts of the state and save it.
 * @param {Partial<AppState>} changes - Fields to change.
 * @returns {void}
 */
function updateState(changes) {
  state = { ...state, ...changes };
  if (account) {
    account.persist(state);
  } else {
    saveState(state);
  }
}

/**
 * Look up an interface string in the current interface language.
 * @param {string} key - Message id.
 * @param {Record<string, string | number>} [params] - Placeholder values.
 * @returns {string} The text.
 */
function t(key, params) {
  return translate(translations[state.uiLanguage], key, params);
}

/**
 * Language of the generated list: the chosen one, or the interface one.
 * @returns {Language} List language.
 */
function listLanguage() {
  return state.listLanguage ?? state.uiLanguage;
}

/**
 * Name of a product in the interface language.
 * @param {string} productId - Product id.
 * @returns {string} Product name, or "" if not found.
 */
function productName(productId) {
  const product = state.catalogue.products.find((candidate) => candidate.id === productId);
  return product ? localizedName(product.name, state.uiLanguage, product.createdIn) : "";
}

// Rendering ------------------------------------------------------------------

/**
 * Redraw the checklist, putting keyboard focus back on the same control
 * (redrawing replaces the elements, which would otherwise lose focus).
 * @returns {void}
 */
function renderChecklistKeepingFocus() {
  const active = /** @type {HTMLElement | null} */ (document.activeElement);
  const focusedSelector = active ? controlSelector(active) : null;
  const isSearching = state.search.trim() !== "";
  // A search or edit mode shows every product; otherwise only the ticked
  // ones, plus whole categories the person opened.
  const showAll = isSearching || state.editMode;
  const allGroups = groupProducts(state.catalogue, state.uiLanguage, state.search);
  const tickedIds = tickedProductIds(state.ticked);
  // Categories with ticked products come first. While someone has a
  // category open or has just unticked something, the order stays as it
  // was: a row must not move away from under the finger.
  if (!showAll && state.openCategoryIds.length === 0 && state.keepShownIds.length === 0) {
    const firstCategoryIds = allGroups
      .filter((group) => group.products.some((product) => tickedIds.has(product.id)))
      .map((group) => group.category.id);
    state = { ...state, firstCategoryIds };
  }
  const groups = showAll
    ? allGroups
    : categoriesFirst(
        showTickedOnly(allGroups, {
          tickedIds,
          openCategoryIds: new Set(state.openCategoryIds),
          keepShownIds: new Set(state.keepShownIds),
        }),
        new Set(state.firstCategoryIds),
      );

  renderChecklist(dom.checklist, {
    groups,
    ticked: state.ticked,
    language: state.uiLanguage,
    editMode: state.editMode,
    openCommentId: state.openCommentId,
    openOptionsIds: new Set(state.openOptionsIds),
    openCategoryIds: new Set(state.openCategoryIds),
    showAll,
    t,
    deleteLabelKey: account ? "edit.remove" : "edit.delete",
    tickedBy: account?.tickedByOthers() ?? {},
  });
  renderChecklistActions(groups, showAll);

  if (focusedSelector && active && !dom.checklist.contains(active)) {
    /** @type {HTMLElement | null} */ (dom.checklist.querySelector(focusedSelector))?.focus();
  }
}

/**
 * Build a CSS selector that finds the same control after a redraw, from
 * its `data-action` and its list line, product or category id.
 * @param {HTMLElement} element - A checklist control.
 * @returns {string | null} Selector, or null when the element is not one.
 */
function controlSelector(element) {
  const { action, productId, lineKey, variantId, categoryId } = element.dataset;
  if (!action) {
    return null;
  }
  if (lineKey) {
    return `[data-action="${action}"][data-line-key="${CSS.escape(lineKey)}"]`;
  }
  if (productId) {
    const variant = variantId === undefined ? "" : `[data-variant-id="${CSS.escape(variantId)}"]`;
    return `[data-action="${action}"][data-product-id="${CSS.escape(productId)}"]${variant}`;
  }
  if (categoryId) {
    return `[data-action="${action}"][data-category-id="${CSS.escape(categoryId)}"]`;
  }
  return null;
}

/**
 * Show the hint that unticked products are hidden, and "Close categories"
 * while any category is open. Neither applies while everything is shown.
 * @param {import("./catalogue.js").CategoryGroup[]} groups - Shown categories.
 * @param {boolean} showAll - Every product is shown (search or edit mode).
 * @returns {void}
 */
function renderChecklistActions(groups, showAll) {
  const hiddenCount = groups.reduce((sum, group) => sum + (group.hiddenCount ?? 0), 0);
  dom.checklistHint.hidden = showAll || hiddenCount === 0;
  dom.closeCategories.hidden = showAll || state.openCategoryIds.length === 0;
}

/**
 * Redraw the generated list text and its buttons.
 * @returns {void}
 */
function renderShoppingList() {
  const language = listLanguage();
  const text = buildShoppingListText({
    catalogue: state.catalogue,
    ticked: state.ticked,
    language,
    title: translate(translations[language], "list.textTitle"),
    groupByCategory: state.settings.groupByCategory,
  });
  renderOutput(dom.output, text, Object.keys(state.ticked).length);
  renderLanguageSwitcher(dom.listLanguage, language);
}

/**
 * Redraw the "Done" button of edit mode and the add-product form. With an
 * account the form lives in "Edit product list" and is always shown there.
 * @returns {void}
 */
function renderEditControls() {
  dom.editToggle.hidden = !state.editMode;
  dom.addForm.hidden = !state.editMode && account === null;
  const selectedCategory = dom.addCategory.value || FALLBACK_CATEGORY_ID;
  renderCategoryOptions(dom.addCategory, state.catalogue.categories, state.uiLanguage, selectedCategory);
}

/**
 * Redraw the whole page (start-up, language change, import...).
 * @returns {void}
 */
function renderAll() {
  document.documentElement.lang = state.uiLanguage;
  applyStaticTranslations(document, t);
  dom.greeting.textContent = greetingText(translations[state.uiLanguage], account?.me.displayName);
  renderLanguageSwitcher(dom.uiLanguage, state.uiLanguage);
  renderVersionTag(dom.versionTag, versionTag(BUILD_INFO, location.hostname), t);
  renderTranslationFields(dom.addTranslations, state.uiLanguage);
  dom.addError.textContent = "";
  dom.groupToggle.checked = state.settings.groupByCategory;
  dom.output.shareButton.hidden = typeof navigator.share !== "function";
  // With an account, "Edit product list" replaces "Restore defaults".
  dom.restoreButton.hidden = account !== null;
  // The iPhone's installed app gets a copy of the login, not of the list.
  byId("install-note-account").hidden = account === null;
  byId("install-note-guest").hidden = account !== null;
  account?.renderCard();
  renderEditControls();
  renderChecklistKeepingFocus();
  renderShoppingList();
}

// Toast messages -------------------------------------------------------------

/** @type {number | undefined} */
let toastTimer;

/** @type {(() => void) | null} */
let pendingUndo = null;

/**
 * Show a short message at the bottom of the screen, optionally with "Undo".
 * @param {string} message - Text to show.
 * @param {UndoAction} [undo] - Undo action, if the change can be undone.
 * @returns {void}
 */
function showToast(message, undo) {
  window.clearTimeout(toastTimer);
  pendingUndo = undo?.onUndo ?? null;
  dom.toastMessage.textContent = message;
  dom.toastUndo.textContent = undo?.label ?? t("common.undo");
  dom.toastUndo.hidden = pendingUndo === null;
  dom.toast.classList.add("visible");
  toastTimer = window.setTimeout(hideToast, TOAST_DURATION_MS);
}

/**
 * Hide the toast message and forget its undo action.
 * @returns {void}
 */
function hideToast() {
  dom.toast.classList.remove("visible");
  pendingUndo = null;
}

// Checklist actions ----------------------------------------------------------

/**
 * Tick a product, or untick one line of the list: the product, or one of
 * its kinds. Unticking forgets its quantity, variant and comment.
 * @param {string} key - Line key (the product id when ticking).
 * @param {boolean} isTicked - New ticked state.
 * @returns {void}
 */
function toggleProduct(key, isTicked) {
  const productId = productIdOfLine(key);
  const item = isTicked ? { ...NEW_TICKED_ITEM } : null;
  const openCommentId = state.openCommentId === key ? null : state.openCommentId;
  const ticked = setTickedItem(state.ticked, key, item);
  const isGone = !tickedProductIds(ticked).has(productId);
  const openOptionsIds = isGone ? state.openOptionsIds.filter((id) => id !== productId) : state.openOptionsIds;
  // An unticked product stays on screen until the next search or category
  // change, so a slip of the finger can be put right where it happened.
  const keepShownIds = isTicked ? state.keepShownIds : [...state.keepShownIds, productId];
  updateState({ ticked, openCommentId, openOptionsIds, keepShownIds });
  account?.itemChanged(key, item);
  renderChecklistKeepingFocus();
  renderShoppingList();
}

/**
 * Open a category (show all its products) or close it (only the ticked
 * ones). Products kept on screen after an untick go back to hidden.
 * @param {string} categoryId - Category id.
 * @returns {void}
 */
function toggleCategory(categoryId) {
  if (state.search.trim() !== "" || state.editMode) {
    // Everything is shown already: there is nothing to open or close.
    return;
  }
  const isOpen = state.openCategoryIds.includes(categoryId);
  const openCategoryIds = isOpen
    ? state.openCategoryIds.filter((id) => id !== categoryId)
    : [...state.openCategoryIds, categoryId];
  state = { ...state, openCategoryIds, keepShownIds: [] };
  renderChecklistKeepingFocus();
}

/**
 * Close every open category.
 * @returns {void}
 */
function closeAllCategories() {
  state = { ...state, openCategoryIds: [], keepShownIds: [] };
  renderChecklistKeepingFocus();
}

/**
 * Show the comment field of a list line and put the cursor in it.
 * @param {string} key - Line key.
 * @returns {void}
 */
function openComment(key) {
  state = { ...state, openCommentId: key };
  renderChecklistKeepingFocus();
  const selector = `[data-action="comment"][data-line-key="${CSS.escape(key)}"]`;
  /** @type {HTMLInputElement | null} */ (dom.checklist.querySelector(selector))?.focus();
}

/**
 * Show or hide the "More options" (variant picker) of a ticked product.
 * Only remembered for this visit: the chosen variants are saved.
 * @param {string} productId - Product id.
 * @returns {void}
 */
function toggleOptions(productId) {
  const isOpen = state.openOptionsIds.includes(productId);
  const openOptionsIds = isOpen
    ? state.openOptionsIds.filter((id) => id !== productId)
    : [...state.openOptionsIds, productId];
  state = { ...state, openOptionsIds };
  renderChecklistKeepingFocus();
}

/**
 * Hide the comment field again if it was left empty (after pressing Enter).
 * Only done on Enter, not on blur: redrawing on blur would move rows while
 * the user is tapping another one, and the tap could land on the wrong row.
 * @param {string} key - Line key.
 * @returns {void}
 */
function closeCommentIfEmpty(key) {
  if (state.ticked[key]?.comment.trim() !== "") {
    return;
  }
  state = { ...state, openCommentId: null };
  renderChecklistKeepingFocus();
}

/**
 * Set the quantity of a list line (clamped to 1–99).
 * @param {string} key - Line key.
 * @param {unknown} quantity - New quantity, possibly typed text.
 * @returns {void}
 */
function setQuantity(key, quantity) {
  const item = state.ticked[key];
  if (!item) {
    return;
  }
  const newItem = { ...item, quantity: clampQuantity(quantity) };
  updateState({ ticked: setTickedItem(state.ticked, key, newItem) });
  account?.itemChanged(key, newItem);
  renderChecklistKeepingFocus();
  renderShoppingList();
}

/**
 * Tap a kind of a ticked product: add it to the list or take it off
 * (`toggleVariant` in shopping-list.js).
 * @param {string} productId - Product id.
 * @param {string} variantId - Kind tapped ("" for "Any type").
 * @returns {void}
 */
function tapVariant(productId, variantId) {
  const product = state.catalogue.products.find((candidate) => candidate.id === productId);
  if (!product) {
    return;
  }
  const before = state.ticked;
  updateState({ ticked: toggleVariant(before, product, variantId) });
  sendListDifferences(before, state.ticked);
  renderChecklistKeepingFocus();
  renderShoppingList();
}

/**
 * Set the comment of a list line. Only the list text is redrawn, so
 * the comment field keeps focus while typing.
 * @param {string} key - Line key.
 * @param {string} comment - New comment.
 * @returns {void}
 */
function setComment(key, comment) {
  const item = state.ticked[key];
  if (!item) {
    return;
  }
  const newItem = { ...item, comment: comment.slice(0, MAX_COMMENT_LENGTH) };
  updateState({ ticked: setTickedItem(state.ticked, key, newItem) });
  // Typing sends one change after a pause, not one per letter.
  account?.itemChanged(key, newItem, COMMENT_SEND_DELAY_MS);
  renderShoppingList();
}

/**
 * Put a ticked product on the list again, and open the comment of the new
 * line to say what is different about it.
 * @param {string} key - Line to repeat.
 * @returns {void}
 */
function repeatProduct(key) {
  if (!state.ticked[key]) {
    return;
  }
  const before = state.ticked;
  const result = addAnotherLine(before, key);
  updateState({ ticked: result.ticked });
  sendListDifferences(before, result.ticked);
  openComment(result.key);
  renderShoppingList();
}

/**
 * After a comment was typed: if another line of the product says the same,
 * make them one.
 * @param {string} key - Line edited.
 * @returns {void}
 */
function joinIfRepeated(key) {
  window.setTimeout(() => {
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    // Still typing somewhere in the list: wait for the next change.
    if (active?.dataset.action === "comment" && active.dataset.lineKey === key) {
      return;
    }
    const before = state.ticked;
    const ticked = joinRepeatedLine(before, key);
    if (ticked === before) {
      return;
    }
    updateState({ ticked });
    sendListDifferences(before, ticked);
    renderChecklistKeepingFocus();
    renderShoppingList();
  }, JOIN_LINES_DELAY_MS);
}

/**
 * Delete a product from the catalogue (and its list lines), with undo.
 * @param {string} productId - Product id.
 * @returns {void}
 */
function deleteProduct(productId) {
  const name = productName(productId);
  const removal = removeProduct(state.catalogue, productId);
  if (removal.removedProduct === null) {
    return;
  }
  const removedProduct = removal.removedProduct;
  const removedLines = linesOfProduct(state.ticked, removedProduct);
  updateState({
    catalogue: removal.catalogue,
    ticked: pruneTicked(state.ticked, removal.catalogue),
  });
  renderChecklistKeepingFocus();
  renderShoppingList();
  // With an account the product only leaves the household's checklist;
  // it stays in the shared catalogue (the server also drops its lines).
  account?.removeFromChecklist(productId).catch(() => {});

  showToast(t(account ? "edit.removed" : "edit.deleted", { name }), {
    onUndo: async () => {
      if (account) {
        await account.addToChecklist(productId);
      }
      updateState({
        catalogue: restoreProduct(state.catalogue, removedProduct, removal.removedIndex),
        ticked: { ...state.ticked, ...Object.fromEntries(removedLines) },
      });
      for (const [key, item] of removedLines) {
        account?.itemChanged(key, item);
      }
      renderChecklistKeepingFocus();
      renderShoppingList();
    },
  });
}

/**
 * Untick everything, with undo.
 * @returns {void}
 */
function clearTicks() {
  const previousTicked = state.ticked;
  updateState({ ticked: {}, openOptionsIds: [] });
  account?.listCleared();
  renderChecklistKeepingFocus();
  renderShoppingList();
  showToast(t("list.cleared"), {
    onUndo: () => {
      updateState({ ticked: pruneTicked(previousTicked, state.catalogue) });
      for (const [key, item] of Object.entries(state.ticked)) {
        account?.itemChanged(key, item);
      }
      renderChecklistKeepingFocus();
      renderShoppingList();
    },
  });
}

// Add-product form -----------------------------------------------------------

/**
 * Enter or leave edit mode (without an account). Entering scrolls up to the
 * add-product form, since the button is in the "Product list" card, which
 * on phones is below the checklist.
 * @param {boolean} isOn - True to enter edit mode.
 * @returns {void}
 */
function setEditMode(isOn) {
  state = { ...state, editMode: isOn };
  dom.addError.textContent = "";
  renderEditControls();
  renderChecklistKeepingFocus();
  if (isOn) {
    dom.addForm.scrollIntoView({ block: "start" });
    dom.addName.focus({ preventScroll: true });
  }
}

/**
 * Read the names typed in the add-product form.
 * @returns {import("./i18n.js").LocalizedName} Names per language.
 */
function readFormNames() {
  const formData = new FormData(dom.addForm);
  /** @type {import("./i18n.js").LocalizedName} */
  const names = { [state.uiLanguage]: String(formData.get("name") ?? "").trim() };
  for (const [field, value] of formData.entries()) {
    const language = field.startsWith("name-") ? field.slice("name-".length) : "";
    if (isSupportedLanguage(language) && String(value).trim() !== "") {
      names[language] = String(value).trim();
    }
  }
  return names;
}

/**
 * Validate the add-product form and add the product.
 * @param {SubmitEvent} event - Form submit event.
 * @returns {void}
 */
function handleAddProduct(event) {
  event.preventDefault();
  const names = readFormNames();
  const name = names[state.uiLanguage] ?? "";
  const categoryId = dom.addCategory.value;

  if (name === "") {
    dom.addError.textContent = t("edit.nameRequired");
    dom.addName.focus();
    return;
  }
  if (isDuplicateName(state.catalogue, categoryId, name, state.uiLanguage)) {
    dom.addError.textContent = t("edit.duplicate");
    dom.addName.focus();
    return;
  }

  if (account) {
    addAccountProduct(names, name, categoryId);
    return;
  }
  const product = createUserProduct({
    id: `user-${crypto.randomUUID()}`,
    categoryId,
    name: names,
    createdIn: state.uiLanguage,
  });
  updateState({ catalogue: addProduct(state.catalogue, product) });
  finishAddProduct(categoryId, t("edit.added", { name }));
}

/**
 * Add a product with an alpha account: the shared product when one has
 * that name, otherwise a suggestion only this household sees until the
 * admin reviews it.
 * @param {import("./i18n.js").LocalizedName} names - Names typed.
 * @param {string} name - Name in the interface language.
 * @param {string} categoryId - Category.
 * @returns {Promise<void>}
 */
async function addAccountProduct(names, name, categoryId) {
  if (!account) {
    return;
  }
  let result;
  try {
    result = await account.createProduct(names, categoryId, state.uiLanguage);
  } catch {
    dom.addError.textContent = t("errors.generic");
    return;
  }
  if (result === null) {
    dom.addError.textContent = t("edit.duplicate");
    dom.addName.focus();
    return;
  }
  const { product, existing } = result;
  if (!state.catalogue.products.some((candidate) => candidate.id === product.id)) {
    updateState({ catalogue: addProduct(state.catalogue, product) });
  }
  account.productAdded(product);
  const shownName = localizedName(product.name, state.uiLanguage, product.createdIn);
  finishAddProduct(categoryId, t(existing ? "edit.addedShared" : "edit.addedPrivate", { name: shownName }));
}

/**
 * Reset the add-product form after adding, ready for the next product.
 * @param {string} categoryId - Category to keep selected.
 * @param {string} message - Confirmation to show.
 * @returns {void}
 */
function finishAddProduct(categoryId, message) {
  dom.addForm.reset();
  dom.addCategory.value = categoryId;
  dom.addError.textContent = "";
  dom.addName.focus();
  renderChecklistKeepingFocus();
  showToast(message);
}

// Import, export and restore -------------------------------------------------

/**
 * Download the current catalogue as a JSON file.
 * @returns {void}
 */
function exportCatalogue() {
  const now = new Date();
  const json = JSON.stringify(toExportFile(state.catalogue, now), null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = exportFileName(now);
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Replace the catalogue and drop ticks of products that no longer exist.
 * @param {Catalogue} catalogue - New catalogue.
 * @returns {void}
 */
function replaceCatalogue(catalogue) {
  updateState({ catalogue, ticked: pruneTicked(state.ticked, catalogue) });
  renderAll();
}

/**
 * Ask Replace / Merge / Cancel in a dialog.
 * @param {number} productCount - Products in the imported file.
 * @returns {Promise<string>} "replace", "merge" or "cancel".
 */
function askImportMode(productCount) {
  dom.importQuestion.textContent = t("catalogue.importQuestion", { count: productCount });
  dom.importDialog.returnValue = "cancel";
  dom.importDialog.showModal();
  return new Promise((resolve) => {
    dom.importDialog.addEventListener("close", () => resolve(dom.importDialog.returnValue), {
      once: true,
    });
  });
}

/**
 * Read, validate and import a catalogue file chosen by the user.
 * @param {File} file - Selected file.
 * @returns {Promise<void>}
 */
async function importCatalogue(file) {
  if (file.size > MAX_IMPORT_BYTES) {
    showToast(t("catalogue.tooLarge"));
    return;
  }
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    showToast(t("catalogue.invalid"));
    return;
  }
  const result = validateCatalogue(data);
  if (!result.valid) {
    console.warn(`[llistacompra] Import rejected: ${result.reason}`);
    showToast(t("catalogue.invalid"));
    return;
  }

  const mode = await askImportMode(result.catalogue.products.length);
  if (account && (mode === "replace" || mode === "merge")) {
    // The server matches the file's products with the shared catalogue.
    const imported = await account.importCatalogue(result.catalogue, mode).catch(() => null);
    if (imported) {
      replaceCatalogue(imported.catalogue);
      showToast(t("catalogue.imported", { count: result.catalogue.products.length }));
    }
    return;
  }
  if (mode === "replace") {
    replaceCatalogue(result.catalogue);
  } else if (mode === "merge") {
    replaceCatalogue(mergeCatalogues(state.catalogue, result.catalogue));
  } else {
    return;
  }
  showToast(t("catalogue.imported", { count: result.catalogue.products.length }));
}

/**
 * Ask for confirmation, then replace the catalogue with the default one.
 * @returns {void}
 */
function confirmRestoreDefaults() {
  dom.restoreDialog.returnValue = "cancel";
  dom.restoreDialog.showModal();
  dom.restoreDialog.addEventListener(
    "close",
    async () => {
      if (dom.restoreDialog.returnValue !== "confirm") {
        return;
      }
      replaceCatalogue(await fetchDefaultCatalogue());
      showToast(t("catalogue.restored"));
    },
    { once: true },
  );
}

// Sharing --------------------------------------------------------------------

/**
 * Copy the list text to the clipboard, or select it so the user can copy
 * it by hand when the Clipboard API is not available.
 * @returns {Promise<void>}
 */
async function copyListText() {
  try {
    await navigator.clipboard.writeText(dom.output.textArea.value);
    showToast(t("list.copied"));
  } catch {
    dom.output.textArea.focus();
    dom.output.textArea.select();
    showToast(t("list.copyManual"));
  }
}

/**
 * Open the system share sheet with the list text (mostly on phones).
 * @returns {Promise<void>}
 */
async function shareListText() {
  try {
    await navigator.share({ text: dom.output.textArea.value });
  } catch {
    // The user closed the share sheet: nothing to do.
  }
}

// Event wiring ---------------------------------------------------------------

/**
 * Read the product, list line and action of the element an event came
 * from. Controls that are not of one line give the product id as the key.
 * @param {Event} event - DOM event.
 * @returns {{ element: HTMLElement, productId: string, key: string, action: string } | null}
 *   Target details, or null when the event is not from a product control.
 */
function productTarget(event) {
  const element = /** @type {HTMLElement} */ (event.target).closest("[data-action]");
  if (!(element instanceof HTMLElement) || !element.dataset.productId) {
    return null;
  }
  const { productId, lineKey, action } = element.dataset;
  return { element, productId, key: lineKey ?? productId, action: action ?? "" };
}

/**
 * Connect every control of the page to its action.
 * @returns {void}
 */
function wireEvents() {
  dom.uiLanguage.addEventListener("click", (event) => {
    const language = /** @type {HTMLElement} */ (event.target).closest("[data-language]")?.getAttribute("data-language");
    if (isSupportedLanguage(language) && language !== state.uiLanguage) {
      updateState({ uiLanguage: language });
      renderAll();
    }
  });

  dom.listLanguage.addEventListener("click", (event) => {
    const language = /** @type {HTMLElement} */ (event.target).closest("[data-language]")?.getAttribute("data-language");
    if (isSupportedLanguage(language)) {
      updateState({ listLanguage: language });
      renderShoppingList();
    }
  });

  dom.search.addEventListener("input", () => {
    state = { ...state, search: dom.search.value, keepShownIds: [] };
    renderChecklistKeepingFocus();
  });

  // One way in to change the products: with an account it opens "Choose
  // your products"; without, the checklist's edit mode (delete and add).
  dom.editList.addEventListener("click", () => {
    if (account) {
      account.openChooser();
      return;
    }
    setEditMode(true);
  });
  dom.editToggle.addEventListener("click", () => setEditMode(false));

  dom.addForm.addEventListener("submit", handleAddProduct);

  dom.checklist.addEventListener("change", (event) => {
    const target = productTarget(event);
    if (target?.action === "toggle") {
      toggleProduct(target.key, /** @type {HTMLInputElement} */ (target.element).checked);
    } else if (target?.action === "quantity") {
      setQuantity(target.key, /** @type {HTMLInputElement} */ (target.element).value);
    } else if (target?.action === "comment") {
      joinIfRepeated(target.key);
    }
  });

  dom.checklist.addEventListener("input", (event) => {
    const target = productTarget(event);
    if (target?.action === "comment") {
      setComment(target.key, /** @type {HTMLInputElement} */ (target.element).value);
    }
  });

  dom.checklist.addEventListener("keydown", (event) => {
    // Enter in a comment field closes the phone keyboard instead of nothing.
    const target = productTarget(event);
    if (target?.action === "comment" && event.key === "Enter") {
      target.element.blur();
      closeCommentIfEmpty(target.key);
    }
  });

  dom.closeCategories.addEventListener("click", closeAllCategories);

  dom.checklist.addEventListener("click", (event) => {
    const categoryButton = /** @type {HTMLElement} */ (event.target).closest('[data-action="open-category"]');
    if (categoryButton instanceof HTMLElement && categoryButton.dataset.categoryId) {
      toggleCategory(categoryButton.dataset.categoryId);
      return;
    }
    const target = productTarget(event);
    const quantity = target ? state.ticked[target.key]?.quantity ?? 1 : 1;
    if (target?.action === "increase") {
      setQuantity(target.key, quantity + 1);
    } else if (target?.action === "decrease") {
      setQuantity(target.key, quantity - 1);
    } else if (target?.action === "delete") {
      deleteProduct(target.productId);
    } else if (target?.action === "add-comment") {
      openComment(target.key);
    } else if (target?.action === "repeat") {
      repeatProduct(target.key);
    } else if (target?.action === "options") {
      toggleOptions(target.productId);
    } else if (target?.action === "variant") {
      tapVariant(target.productId, target.element.dataset.variantId ?? "");
    }
  });

  dom.groupToggle.addEventListener("change", () => {
    updateState({ settings: { ...state.settings, groupByCategory: dom.groupToggle.checked } });
    renderShoppingList();
  });

  dom.output.clearButton.addEventListener("click", clearTicks);
  dom.output.copyButton.addEventListener("click", copyListText);
  dom.output.shareButton.addEventListener("click", shareListText);
  dom.exportButton.addEventListener("click", exportCatalogue);
  dom.importButton.addEventListener("click", () => dom.importFile.click());
  dom.importFile.addEventListener("change", async () => {
    const file = dom.importFile.files?.[0];
    dom.importFile.value = ""; // Allow choosing the same file again later.
    if (file) {
      await importCatalogue(file);
    }
  });
  dom.restoreButton.addEventListener("click", confirmRestoreDefaults);
  if (isInstalledOnApple(navigator)) {
    // Scroll without changing the address: installed on an iPhone, a new
    // "#output" makes the system forget the microphone permission
    // (WebKit bug 215884).
    dom.output.jumpBar.addEventListener("click", (event) => {
      event.preventDefault();
      byId("output").scrollIntoView();
    });
  }
  dom.howtoOpen.addEventListener("click", () => dom.howtoDialog.showModal());
  wireSavedLists();

  dom.toastUndo.addEventListener("click", () => {
    const undo = pendingUndo;
    hideToast();
    undo?.();
  });
}

// Saved lists ----------------------------------------------------------------

/**
 * The saved lists: the household's with an account (fetched each time the
 * sheet opens, so a partner's changes show), otherwise this browser's.
 * @type {import("./saved-lists.js").SavedList[]}
 */
let savedLists = [];

/** Saved list whose name is being edited in the sheet. @type {string | null} */
let savedRenamingId = null;

/** True while a change is being sent, so a double tap does not repeat it. */
let savedBusy = false;

/**
 * Redraw the saved lists in the sheet.
 * @returns {void}
 */
function renderSaved() {
  renderSavedLists(dom.saved.list, dom.saved.none, {
    savedLists,
    renamingId: savedRenamingId,
    busy: savedBusy,
    productName,
    t,
  });
}

/**
 * Open the "Saved lists" sheet; with an account, fetch the latest lists.
 * @returns {Promise<void>}
 */
async function openSavedLists() {
  savedRenamingId = null;
  dom.saved.error.textContent = "";
  dom.saved.status.textContent = "";
  renderSaved();
  dom.saved.dialog.showModal();
  if (account) {
    await runSavedChange(async () => {
      const { body } = await apiRequest("GET", "saved-lists");
      savedLists = body.savedLists;
    });
  }
}

/**
 * Run a change to the saved lists, turning API errors into a message in
 * the sheet. Keeps the buttons off while it runs.
 * @param {() => Promise<void> | void} change - The change.
 * @returns {Promise<boolean>} True when it worked.
 */
async function runSavedChange(change) {
  savedBusy = true;
  dom.saved.error.textContent = "";
  dom.saved.status.textContent = "";
  renderSaved();
  try {
    await change();
    if (!account) {
      saveStoredSavedLists(savedLists);
    }
    return true;
  } catch (error) {
    dom.saved.error.textContent = savedErrorText(error);
    return false;
  } finally {
    savedBusy = false;
    renderSaved();
  }
}

/**
 * Words for a failed saved-list change.
 * @param {unknown} error - What was thrown.
 * @returns {string} Message for the person.
 */
function savedErrorText(error) {
  if (error instanceof NetworkError) {
    return t("saved.offline");
  }
  if (error instanceof ApiError && error.code === "too_many") {
    return t("saved.tooMany", { count: MAX_SAVED_LISTS });
  }
  if (error instanceof ApiError && error.code === "name_taken") {
    return t("saved.nameTaken");
  }
  if (error instanceof Error && error.message.startsWith("saved.")) {
    return t(error.message, { count: MAX_SAVED_LISTS });
  }
  console.warn("[llistacompra] Saved list change failed", error);
  return t("errors.generic");
}

/**
 * A new id for a saved list kept in this browser.
 * @returns {string} Id.
 */
function newSavedListId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Find a saved list by id.
 * @param {string} id - Saved list id.
 * @returns {import("./saved-lists.js").SavedList | null} The list.
 */
function findSaved(id) {
  return savedLists.find((list) => list.id === id) ?? null;
}

/**
 * "Save current list": keep what is ticked under the typed name. A name
 * that exists updates that list.
 * @param {string} rawName - Typed name.
 * @returns {Promise<void>}
 */
async function saveCurrentList(rawName) {
  const name = cleanSavedListName(rawName);
  if (Object.keys(state.ticked).length === 0) {
    dom.saved.error.textContent = t("saved.emptyCurrent");
    return;
  }
  if (name === "") {
    dom.saved.error.textContent = t("saved.nameRequired");
    dom.saved.name.focus();
    return;
  }
  let replaced = false;
  const ok = await runSavedChange(async () => {
    if (account) {
      const { body } = await apiRequest("POST", "saved-lists", { name, items: state.ticked });
      savedLists = body.savedLists;
      replaced = body.replaced;
      return;
    }
    const result = saveList(savedLists, { id: newSavedListId(), name, items: state.ticked, now: new Date().toISOString() });
    if (!result.saved) {
      throw new Error("saved.tooMany");
    }
    savedLists = result.savedLists;
    replaced = result.replaced;
  });
  if (ok) {
    dom.saved.name.value = "";
    dom.saved.status.textContent = t(replaced ? "saved.updated" : "saved.saved", { name });
  }
}

/**
 * Send the differences between two versions of the current list to the
 * account, one item at a time like ticking by hand. Per-item writes (not
 * "empty the list") keep working when the phone's clock is behind the
 * server's.
 * @param {import("./shopping-list.js").TickedItems} before - Old list.
 * @param {import("./shopping-list.js").TickedItems} after - New list.
 * @returns {void}
 */
function sendListDifferences(before, after) {
  if (!account) {
    return;
  }
  for (const [key, item] of listDifferences(before, after)) {
    account.itemChanged(key, item);
  }
}

/**
 * Put a saved list on the current list ("Add to my list" or "Replace my
 * list"), with undo. With an account, products that left the checklist
 * join it again first: they are the household's own choice.
 * @param {string} id - Saved list id.
 * @param {import("./saved-lists.js").LoadMode} mode - "add" or "replace".
 * @returns {Promise<void>}
 */
async function loadSaved(id, mode) {
  const saved = findSaved(id);
  if (!saved) {
    return;
  }
  let { catalogue } = state;
  const known = new Set(catalogue.products.map((product) => product.id));
  if (account) {
    const missing = [...tickedProductIds(saved.items)].filter((productId) => !known.has(productId));
    const ok = await runSavedChange(async () => {
      for (const productId of missing) {
        try {
          const { body } = await apiRequest("POST", `checklist/${encodeURIComponent(productId)}`);
          catalogue = addProduct(catalogue, body.product);
          known.add(productId);
        } catch (error) {
          // A product that no longer exists is skipped and counted.
          if (!(error instanceof ApiError && error.status === 404)) {
            throw error;
          }
        }
      }
    });
    if (!ok) {
      return;
    }
  }
  const before = state.ticked;
  const result = loadSavedList(before, saved, mode, known);
  updateState({ catalogue, ticked: result.ticked, openOptionsIds: [] });
  sendListDifferences(before, result.ticked);
  dom.saved.dialog.close();
  renderChecklistKeepingFocus();
  renderShoppingList();

  const parts = [
    result.already.length > 0
      ? t("saved.loadedAlready", { added: result.added.length, already: result.already.length })
      : t("saved.loaded", { added: result.added.length }),
  ];
  if (result.missing.length > 0) {
    parts.push(t("saved.loadedMissing", { count: result.missing.length }));
  }
  showToast(parts.join(". "), {
    onUndo: () => {
      const current = state.ticked;
      const restored = pruneTicked(before, state.catalogue);
      updateState({ ticked: restored });
      sendListDifferences(current, restored);
      renderChecklistKeepingFocus();
      renderShoppingList();
    },
  });
}

/**
 * "Update from current list": the saved list takes what is ticked now.
 * @param {string} id - Saved list id.
 * @returns {Promise<void>}
 */
async function updateSavedFromCurrent(id) {
  const saved = findSaved(id);
  if (!saved) {
    return;
  }
  if (Object.keys(state.ticked).length === 0) {
    dom.saved.error.textContent = t("saved.emptyCurrent");
    return;
  }
  const ok = await runSavedChange(async () => {
    if (account) {
      const { body } = await apiRequest("PATCH", `saved-lists/${encodeURIComponent(id)}`, { items: state.ticked });
      savedLists = body.savedLists;
      return;
    }
    savedLists = updateSavedListItems(savedLists, id, state.ticked, new Date().toISOString());
  });
  if (ok) {
    dom.saved.status.textContent = t("saved.updated", { name: saved.name });
  }
}

/**
 * Save the name typed in a saved list's rename field.
 * @param {string} id - Saved list id.
 * @returns {Promise<void>}
 */
async function renameSaved(id) {
  const input = /** @type {HTMLInputElement | null} */ (
    dom.saved.list.querySelector(`[data-action="saved-rename-input"][data-saved-id="${CSS.escape(id)}"]`)
  );
  const name = cleanSavedListName(input?.value);
  if (name === "") {
    dom.saved.error.textContent = t("saved.nameRequired");
    return;
  }
  const ok = await runSavedChange(async () => {
    if (account) {
      const { body } = await apiRequest("PATCH", `saved-lists/${encodeURIComponent(id)}`, { name });
      savedLists = body.savedLists;
      return;
    }
    const renamed = renameSavedList(savedLists, id, name, new Date().toISOString());
    if (renamed === savedLists) {
      throw new Error("saved.nameTaken");
    }
    savedLists = renamed;
  });
  if (ok) {
    savedRenamingId = null;
    renderSaved();
    dom.saved.status.textContent = t("saved.renamed", { name });
  }
}

/**
 * Delete a saved list, after asking. (An "Undo" toast would sit under the
 * open sheet, out of reach.)
 * @param {string} id - Saved list id.
 * @returns {Promise<void>}
 */
async function deleteSaved(id) {
  const saved = findSaved(id);
  if (!saved || !(await confirmDialog(t("saved.deleteConfirm", { name: saved.name }), t("saved.delete"), t("common.cancel")))) {
    return;
  }
  const ok = await runSavedChange(async () => {
    if (account) {
      const { body } = await apiRequest("DELETE", `saved-lists/${encodeURIComponent(id)}`);
      savedLists = body.savedLists;
      return;
    }
    savedLists = removeSavedList(savedLists, id).savedLists;
  });
  if (ok) {
    dom.saved.status.textContent = t("saved.deleted", { name: saved.name });
  }
}

/**
 * Connect the controls of the "Saved lists" sheet.
 * @returns {void}
 */
function wireSavedLists() {
  dom.saved.open.addEventListener("click", () => {
    openSavedLists();
  });
  dom.saved.form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveCurrentList(dom.saved.name.value);
  });
  dom.saved.list.addEventListener("click", (event) => {
    const element = /** @type {HTMLElement} */ (event.target).closest("button[data-saved-id]");
    if (!(element instanceof HTMLElement) || savedBusy) {
      return;
    }
    const id = element.dataset.savedId ?? "";
    const action = element.dataset.action;
    if (action === "saved-add") {
      loadSaved(id, "add");
    } else if (action === "saved-replace") {
      loadSaved(id, "replace");
    } else if (action === "saved-update") {
      updateSavedFromCurrent(id);
    } else if (action === "saved-rename") {
      savedRenamingId = id;
      renderSaved();
      /** @type {HTMLInputElement | null} */ (dom.saved.list.querySelector(".saved-rename-input"))?.focus();
    } else if (action === "saved-rename-save") {
      renameSaved(id);
    } else if (action === "saved-delete") {
      deleteSaved(id);
    }
  });
  dom.saved.list.addEventListener("keydown", (event) => {
    const input = /** @type {HTMLElement} */ (event.target);
    if (event.key === "Enter" && input.dataset.action === "saved-rename-input") {
      event.preventDefault();
      renameSaved(input.dataset.savedId ?? "");
    }
  });
}

// Start-up -------------------------------------------------------------------

/**
 * Load translations and data, build the initial state and draw the page.
 * @returns {Promise<void>}
 */
async function start() {
  translations = await loadTranslations();
  const stored = loadStoredState();
  const browserLanguages = navigator.languages?.length ? navigator.languages : [navigator.language];
  const fallbackLanguage = stored.uiLanguage ?? detectLanguage(browserLanguages);

  // iOS Safari only applies :active (press feedback) when the page listens
  // to touchstart; an empty passive listener is the standard switch.
  document.addEventListener("touchstart", () => {}, { passive: true });

  // A personal or sharing link opened while the app is already open only
  // changes the hash; start again so it is handled like a fresh visit.
  window.addEventListener("hashchange", () => {
    const { key, linkCode, invite } = readHashParams(location.hash);
    if (key || linkCode || invite) {
      location.reload();
    }
  });

  // On the alpha address: log in from a personal link, or show the welcome
  // screen. On GitHub Pages this answers "guest" without any request.
  const alpha = await prepareAlpha();
  const { mode } = alpha.status;
  if (mode === "welcome" && (!prefersGuest() || alpha.loginError)) {
    renderWelcome(fallbackLanguage, alpha.loginError);
    return;
  }
  if (mode === "account" || mode === "offline") {
    const data = await loadAccount(alpha.status);
    if (data) {
      await startWithAccount(data, fallbackLanguage);
      return;
    }
  }
  await startAsGuest(stored, fallbackLanguage);
  if (mode === "welcome") {
    showGuestAccountCard(t);
  }
}

/**
 * Start without an account: everything is saved in this browser (the only
 * mode on GitHub Pages).
 * @param {import("./state.js").StoredState} stored - Saved guest data.
 * @param {Language} fallbackLanguage - Language when none was saved.
 * @returns {Promise<void>}
 */
async function startAsGuest(stored, fallbackLanguage) {
  // The default file is only fetched on the first visit (or after a reset);
  // afterwards the saved catalogue is the source of truth (SPEC.md, 7.2).
  const catalogue = stored.catalogue
    ? await upgradeSavedCatalogue(stored.catalogue, stored.catalogueVersion)
    : await fetchDefaultCatalogue();

  state = {
    catalogue,
    ticked: pruneTicked(stored.ticked, catalogue),
    uiLanguage: fallbackLanguage,
    listLanguage: stored.listLanguage,
    settings: stored.settings,
    editMode: false,
    search: "",
    openCommentId: null,
    openOptionsIds: [],
    openCategoryIds: [],
    keepShownIds: [],
    firstCategoryIds: [],
  };
  saveState(state);
  savedLists = loadStoredSavedLists();
  showApp();
}

/**
 * Load the account's data from the server, or from this device when
 * offline.
 * @param {import("./api.js").BackendStatus} status - Start-up status.
 * @returns {Promise<import("./account.js").AccountData | null>} The data,
 *   or null when there is none to use.
 */
async function loadAccount(status) {
  if (status.mode === "account") {
    try {
      return await loadAccountData(status.me);
    } catch (error) {
      console.warn("[llistacompra] Account data not loaded, using this device's copy", error);
    }
  }
  return cachedAccountData();
}

/**
 * Start with an alpha account: the household's checklist and shared list,
 * and the person's own settings.
 * @param {import("./account.js").AccountData} data - Account data.
 * @param {Language} fallbackLanguage - Language when none was saved.
 * @returns {Promise<void>}
 */
async function startWithAccount(data, fallbackLanguage) {
  // Only with an account: there is a server to tell, and only the admin
  // reads the reports (docs/NEXT_STAGES_PLAN.md, stage 6).
  installErrorReporting(
    (report) => apiRequest("POST", "logs/client-error", report),
    versionText(BUILD_INFO, location.hostname),
  );
  const prefs = data.me.prefs ?? {};
  state = {
    catalogue: data.catalogue,
    ticked: pruneTicked(data.ticked, data.catalogue),
    uiLanguage: isSupportedLanguage(prefs.uiLanguage) ? prefs.uiLanguage : fallbackLanguage,
    listLanguage: isSupportedLanguage(prefs.listLanguage) ? prefs.listLanguage : null,
    settings: { groupByCategory: prefs.groupByCategory ?? true },
    editMode: false,
    search: "",
    openCommentId: null,
    openOptionsIds: [],
    openCategoryIds: [],
    keepShownIds: [],
    firstCategoryIds: [],
  };
  account = new AccountSession(data, {
    getState: () => state,
    applyRemote: (changes) => {
      updateState(changes);
      renderAll();
    },
    showTicked: () => {
      dom.search.value = "";
      state = { ...state, search: "", openCategoryIds: [], keepShownIds: [] };
      renderChecklistKeepingFocus();
    },
    t,
    showToast,
  });
  account.persist(state);
  showApp();
  await account.start();
}

/**
 * Wire the controls and show the app.
 * @returns {void}
 */
function showApp() {
  wireEvents();
  renderAll();
  dom.app.hidden = false;
  hideJumpBarWhileListIsVisible();
}

/**
 * Show the alpha's welcome screen, in the saved or browser language, with
 * a working language switcher.
 * @param {Language} language - Interface language.
 * @param {string | null} error - Message id of a login error.
 * @returns {void}
 */
function renderWelcome(language, error) {
  const lookup = (/** @type {string} */ key) => translate(translations[language], key);
  document.documentElement.lang = language;
  applyStaticTranslations(document, lookup);
  renderLanguageSwitcher(dom.uiLanguage, language);
  renderVersionTag(dom.versionTag, versionTag(BUILD_INFO, location.hostname), lookup);
  dom.uiLanguage.onclick = (event) => {
    const chosen = /** @type {HTMLElement} */ (event.target).closest("[data-language]")?.getAttribute("data-language");
    if (isSupportedLanguage(chosen)) {
      renderWelcome(chosen, error);
    }
  };
  showWelcome({
    error,
    t: lookup,
    onGuest: async () => {
      dom.uiLanguage.onclick = null;
      await startAsGuest(loadStoredState(), language);
      showGuestAccountCard(t);
    },
  });
}

/**
 * Upgrade a catalogue saved by an older version of the app with what the
 * new default catalogue added (e.g. product variants). If the default file
 * cannot be loaded, the saved catalogue is used as it is.
 * @param {Catalogue} saved - Saved catalogue.
 * @param {number} sourceVersion - Format it was saved in.
 * @returns {Promise<Catalogue>} Up-to-date catalogue.
 */
async function upgradeSavedCatalogue(saved, sourceVersion) {
  if (sourceVersion >= SCHEMA_VERSION) {
    return saved;
  }
  try {
    return upgradeCatalogue(saved, sourceVersion, await fetchDefaultCatalogue());
  } catch (error) {
    console.warn("[llistacompra] Could not upgrade the saved catalogue", error);
    return saved;
  }
}

/**
 * Hide the mobile "See your list" bar while the list itself is on screen,
 * so the bar does not cover the buttons it points to.
 * @returns {void}
 */
function hideJumpBarWhileListIsVisible() {
  const outputCard = byId("output");
  const observer = new IntersectionObserver(([entry]) => {
    dom.output.jumpBar.classList.toggle("is-dismissed", entry.isIntersecting);
  });
  observer.observe(outputCard);
}

setUpInstall(byId("install-card"), byId("install-button"), byId("install-dialog"));
start().catch((error) => {
  console.error("[llistacompra] Start-up failed", error);
  dom.loadError.hidden = false;
});
