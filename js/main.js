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
  renderTranslationFields,
} from "./render.js";
import {
  buildShoppingListText,
  clampQuantity,
  MAX_COMMENT_LENGTH,
  NEW_TICKED_ITEM,
  pruneTicked,
  setTickedItem,
} from "./shopping-list.js";
import {
  fetchDefaultCatalogue,
  loadGuestName,
  loadStoredState,
  normalizeGuestName,
  prefersGuest,
  saveGuestName,
  saveState,
} from "./state.js";
import { readHashParams } from "./api.js";
import {
  AccountSession,
  cachedAccountData,
  COMMENT_SEND_DELAY_MS,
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
  guestNameChange: byId("guest-name-change"),
  guestName: {
    section: byId("guest-name"),
    form: /** @type {HTMLFormElement} */ (byId("guest-name-form")),
    input: /** @type {HTMLInputElement} */ (byId("guest-name-input")),
    error: byId("guest-name-error"),
    cancel: byId("guest-name-cancel"),
  },
  uiLanguage: byId("ui-language"),
  search: /** @type {HTMLInputElement} */ (byId("search")),
  editToggle: /** @type {HTMLButtonElement} */ (byId("edit-toggle")),
  addForm: /** @type {HTMLFormElement} */ (byId("add-form")),
  addName: /** @type {HTMLInputElement} */ (byId("add-name")),
  addCategory: /** @type {HTMLSelectElement} */ (byId("add-category")),
  addTranslations: byId("add-translations"),
  addError: byId("add-error"),
  checklist: byId("checklist"),
  foldAll: /** @type {HTMLButtonElement} */ (byId("fold-all")),
  listLanguage: byId("list-language"),
  groupToggle: /** @type {HTMLInputElement} */ (byId("group-toggle")),
  importFile: /** @type {HTMLInputElement} */ (byId("import-file")),
  importButton: byId("import-button"),
  exportButton: byId("export-button"),
  restoreButton: byId("restore-button"),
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
 * Name of the person in guest mode, saved on this device ("" until they
 * give one). Accounts use their display name instead.
 * @type {string}
 */
let guestName = "";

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
  const groups = groupProducts(state.catalogue, state.uiLanguage, state.search);

  renderChecklist(dom.checklist, {
    groups,
    ticked: state.ticked,
    language: state.uiLanguage,
    editMode: state.editMode,
    openCommentId: state.openCommentId,
    openOptionsIds: new Set(state.openOptionsIds),
    foldedCategoryIds: new Set(state.foldedCategoryIds),
    isSearching,
    t,
    deleteLabelKey: account ? "edit.remove" : "edit.delete",
    tickedBy: account?.tickedByOthers() ?? {},
  });
  renderFoldAllButton(groups, isSearching);

  if (focusedSelector && active && !dom.checklist.contains(active)) {
    /** @type {HTMLElement | null} */ (dom.checklist.querySelector(focusedSelector))?.focus();
  }
}

/**
 * Build a CSS selector that finds the same control after a redraw, from
 * its `data-action` and its product or category id.
 * @param {HTMLElement} element - A checklist control.
 * @returns {string | null} Selector, or null when the element is not one.
 */
function controlSelector(element) {
  const { action, productId, categoryId } = element.dataset;
  if (!action) {
    return null;
  }
  if (productId) {
    return `[data-action="${action}"][data-product-id="${CSS.escape(productId)}"]`;
  }
  if (categoryId) {
    return `[data-action="${action}"][data-category-id="${CSS.escape(categoryId)}"]`;
  }
  return null;
}

/**
 * Show "Fold all" while any category is open, "Show all" when all are
 * folded. Hidden while searching, since search unfolds everything.
 * @param {import("./catalogue.js").CategoryGroup[]} groups - Shown categories.
 * @param {boolean} isSearching - A search is active.
 * @returns {void}
 */
