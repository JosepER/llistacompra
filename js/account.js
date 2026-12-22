/**
 * Alpha accounts in the app (docs/ALPHA_BACKEND_PLAN.md, section 7): logging
 * in with a personal link, the welcome screen, loading the household's
 * checklist and list, sending changes, sharing the list, and the account
 * card. main.js owns the app state; this module talks to the API and tells
 * main.js what changed through the `AppHooks` it is given.
 *
 * On GitHub Pages none of this runs: `prepareAlpha` answers "guest" and the
 * app behaves exactly as without the alpha.
 * @module account
 */

import { ApiError, apiRequest, detectBackend, keyFromPastedLink, NetworkError, readHashParams } from "./api.js";
import { addProduct, findProductByName, leaveOutTagged, setCategoryChosen, toExportFile } from "./catalogue.js";
import { memberInitials } from "./household.js";
import { renderAccountCard, renderCategoryChooser, renderDevices, renderProductChooser } from "./render-account.js";
import { lineKey, productIdOfLine, sanitizeTicked, setTickedItem } from "./shopping-list.js";
import {
  clearAccountCache,
  hasGuestData,
  loadAccountCache,
  loadStoredState,
  markBringOffered,
  saveAccountCache,
  setPrefersGuest,
  wasBringOffered,
} from "./state.js";
import { ListSync } from "./sync.js";
import { VoiceInput } from "./voice-input.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./catalogue.js").Catalogue} Catalogue */
/** @typedef {import("./shopping-list.js").TickedItem} TickedItem */
/** @typedef {import("./shopping-list.js").TickedItems} TickedItems */
/** @typedef {import("./i18n.js").LocalizedName} LocalizedName */
/** @typedef {import("./api.js").BackendStatus} BackendStatus */
/** @typedef {import("./state.js").PersistedState} PersistedState */

/**
 * What the start-up found out.
 * @typedef {object} AlphaStart
 * @property {BackendStatus} status - How to run.
 * @property {string | null} loginError - Message id when a personal link
 *   did not work.
 */

/**
 * Account data the app needs to draw itself.
 * @typedef {object} AccountData
 * @property {any} me - Profile from `GET me`.
 * @property {Catalogue} catalogue - The household's checklist.
 * @property {TickedItems} ticked - Ticked items.
 * @property {Record<string, string>} tickedBy - User id of the last change
 *   of each ticked item.
 * @property {number} version - List version.
 * @property {number} newProductCount - Shared products to look at.
 */

/**
 * How the account talks back to main.js.
 * @typedef {object} AppHooks
 * @property {() => PersistedState} getState - Current state.
 * @property {(changes: Partial<PersistedState>) => void} applyRemote -
 *   Replace parts of the state with what came from the server and redraw.
 * @property {(key: string, params?: Record<string, string | number>) => string} t
 *   - Interface text lookup.
 * @property {(message: string, action?: { label?: string, onUndo: () => void }) => void} showToast
 *   - Show a short message.
 */

// Constants ------------------------------------------------------------------

const PENDING_LINK_KEY = "llistacompra.pendingLinkCode";
/** The personal link of an account just made from an invite, shown once
 * with the name question so the person can keep it. */
const NEW_PERSONAL_LINK_KEY = "llistacompra.newPersonalLink";
/** Wait this long after the last keystroke before sending a comment. */
export const COMMENT_SEND_DELAY_MS = 800;
const PREFS_SEND_DELAY_MS = 1000;

/** Tags whose products a diet leaves out in "Choose your products". */
const DIET_EXCLUDED_TAGS = Object.freeze({
  vegetarian: ["meat", "fish"],
  vegan: ["meat", "fish", "dairy", "eggs"],
});

// DOM ------------------------------------------------------------------------

/**
 * Get an element by id.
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

/**
 * Ask a yes/no question in the shared confirm dialog.
 * @param {string} message - Question.
 * @param {string} okLabel - Text of the "yes" button.
 * @param {string} [cancelLabel] - Text of the "no" button.
 * @returns {Promise<boolean>} True when confirmed.
 */
export function confirmDialog(message, okLabel, cancelLabel) {
  const dialog = /** @type {HTMLDialogElement} */ (byId("confirm-dialog"));
  byId("confirm-message").textContent = message;
  byId("confirm-ok").textContent = okLabel;
  if (cancelLabel) {
    byId("confirm-cancel").textContent = cancelLabel;
  }
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
  });
}

// Start-up -------------------------------------------------------------------

/**
 * Handle a personal link or sharing link in the address, then find out how
 * the app should run.
 * @returns {Promise<AlphaStart>} The mode, and a login error if any.
 */
export async function prepareAlpha() {
  const { key, linkCode, invite } = readHashParams(location.hash);
  if (key || linkCode || invite) {
    // Take the secret out of the address bar right away, so it does not
    // stay in the history or get copied by accident (plan, 6.1).
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (linkCode) {
    sessionStorage.setItem(PENDING_LINK_KEY, linkCode);
  }
  let loginError = null;
  if (key) {
    loginError = await logInWithKey(key);
  } else if (invite) {
    loginError = await acceptInvite(invite);
  }
  const status = await detectBackend(loadAccountCache() !== null);
  return { status, loginError };
}

/**
 * Log in with the key of a personal link.
 * @param {string} key - The key.
 * @returns {Promise<string | null>} Message id of the error, or null.
 */
async function logInWithKey(key) {
  try {
    await apiRequest("POST", "auth/key", { key });
    setPrefersGuest(false);
    return null;
  } catch (error) {
    return error instanceof ApiError && error.code === "bad_key" ? "welcome.badLink" : "errors.generic";
  }
}

/**
 * Open an invite link: the server makes a new guest account in the
 * inviter's household and logs this device in.
 * @param {string} code - Invite code.
 * @returns {Promise<string | null>} Message id of the error, or null.
 */
async function acceptInvite(code) {
  try {
    const { body } = await apiRequest("POST", "auth/invite", { code });
    sessionStorage.setItem(NEW_PERSONAL_LINK_KEY, body.link);
    setPrefersGuest(false);
    return null;
  } catch (error) {
    return error instanceof ApiError && error.status !== 429 ? "welcome.badInvite" : "errors.generic";
  }
}

/**
 * Show the welcome screen (alpha address, not logged in).
 * @param {object} options - Options.
 * @param {string | null} options.error - Message id to show, if any.
 * @param {(key: string) => string} options.t - Interface text lookup.
 * @param {() => void} options.onGuest - "Continue without account".
 * @returns {void}
 */
export function showWelcome({ error, t, onGuest }) {
  const welcome = byId("welcome");
  const form = /** @type {HTMLFormElement} */ (byId("welcome-form"));
  const input = /** @type {HTMLInputElement} */ (byId("welcome-link"));
  const errorElement = byId("welcome-error");
  errorElement.textContent = error ? t(error) : "";
  welcome.hidden = false;
  byId("app").hidden = true;

  form.onsubmit = async (event) => {
    event.preventDefault();
    const key = keyFromPastedLink(input.value);
    const loginError = key ? await logInWithKey(key) : "welcome.badLink";
    if (loginError) {
      errorElement.textContent = t(loginError);
      return;
    }
    location.reload();
  };
  byId("welcome-guest").onclick = () => {
    setPrefersGuest(true);
    welcome.hidden = true;
    onGuest();
  };
}

/**
 * Load the household's checklist and list.
 * @param {any} me - Profile from `GET me`.
 * @returns {Promise<AccountData>} The data.
 */
export async function loadAccountData(me) {
  const [catalogueResponse, listResponse] = await Promise.all([
    apiRequest("GET", "catalogue"),
    apiRequest("GET", "list"),
  ]);
  const { items, version } = listResponse.body;
  return {
    me,
    catalogue: catalogueResponse.body.catalogue,
    ticked: sanitizeTicked(items),
    tickedBy: Object.fromEntries(Object.entries(items).map(([id, item]) => [id, /** @type {any} */ (item).updatedBy])),
    version,
    newProductCount: catalogueResponse.body.newProductCount,
  };
}

/**
 * The account data saved on this device, for opening offline.
 * @returns {AccountData | null} Cached data, or null.
 */
export function cachedAccountData() {
  const cache = loadAccountCache();
  return cache ? { ...cache, newProductCount: 0 } : null;
}

// Account session ------------------------------------------------------------

/**
 * A logged-in person using the app: sends their changes and applies the
 * other members' changes.
 */
export class AccountSession {
  /**
   * @param {AccountData} data - Loaded account data.
   * @param {AppHooks} app - How to talk to main.js.
   */
  constructor(data, app) {
    this.me = data.me;
    this.app = app;
    /** @type {Record<string, string>} */
    this.tickedBy = data.tickedBy;
    this.lastPrefs = JSON.stringify(this.me.prefs);
    /** @type {number | undefined} */
    this.prefsTimer = undefined;
    /**
     * Set while "Edit product list" is open: adds a new product to it.
     * @type {((product: import("./catalogue.js").Product) => void) | null}
     */
    this.chooserAdded = null;
    this.sync = new ListSync(
      {
        onRemoteList: (list) => this.receiveList(list),
        onConnection: (isOnline) => {
          byId("account-offline").hidden = isOnline;
        },
        onLoggedOut: () => location.reload(),
      },
      data.version,
    );
  }

  // Lifecycle ----------------------------------------------------------------

  /**
   * Start syncing, wire the account controls, draw the card and handle a
   * pending sharing link or the "bring your data" offer.
   * @param {number} newProductCount - Shared products to look at.
   * @returns {Promise<void>}
   */
  async start(newProductCount) {
    this.sync.start();
    this.wireCard();
    this.renderCard();
    await this.askNameIfNeeded();
    if (await this.joinPendingHousehold()) {
      return;
    }
    if (await this.offerToBringDeviceData()) {
      return;
    }
    if (newProductCount > 0) {
      const { t } = this.app;
      this.app.showToast(t("account.newProducts", { count: newProductCount }), {
        label: t("account.haveALook"),
        onUndo: () => this.openChooser(),
      });
    }
  }

  /**
   * Fetch everything again (after joining or leaving a household...).
   * @returns {Promise<void>}
   */
  async refresh() {
    const { body: me } = await apiRequest("GET", "me");
    const data = await loadAccountData(me);
    this.me = me;
    this.tickedBy = data.tickedBy;
    this.sync.version = data.version;
    this.app.applyRemote({ catalogue: data.catalogue, ticked: data.ticked });
    this.renderCard();
  }

  // Saving -------------------------------------------------------------------

  /**
   * Save the state on the device and send changed preferences. Called by
   * main.js after every change.
   * @param {PersistedState} state - New state.
   * @returns {void}
   */
  persist(state) {
    saveAccountCache({
      userId: this.me.id,
      me: this.me,
      catalogue: state.catalogue,
      ticked: state.ticked,
      tickedBy: this.tickedBy,
      version: this.sync.version,
    });
    const prefs = {
      uiLanguage: state.uiLanguage,
      listLanguage: state.listLanguage,
      groupByCategory: state.settings.groupByCategory,
    };
    const serialized = JSON.stringify(prefs);
    if (serialized === this.lastPrefs) {
      return;
    }
    this.lastPrefs = serialized;
    this.me = { ...this.me, prefs };
    window.clearTimeout(this.prefsTimer);
    this.prefsTimer = window.setTimeout(() => {
      apiRequest("PATCH", "me", { prefs }).catch((error) => console.warn("[llistacompra] Prefs not saved", error));
    }, PREFS_SEND_DELAY_MS);
  }

  /**
   * Send a list line, or its removal.
   * @param {string} key - Line key (`lineKey` in shopping-list.js).
   * @param {TickedItem | null} item - New details, or null when unticked.
   * @param {number} [delayMs] - Wait before sending (to group typing).
   * @returns {void}
   */
  itemChanged(key, item, delayMs = 0) {
    const updatedAt = new Date().toISOString();
    if (item) {
      this.tickedBy = { ...this.tickedBy, [key]: this.me.id };
      this.sync.push({ op: "put", productId: key, item, updatedAt }, delayMs);
    } else {
      this.sync.push({ op: "delete", productId: key, updatedAt }, delayMs);
    }
  }

  /**
   * Send "empty the list".
   * @returns {void}
   */
  listCleared() {
    this.sync.push({ op: "clear", updatedAt: new Date().toISOString() });
  }

  /**
   * Apply a list from the server, keeping this device's changes that have
   * not been sent yet.
   * @param {import("./sync.js").RemoteList} list - List from the server.
   * @returns {void}
   */
  receiveList(list) {
    const state = this.app.getState();
    const pending = this.sync.pendingIds();
    const productIds = new Set(state.catalogue.products.map((product) => product.id));
    const remote = sanitizeTicked(list.items);
    /** @type {TickedItems} */
    const ticked = {};
    for (const [key, item] of Object.entries(remote)) {
      if (productIds.has(productIdOfLine(key)) && !pending.has(key)) {
        ticked[key] = item;
      }
    }
    for (const key of pending) {
      if (state.ticked[key]) {
        ticked[key] = state.ticked[key];
      }
    }
    this.tickedBy = {
      ...this.tickedBy,
      ...Object.fromEntries(Object.entries(list.items).map(([id, item]) => [id, item.updatedBy])),
    };
    if (JSON.stringify(ticked) !== JSON.stringify(state.ticked)) {
      this.app.applyRemote({ ticked });
    }
  }

  /**
   * Who else ticked each item, for the initials next to it. Only shown
   * when the list is shared.
   * @returns {Record<string, { initials: string, name: string }>} By line key.
   */
  tickedByOthers() {
    const members = this.me.household.members;
    if (members.length < 2) {
      return {};
    }
    const initials = memberInitials(members);
    /** @type {Record<string, { initials: string, name: string }>} */
    const result = {};
    for (const [key, userId] of Object.entries(this.tickedBy)) {
      const member = members.find((/** @type {any} */ candidate) => candidate.id === userId);
      if (member && userId !== this.me.id) {
        result[key] = { initials: initials[userId], name: member.displayName };
      }
    }
    return result;
  }

  // Checklist ----------------------------------------------------------------

  /**
   * Remove a product from the household's checklist.
   * @param {string} productId - Product id.
   * @returns {Promise<void>}
   */
  async removeFromChecklist(productId) {
    await this.call("DELETE", `checklist/${encodeURIComponent(productId)}`);
  }

  /**
   * Put a product back in the household's checklist (undo).
   * @param {string} productId - Product id.
   * @returns {Promise<void>}
   */
  async addToChecklist(productId) {
    await this.call("POST", `checklist/${encodeURIComponent(productId)}`);
  }

  /**
   * Add a product by name: the shared one when it exists, otherwise a new
   * suggestion only this household sees until it is reviewed.
   * @param {LocalizedName} name - Names typed.
   * @param {string} categoryId - Category.
   * @param {string} createdIn - Language typed in.
   * @returns {Promise<{ product: import("./catalogue.js").Product, existing: boolean } | null>}
   *   The product, or null when it is already in the checklist.
   */
  async createProduct(name, categoryId, createdIn) {
    try {
      const { body } = await apiRequest("POST", "products", { name, categoryId, createdIn });
      return body;
    } catch (error) {
      if (error instanceof ApiError && error.code === "duplicate") {
        return null;
      }
      throw error;
    }
  }

  /**
   * Make the voice suggestions the person confirmed: tick, change or untick
   * products. A product that is not in the checklist joins it first, the
   * same way "Edit product list" adds it: one from the central catalogue
   * is added to the checklist, a new one is created as a suggestion only
   * this household sees until it is reviewed.
   * @param {import("./voice.js").VoiceLine[]} lines - Lines to apply
   *   (`add`, `change`, `remove`, `new`; others are skipped).
   * @returns {Promise<number>} How many of the lines were applied.
   */
  async applyVoiceLines(lines) {
    const language = this.app.getState().uiLanguage;
    let { catalogue } = this.app.getState();
    const known = new Set(catalogue.products.map((product) => product.id));
    // Lines that go are applied before the ones that stay: changing the kind
    // of a line removes one key, which another change may be writing.
    /** @type {[string, null][]} */
    const removals = [];
    /** @type {[string, TickedItem][]} */
    const additions = [];
    let appliedCount = 0;
    // One at a time, in the order said: few lines, and a failure stops
    // before the list changes.
    for (const line of lines) {
      if (line.kind === "remove" && line.productId) {
        removals.push([lineKey(line.productId, line.item?.variantId ?? ""), null]);
        appliedCount += 1;
        continue;
      }
      if (!line.item) {
        continue;
      }
      let productId = line.productId ?? "";
      if (line.kind === "new") {
        const categoryId = line.categoryId || "other";
        const name = line.newName ?? "";
        const result = await this.createProduct({ [language]: name }, categoryId, language);
        // null: a product with that name is already in the checklist.
        const product = result?.product ?? findProductByName(catalogue.products, name);
        if (!product) {
          continue;
        }
        productId = product.id;
        if (!known.has(productId)) {
          catalogue = addProduct(catalogue, product);
          known.add(productId);
        }
      } else if (line.kind === "add" || line.kind === "change") {
        if (!known.has(productId)) {
          const { body } = await this.call("POST", `checklist/${encodeURIComponent(productId)}`);
          catalogue = addProduct(catalogue, body.product);
          known.add(productId);
        }
      } else {
        continue;
      }
      const { quantity, variantId, comment } = line.item;
      const key = lineKey(productId, variantId);
      const previousKey = line.previous ? lineKey(productId, line.previous.variantId) : key;
      if (previousKey !== key) {
        // Changing the kind moves the line to another key.
        removals.push([previousKey, null]);
      }
      additions.push([key, { quantity, variantId, comment }]);
      appliedCount += 1;
    }
    const changes = [...removals, ...additions];
    // Read the list again: it may have changed while products were added.
    let { ticked } = this.app.getState();
    for (const [key, item] of changes) {
      ticked = setTickedItem(ticked, key, item);
    }
    this.app.applyRemote({ catalogue, ticked });
    for (const [key, item] of changes) {
      this.itemChanged(key, item);
    }
    return appliedCount;
  }

  /**
   * Tell "Edit product list", when it is open, that a product was added
   * with its add-product form.
   * @param {import("./catalogue.js").Product} product - The product added
   *   to the checklist.
   * @returns {void}
   */
  productAdded(product) {
    this.chooserAdded?.(product);
  }

  /**
   * Import a catalogue file into the account.
   * @param {Catalogue} catalogue - Validated file.
   * @param {"replace" | "merge"} mode - Import mode.
   * @returns {Promise<{ catalogue: Catalogue, idMap: Record<string, string> }>}
   *   The new checklist, and how product ids changed.
   */
  async importCatalogue(catalogue, mode) {
    const { body } = await this.call("POST", "catalogue/import", { file: toExportFile(catalogue, new Date()), mode });
    return body;
  }

  /**
   * Call the API, showing a message when it fails.
   * @param {string} method - HTTP method.
   * @param {string} path - Path after `api/v1/`.
   * @param {unknown} [body] - JSON body.
   * @returns {Promise<import("./api.js").ApiResponse>} The answer.
   * @throws {Error} After showing the message.
   */
  async call(method, path, body) {
    try {
      return await apiRequest(method, path, body);
    } catch (error) {
      const { t } = this.app;
      this.app.showToast(t(error instanceof NetworkError ? "account.offline" : "errors.generic"));
      throw error;
    }
  }

  // Bringing data and joining ------------------------------------------------

  /**
   * The first time someone logs in on a device that has guest data, offer
   * to bring it into the account (plan, 7.3).
   * @returns {Promise<boolean>} True when the data was brought.
   */
  async offerToBringDeviceData() {
    if (wasBringOffered(this.me.id) || !hasGuestData()) {
      return false;
    }
    markBringOffered(this.me.id);
    const { t } = this.app;
    if (!(await confirmDialog(t("bring.question"), t("bring.yes"), t("bring.no")))) {
      return false;
    }
    const stored = loadStoredState();
    /** @type {Record<string, string>} */
    let idMap = Object.fromEntries(this.app.getState().catalogue.products.map((product) => [product.id, product.id]));
    if (stored.catalogue) {
      // In a shared household, replacing would undo the others' choices.
      const mode = this.me.household.members.length > 1 ? "merge" : "replace";
      idMap = (await this.importCatalogue(stored.catalogue, mode)).idMap;
    }
    await this.refresh();
    const ticked = { ...this.app.getState().ticked };
    for (const [oldKey, item] of Object.entries(stored.ticked)) {
      const productId = idMap[productIdOfLine(oldKey)];
      if (productId) {
        const key = lineKey(productId, item.variantId);
        this.itemChanged(key, item);
        ticked[key] = item;
      }
    }
    this.app.applyRemote({ ticked });
    this.app.showToast(t("bring.done"));
    return true;
  }

  /**
   * A guest account starts as "guest{n}": ask for a real name before
   * anything else. Someone who just came from an invite also sees their
   * new personal link, once.
   * @returns {Promise<void>} Resolves once the name is saved.
   */
  async askNameIfNeeded() {
    if (!this.me.needsName) {
      return;
    }
    const { t } = this.app;
    const dialog = /** @type {HTMLDialogElement} */ (byId("name-dialog"));
    const form = /** @type {HTMLFormElement} */ (byId("name-form"));
    const input = /** @type {HTMLInputElement} */ (byId("name-input"));
    const errorElement = byId("name-error");
    const personalLink = sessionStorage.getItem(NEW_PERSONAL_LINK_KEY);
    byId("name-personal-link").hidden = !personalLink;
    if (personalLink) {
      const linkInput = /** @type {HTMLInputElement} */ (byId("name-link"));
      linkInput.value = personalLink;
      byId("name-link-copy").onclick = async () => {
        try {
          await navigator.clipboard.writeText(personalLink);
          this.app.showToast(t("list.copied"));
        } catch {
          linkInput.select();
        }
      };
    }
    // No way out without a name: Escape would leave "guest3" on the list.
    dialog.oncancel = (event) => event.preventDefault();
    dialog.showModal();
    await new Promise((resolve) => {
      form.onsubmit = async (event) => {
        event.preventDefault();
        const displayName = input.value.trim();
        if (displayName === "") {
          errorElement.textContent = t("name.required");
          input.focus();
          return;
        }
        try {
          await apiRequest("POST", "me/name", { displayName });
        } catch {
          errorElement.textContent = t("errors.generic");
          return;
        }
        sessionStorage.removeItem(NEW_PERSONAL_LINK_KEY);
        dialog.close();
        resolve(undefined);
      };
    });
    this.me = (await apiRequest("GET", "me")).body;
    this.renderCard();
    // Redraw so the greeting at the top says the new name.
    this.app.applyRemote({});
    this.app.showToast(t("name.saved", { name: this.me.displayName }));
  }

  /**
   * Join the household of a sharing link opened before or while logging in.
   * @returns {Promise<boolean>} True when a link was handled.
   */
  async joinPendingHousehold() {
    const code = sessionStorage.getItem(PENDING_LINK_KEY);
    if (!code) {
      return false;
    }
    sessionStorage.removeItem(PENDING_LINK_KEY);
    const { t } = this.app;
    if (!(await confirmDialog(t("join.question"), t("join.confirm")))) {
      return true;
    }
    try {
      const { body } = await apiRequest("POST", "household/join", { code });
      await this.refresh();
      const names = body.members
        .filter((/** @type {any} */ member) => member.id !== this.me.id)
        .map((/** @type {any} */ member) => member.displayName);
      this.app.showToast(t("join.done", { names: names.join(", ") }));
    } catch (error) {
      this.app.showToast(t(error instanceof ApiError ? "join.bad" : "errors.generic"));
    }
    return true;
  }

  // Account card -------------------------------------------------------------

  /**
   * Draw the account card and the device list.
   * @returns {void}
   */
  renderCard() {
    const { t } = this.app;
    renderAccountCard(accountCardElements(), { me: this.me, t });
    renderDevices(byId("account-device-list"), this.me.devices ?? [], t);
  }

  /**
   * Connect the account card's buttons.
   * @returns {void}
   */
  wireCard() {
    const { t } = this.app;
    // With an account, adding a product belongs to "Edit product list", so
    // the add-product form moves from the checklist into that dialog.
    byId("choose-add").append(byId("add-form"));
    const getLanguage = () => this.app.getState().uiLanguage;
    /** "Use voice" in Edit product list (suggestions only), reset each
     * time it opens. */
    this.voice = new VoiceInput({ t, getLanguage, prefix: "choose-voice", labelKey: "voice.use", dialogId: "choose-dialog" });
    this.voice.start();
    /** "Use voice" in the current list card: its "Apply" changes the list. */
    this.listVoice = new VoiceInput({
      t,
      getLanguage,
      prefix: "list-voice",
      labelKey: "voice.useList",
      onApply: (lines) => this.applyVoiceLines(lines),
    });
    byId("list-voice-box").hidden = false;
    // With voice, "How to" offers it first, search as the other way, and
    // dictating as the first way to add a missing product
    byId("howto-voice").hidden = false;
    for (const [id, key] of [["howto-search", "howto.searchOr"], ["howto-missing", "howto.missingVoice"]]) {
      byId(id).dataset.i18n = key;
      byId(id).textContent = t(key);
    }
    this.listVoice.start();
    byId("account-share").addEventListener("click", () => this.share());
    byId("account-invite").addEventListener("click", () => this.invite());
    byId("account-leave").addEventListener("click", async () => {
      if (!(await confirmDialog(t("account.leaveConfirm"), t("account.leave")))) {
        return;
      }
      await this.call("POST", "household/leave");
      await this.refresh();
      this.app.showToast(t("account.left"));
    });
    byId("account-device-list").addEventListener("click", async (event) => {
      const button = /** @type {HTMLElement} */ (event.target).closest('[data-action="logout-device"]');
      if (!(button instanceof HTMLElement)) {
        return;
      }
      await this.call("DELETE", `me/sessions/${encodeURIComponent(button.dataset.deviceId ?? "")}`);
      this.me = (await apiRequest("GET", "me")).body;
      this.renderCard();
      this.app.showToast(t("account.deviceLoggedOut"));
    });
    byId("account-export").addEventListener("click", () => this.exportData());
    byId("account-logout").addEventListener("click", async () => {
      await this.call("POST", "auth/logout");
      this.forgetDevice();
    });
    byId("account-delete").addEventListener("click", async () => {
      if (!(await confirmDialog(t("account.deleteConfirm"), t("account.delete")))) {
        return;
      }
      await this.call("DELETE", "me", { confirm: true });
      this.forgetDevice();
    });
  }

  /**
   * Forget the account on this device and go back to the welcome screen.
   * Guest data saved before logging in is still there.
   * @returns {void}
   */
  forgetDevice() {
    this.sync.stop();
    clearAccountCache();
    location.reload();
  }

  /**
   * Download everything of this person as a JSON file.
   * @returns {Promise<void>}
   */
  async exportData() {
    const { body } = await this.call("GET", "me/export");
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `llistacompra-account-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  /**
   * Make a sharing link and show it with "Copy" and "WhatsApp" buttons.
   * @returns {Promise<void>}
   */
  async share() {
    const { t } = this.app;
    const { body } = await this.call("POST", "household/link-codes");
    const dialog = /** @type {HTMLDialogElement} */ (byId("share-dialog"));
    const input = /** @type {HTMLInputElement} */ (byId("share-link"));
    input.value = body.link;
    const whatsapp = /** @type {HTMLAnchorElement} */ (byId("share-whatsapp"));
    whatsapp.href = `https://wa.me/?text=${encodeURIComponent(t("share.message", { link: body.link }))}`;
    byId("share-copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(body.link);
        this.app.showToast(t("list.copied"));
      } catch {
        input.select();
      }
    };
    dialog.showModal();
  }

  /**
   * Make this guest's invite link and show it with "Copy" and "WhatsApp".
   * @returns {Promise<void>}
   */
  async invite() {
    const { t } = this.app;
    const { body } = await this.call("POST", "guests/invite");
    const input = /** @type {HTMLInputElement} */ (byId("invite-link"));
    input.value = body.link;
    /** @type {HTMLAnchorElement} */ (byId("invite-whatsapp")).href =
      `https://wa.me/?text=${encodeURIComponent(t("invite.message", { link: body.link }))}`;
    byId("invite-copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(body.link);
        this.app.showToast(t("list.copied"));
      } catch {
        input.select();
      }
    };
    /** @type {HTMLDialogElement} */ (byId("invite-dialog")).showModal();
  }

  // Choose your products -----------------------------------------------------

  /**
   * Show every product the household can have and save the chosen ones as
   * its checklist.
   * @returns {Promise<void>}
   */
  async openChooser() {
    const { t } = this.app;
    const { body } = await this.call("GET", "products");
    const dialog = /** @type {HTMLDialogElement} */ (byId("choose-dialog"));
    const list = byId("choose-list");
    const search = /** @type {HTMLInputElement} */ (byId("choose-search"));
    // Replaced (never changed in place) by the category and group choices.
    let selected = new Set(
      body.products.filter((/** @type {any} */ product) => product.inChecklist).map((/** @type {any} */ product) => product.id),
    );
    const foldAll = /** @type {HTMLButtonElement} */ (byId("choose-fold-all"));
    // Folded categories, only for while the dialog is open: it opens with
    // everything unfolded.
    let folded = new Set();
    const draw = () => {
      renderProductChooser(list, {
        categories: body.categories,
        products: body.products,
        selected,
        folded,
        query: search.value,
        language: this.app.getState().uiLanguage,
        t,
      });
      const categoryIds = new Set(body.products.map((/** @type {any} */ product) => product.categoryId));
      const allFolded = [...categoryIds].every((id) => folded.has(id));
      foldAll.textContent = t(allFolded ? "checklist.unfoldAll" : "checklist.foldAll");
      foldAll.dataset.mode = allFolded ? "unfold" : "fold";
      // Searching unfolds everything, so folding then would do nothing.
      foldAll.hidden = search.value.trim() !== "";
    };
    list.onclick = (event) => {
      const toggle = /** @type {HTMLElement} */ (event.target).closest("[data-fold-category]");
      const categoryId = toggle?.getAttribute("data-fold-category");
      if (!categoryId) {
        return;
      }
      folded = new Set(folded);
      if (folded.has(categoryId)) {
        folded.delete(categoryId);
      } else {
        folded.add(categoryId);
      }
      draw();
      // Redrawing replaces the button; keep keyboard focus on it.
      /** @type {HTMLElement | null} */ (list.querySelector(`[data-fold-category="${CSS.escape(categoryId)}"]`))?.focus();
    };
    foldAll.onclick = () => {
      folded = foldAll.dataset.mode === "fold" ? new Set(body.categories.map((/** @type {any} */ category) => category.id)) : new Set();
      draw();
    };

    // A product added with the form in this dialog joins the chooser
    // ticked; otherwise "Save" would drop it from the checklist again.
    this.chooserAdded = (/** @type {any} */ product) => {
      if (!body.products.some((/** @type {any} */ offered) => offered.id === product.id)) {
        body.products = [...body.products, { ...product, tags: product.tags ?? [], inChecklist: true, isNew: false }];
      }
      selected = new Set(selected).add(product.id);
      draw();
    };

    search.value = "";
    draw();
    search.oninput = draw;
    list.onchange = (event) => {
      const input = /** @type {HTMLInputElement} */ (event.target);
      const productId = input.dataset.productId;
      if (!productId) {
        return;
      }
      selected = new Set(selected);
      if (input.checked) {
        selected.add(productId);
      } else {
        selected.delete(productId);
      }
    };
    byId("choose-groups").onclick = () =>
      this.openGroupChooser(body, () => selected, (next) => {
        selected = next;
        draw();
      });

    dialog.returnValue = "cancel";
    // Also redraws the voice button's label in the current language.
    this.voice?.reset();
    dialog.showModal();
    dialog.addEventListener(
      "close",
      async () => {
        this.chooserAdded = null;
        /** @type {HTMLDetailsElement} */ (byId("choose-add")).open = false;
        if (dialog.returnValue !== "save") {
          await apiRequest("POST", "products/new/seen").catch(() => {});
          return;
        }
        const { body: saved } = await this.call("POST", "checklist/choose", { productIds: [...selected] });
        const ids = new Set(saved.catalogue.products.map((/** @type {any} */ product) => product.id));
        const state = this.app.getState();
        const ticked = Object.fromEntries(Object.entries(state.ticked).filter(([key]) => ids.has(productIdOfLine(key))));
        this.app.applyRemote({ catalogue: saved.catalogue, ticked });
        this.app.showToast(t("choose.saved"));
      },
      { once: true },
    );
  }

  /**
   * Show the "Select categories and groups of products" view over "Choose
   * your products": tick or untick whole categories, or leave out a group
   * such as meat and fish. Every change goes straight back to the chooser,
   * which is only saved with its own "Save".
   * @param {{ categories: any[], products: any[] }} body - What the chooser
   *   offers (from `GET products`).
   * @param {() => Set<string>} getSelected - Current chosen ids.
   * @param {(next: Set<string>) => void} setSelected - Store new chosen ids.
   * @returns {void}
   */
  openGroupChooser(body, getSelected, setSelected) {
    const { t } = this.app;
    const dialog = /** @type {HTMLDialogElement} */ (byId("groups-dialog"));
    const list = byId("groups-list");
    const draw = () =>
      renderCategoryChooser(list, {
        categories: body.categories,
        products: body.products,
        selected: getSelected(),
        language: this.app.getState().uiLanguage,
        t,
      });
    const update = (/** @type {Set<string>} */ next) => {
      setSelected(next);
      draw();
    };

    draw();
    list.onchange = (event) => {
      const input = /** @type {HTMLInputElement} */ (event.target);
      const categoryId = input.dataset.categoryId;
      if (categoryId) {
        update(setCategoryChosen(body.products, categoryId, getSelected(), input.checked));
      }
    };
    for (const button of dialog.querySelectorAll("[data-diet]")) {
      /** @type {HTMLElement} */ (button).onclick = () => {
        const diet = /** @type {keyof typeof DIET_EXCLUDED_TAGS} */ (/** @type {HTMLElement} */ (button).dataset.diet);
        update(leaveOutTagged(body.products, getSelected(), DIET_EXCLUDED_TAGS[diet] ?? []));
      };
    }
    dialog.showModal();
  }
}

/**
 * The account card's elements.
 * @returns {import("./render-account.js").AccountCardElements} Elements.
 */
function accountCardElements() {
  return {
    card: byId("account-card"),
    status: byId("account-status"),
    memberTools: byId("account-member-tools"),
    moreTools: byId("account-more-tools"),
    devices: byId("account-devices"),
    guestTools: byId("account-guest-tools"),
    leaveButton: byId("account-leave"),
    shareButton: byId("account-share"),
    inviteButton: byId("account-invite"),
    adminLink: /** @type {HTMLAnchorElement} */ (byId("account-admin")),
  };
}

/**
 * Show the guest version of the account card on the alpha address, with a
 * button back to the welcome screen.
 * @param {(key: string) => string} t - Interface text lookup.
 * @returns {void}
 */
export function showGuestAccountCard(t) {
  renderAccountCard(accountCardElements(), { me: null, t });
  byId("account-login").onclick = () => {
    setPrefersGuest(false);
    location.reload();
  };
}