function renderFoldAllButton(groups, isSearching) {
  const folded = new Set(state.foldedCategoryIds);
  const allFolded = groups.every((group) => folded.has(group.category.id));
  dom.foldAll.hidden = isSearching || groups.length === 0;
  dom.foldAll.textContent = t(allFolded ? "checklist.unfoldAll" : "checklist.foldAll");
  dom.foldAll.dataset.mode = allFolded ? "unfold" : "fold";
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
 * Redraw the edit-mode toggle and the add-product form.
 * @returns {void}
 */
function renderEditControls() {
  dom.editToggle.textContent = t(state.editMode ? "edit.toggleOff" : "edit.toggleOn");
  dom.editToggle.setAttribute("aria-pressed", String(state.editMode));
  dom.addForm.hidden = !state.editMode;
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
  dom.greeting.textContent = greetingText(translations[state.uiLanguage], account ? account.me.displayName : guestName);
  dom.guestNameChange.hidden = account !== null || guestName === "";
  renderLanguageSwitcher(dom.uiLanguage, state.uiLanguage);
  renderTranslationFields(dom.addTranslations, state.uiLanguage);
  dom.addError.textContent = "";
  dom.groupToggle.checked = state.settings.groupByCategory;
  dom.output.shareButton.hidden = typeof navigator.share !== "function";
  // With an account, "Choose your products" replaces "Restore defaults".
  dom.restoreButton.hidden = account !== null;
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
 * Tick or untick a product. Unticking forgets its quantity, variant and
 * comment.
 * @param {string} productId - Product id.
 * @param {boolean} isTicked - New ticked state.
 * @returns {void}
 */
function toggleProduct(productId, isTicked) {
  const item = isTicked ? { ...NEW_TICKED_ITEM } : null;
  const openCommentId = state.openCommentId === productId ? null : state.openCommentId;
  const openOptionsIds = state.openOptionsIds.filter((id) => id !== productId);
  updateState({ ticked: setTickedItem(state.ticked, productId, item), openCommentId, openOptionsIds });
  account?.itemChanged(productId, item);
  renderChecklistKeepingFocus();
  renderShoppingList();
}

/**
 * Fold or unfold one category.
 * @param {string} categoryId - Category id.
 * @returns {void}
 */
function toggleCategory(categoryId) {
  const folded = new Set(state.foldedCategoryIds);
  if (folded.has(categoryId)) {
    folded.delete(categoryId);
  } else {
    folded.add(categoryId);
  }
  updateState({ foldedCategoryIds: [...folded] });
  renderChecklistKeepingFocus();
}

/**
 * Fold every category, or unfold them all when they are all folded.
 * @returns {void}
 */
function toggleAllCategories() {
  const foldEverything = dom.foldAll.dataset.mode === "fold";
  const foldedCategoryIds = foldEverything
    ? state.catalogue.categories.map((category) => category.id)
    : [];
  updateState({ foldedCategoryIds });
  renderChecklistKeepingFocus();
}

/**
 * Show the comment field of a ticked product and put the cursor in it.
 * @param {string} productId - Product id.
 * @returns {void}
 */
function openComment(productId) {
  state = { ...state, openCommentId: productId };
  renderChecklistKeepingFocus();
  const selector = `[data-action="comment"][data-product-id="${CSS.escape(productId)}"]`;
  /** @type {HTMLInputElement | null} */ (dom.checklist.querySelector(selector))?.focus();
}

/**
 * Show or hide the "More options" (variant picker) of a ticked product.
 * Only remembered for this visit: the chosen variant itself is saved.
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
 * @param {string} productId - Product id.
 * @returns {void}
 */
function closeCommentIfEmpty(productId) {
  if (state.ticked[productId]?.comment.trim() !== "") {
    return;
  }
  state = { ...state, openCommentId: null };
  renderChecklistKeepingFocus();
}

/**
 * Set the quantity of a ticked product (clamped to 1–99).
 * @param {string} productId - Product id.
 * @param {unknown} quantity - New quantity, possibly typed text.
 * @returns {void}
 */
function setQuantity(productId, quantity) {
  const item = state.ticked[productId];
  if (!item) {
    return;
  }
  const newItem = { ...item, quantity: clampQuantity(quantity) };
  updateState({ ticked: setTickedItem(state.ticked, productId, newItem) });
  account?.itemChanged(productId, newItem);
  renderChecklistKeepingFocus();
  renderShoppingList();
}

/**
 * Set the variant of a ticked product ("" for "any type").
 * @param {string} productId - Product id.
 * @param {string} variantId - Chosen variant id.
 * @returns {void}
 */
function setVariant(productId, variantId) {
  const item = state.ticked[productId];
  if (!item) {
    return;
  }
  const newItem = { ...item, variantId };
  updateState({ ticked: setTickedItem(state.ticked, productId, newItem) });
  account?.itemChanged(productId, newItem);
  renderChecklistKeepingFocus();
  renderShoppingList();
}

/**
 * Set the comment of a ticked product. Only the list text is redrawn, so
 * the comment field keeps focus while typing.
 * @param {string} productId - Product id.
 * @param {string} comment - New comment.
 * @returns {void}
 */
function setComment(productId, comment) {
  const item = state.ticked[productId];
  if (!item) {
    return;
  }
  const newItem = { ...item, comment: comment.slice(0, MAX_COMMENT_LENGTH) };
  updateState({ ticked: setTickedItem(state.ticked, productId, newItem) });
  // Typing sends one change after a pause, not one per letter.
  account?.itemChanged(productId, newItem, COMMENT_SEND_DELAY_MS);
  renderShoppingList();
}

/**
 * Delete a product from the catalogue (and its tick), with undo.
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
  const removedTick = state.ticked[productId] ?? null;
  updateState({
    catalogue: removal.catalogue,
    ticked: setTickedItem(state.ticked, productId, null),
  });
  renderChecklistKeepingFocus();
  renderShoppingList();
  // With an account the product only leaves the household's checklist;
  // it stays in the shared catalogue (the server also drops its tick).
  account?.removeFromChecklist(productId).catch(() => {});

  showToast(t(account ? "edit.removed" : "edit.deleted", { name }), {
    onUndo: async () => {
      if (account) {
        await account.addToChecklist(productId);
      }
      updateState({
        catalogue: restoreProduct(state.catalogue, removedProduct, removal.removedIndex),
        ticked: removedTick ? setTickedItem(state.ticked, productId, removedTick) : state.ticked,
      });
      if (removedTick) {
        account?.itemChanged(productId, removedTick);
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
      for (const [productId, item] of Object.entries(state.ticked)) {
        account?.itemChanged(productId, item);
      }
      renderChecklistKeepingFocus();
      renderShoppingList();
    },
  });
}

// Add-product form -----------------------------------------------------------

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
 * Read the product id and action of the element an event came from.
 * @param {Event} event - DOM event.
 * @returns {{ element: HTMLElement, productId: string, action: string } | null}
 *   Target details, or null when the event is not from a product control.
 */
function productTarget(event) {
  const element = /** @type {HTMLElement} */ (event.target).closest("[data-action]");
  if (!(element instanceof HTMLElement) || !element.dataset.productId) {
    return null;
  }
  return { element, productId: element.dataset.productId, action: element.dataset.action ?? "" };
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
    state = { ...state, search: dom.search.value };
    renderChecklistKeepingFocus();
  });

  dom.editToggle.addEventListener("click", () => {
    state = { ...state, editMode: !state.editMode };
    dom.addError.textContent = "";
    renderEditControls();
    renderChecklistKeepingFocus();
    if (state.editMode) {
      dom.addName.focus();
    }
  });

  dom.addForm.addEventListener("submit", handleAddProduct);

  dom.checklist.addEventListener("change", (event) => {
    const target = productTarget(event);
    if (target?.action === "toggle") {
      toggleProduct(target.productId, /** @type {HTMLInputElement} */ (target.element).checked);
    } else if (target?.action === "quantity") {
      setQuantity(target.productId, /** @type {HTMLInputElement} */ (target.element).value);
    } else if (target?.action === "variant") {
      setVariant(target.productId, /** @type {HTMLSelectElement} */ (target.element).value);
    }
  });

  dom.checklist.addEventListener("input", (event) => {
    const target = productTarget(event);
    if (target?.action === "comment") {
      setComment(target.productId, /** @type {HTMLInputElement} */ (target.element).value);
    }
  });

  dom.checklist.addEventListener("keydown", (event) => {
    // Enter in a comment field closes the phone keyboard instead of nothing.
    const target = productTarget(event);
    if (target?.action === "comment" && event.key === "Enter") {
      target.element.blur();
      closeCommentIfEmpty(target.productId);
    }
  });

  dom.foldAll.addEventListener("click", toggleAllCategories);

  dom.checklist.addEventListener("click", (event) => {
    const foldButton = /** @type {HTMLElement} */ (event.target).closest('[data-action="fold"]');
    if (foldButton instanceof HTMLElement && foldButton.dataset.categoryId) {
      toggleCategory(foldButton.dataset.categoryId);
      return;
    }
    const target = productTarget(event);
    const quantity = target ? state.ticked[target.productId]?.quantity ?? 1 : 1;
    if (target?.action === "increase") {
      setQuantity(target.productId, quantity + 1);
    } else if (target?.action === "decrease") {
      setQuantity(target.productId, quantity - 1);
    } else if (target?.action === "delete") {
      deleteProduct(target.productId);
    } else if (target?.action === "add-comment") {
      openComment(target.productId);
    } else if (target?.action === "options") {
      toggleOptions(target.productId);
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

  dom.toastUndo.addEventListener("click", () => {
    const undo = pendingUndo;
    hideToast();
    undo?.();
  });
}

// Guest name -----------------------------------------------------------------

/**
 * Show the "What's your name?" form. On the first visit it replaces the
 * app until a name is given, so every guest has one; later it sits above
 * the app and can be cancelled.
 * @returns {void}
 */
function openGuestNameForm() {
  const isFirstTime = guestName === "";
  dom.guestName.input.value = guestName;
  dom.guestName.error.textContent = "";
  dom.guestName.cancel.hidden = isFirstTime;
  dom.app.hidden = isFirstTime;
  dom.guestName.section.hidden = false;
  dom.guestName.input.focus();
}

/**
 * Hide the name form and show the app.
 * @returns {void}
 */
function closeGuestNameForm() {
  dom.guestName.section.hidden = true;
  dom.app.hidden = false;
}

/**
 * Wire the name form and the "Change name" button.
 * @returns {void}
 */
function wireGuestName() {
  dom.guestName.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = normalizeGuestName(dom.guestName.input.value);
    if (name === "") {
      dom.guestName.error.textContent = t("guestName.required");
      dom.guestName.input.focus();
      return;
    }
    guestName = name;
    saveGuestName(name);
    closeGuestNameForm();
    renderAll();
  });
  dom.guestName.cancel.addEventListener("click", closeGuestNameForm);
  dom.guestNameChange.addEventListener("click", openGuestNameForm);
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
    const { key, linkCode } = readHashParams(location.hash);
    if (key || linkCode) {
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
    foldedCategoryIds: stored.foldedCategoryIds,
    editMode: false,
    search: "",
    openCommentId: null,
    openOptionsIds: [],
  };
  saveState(state);
  guestName = loadGuestName();
  wireGuestName();
  showApp();
  if (guestName === "") {
    openGuestNameForm();
  }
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
  const prefs = data.me.prefs ?? {};
  state = {
    catalogue: data.catalogue,
    ticked: pruneTicked(data.ticked, data.catalogue),
    uiLanguage: isSupportedLanguage(prefs.uiLanguage) ? prefs.uiLanguage : fallbackLanguage,
    listLanguage: isSupportedLanguage(prefs.listLanguage) ? prefs.listLanguage : null,
    settings: { groupByCategory: prefs.groupByCategory ?? true },
    foldedCategoryIds: Array.isArray(prefs.foldedCategories) ? prefs.foldedCategories : [],
    editMode: false,
    search: "",
    openCommentId: null,
    openOptionsIds: [],
  };
  account = new AccountSession(data, {
    getState: () => state,
    applyRemote: (changes) => {
      updateState(changes);
      renderAll();
    },
    t,
    showToast,
  });
  account.persist(state);
  showApp();
  await account.start(data.newProductCount);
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

start().catch((error) => {
  console.error("[llistacompra] Start-up failed", error);
  dom.loadError.hidden = false;
});
