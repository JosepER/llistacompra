/**
 * DOM rendering: turns the current state into page elements.
 *
 * Elements are built with `createElement` and `textContent`, never with
 * `innerHTML`, because product names and comments are typed by users.
 * These functions only draw; event handling lives in main.js, which finds
 * the target product through `data-product-id` and `data-action`.
 * @module render
 */

import { localizedName, LANGUAGE_CODES, LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from "./i18n.js";
import { MAX_COMMENT_LENGTH, MAX_QUANTITY, MIN_QUANTITY } from "./shopping-list.js";
import { MAX_NAME_LENGTH } from "./catalogue.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./i18n.js").Translations} Translations */
/** @typedef {import("./catalogue.js").Category} Category */
/** @typedef {import("./catalogue.js").CategoryGroup} CategoryGroup */
/** @typedef {import("./catalogue.js").Product} Product */
/** @typedef {import("./shopping-list.js").TickedItems} TickedItems */

/**
 * Looks up an interface string in the current language.
 * @typedef {(key: string, params?: Record<string, string | number>) => string} TranslateFn
 */

/**
 * What the checklist needs to draw itself.
 * @typedef {object} ChecklistView
 * @property {CategoryGroup[]} groups - Products to show, by category.
 * @property {TickedItems} ticked - Ticked products.
 * @property {Language} language - Display language.
 * @property {boolean} editMode - Show delete buttons instead of checkboxes.
 * @property {TranslateFn} t - Interface text lookup.
 */

/**
 * Elements of the generated list panel.
 * @typedef {object} OutputElements
 * @property {HTMLTextAreaElement} textArea - Read-only list text.
 * @property {HTMLElement} emptyHint - Hint shown when nothing is ticked.
 * @property {HTMLElement} count - Ticked product counter.
 * @property {HTMLAnchorElement} whatsappLink - "Send via WhatsApp" link.
 * @property {HTMLButtonElement} copyButton - "Copy text" button.
 * @property {HTMLButtonElement} shareButton - "Share" button.
 * @property {HTMLButtonElement} clearButton - "Clear ticks" button.
 * @property {HTMLElement} jumpBar - Mobile bar linking to the list.
 * @property {HTMLElement} jumpCount - Counter in the mobile bar.
 */

// Element builder ------------------------------------------------------------

/**
 * Create an element with attributes and children.
 * @template {keyof HTMLElementTagNameMap} TagName
 * @param {TagName} tagName - Tag to create.
 * @param {Record<string, string | boolean | number>} [attributes] - Attributes;
 *   `true` sets a boolean attribute, `false` leaves it out.
 * @param {Array<Node | string>} [children] - Child nodes or text.
 * @returns {HTMLElementTagNameMap[TagName]} The element.
 */
function createElement(tagName, attributes = {}, children = []) {
  const element = document.createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false) {
      continue;
    }
    element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children);
  return element;
}

// Static text ----------------------------------------------------------------

/**
 * Fill every element marked with `data-i18n*` attributes with its text in
 * the current language.
 *
 * - `data-i18n="key"` sets the text content.
 * - `data-i18n-placeholder="key"` sets the placeholder.
 * - `data-i18n-aria-label="key"` sets the aria-label.
 * @param {ParentNode} root - Where to look.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function applyStaticTranslations(root, t) {
  for (const element of root.querySelectorAll("[data-i18n]")) {
    element.textContent = t(element.getAttribute("data-i18n") ?? "");
  }
  for (const element of root.querySelectorAll("[data-i18n-placeholder]")) {
    element.setAttribute("placeholder", t(element.getAttribute("data-i18n-placeholder") ?? ""));
  }
  for (const element of root.querySelectorAll("[data-i18n-aria-label]")) {
    element.setAttribute("aria-label", t(element.getAttribute("data-i18n-aria-label") ?? ""));
  }
}

// Language switchers ---------------------------------------------------------

/**
 * Draw a row of language buttons (CA | ES | EN) with the current one
 * pressed.
 * @param {HTMLElement} container - Element to fill.
 * @param {Language} currentLanguage - Selected language.
 * @returns {void}
 */
export function renderLanguageSwitcher(container, currentLanguage) {
  const buttons = SUPPORTED_LANGUAGES.map((language) =>
    createElement(
      "button",
      {
        type: "button",
        class: "language-button",
        "data-language": language,
        "aria-pressed": String(language === currentLanguage),
        title: LANGUAGE_LABELS[language],
        lang: language,
      },
      [LANGUAGE_CODES[language]],
    ),
  );
  container.replaceChildren(...buttons);
}

// Checklist ------------------------------------------------------------------

/**
 * Draw the quantity stepper (− n +) and the comment field of a ticked row.
 * @param {Product} product - The ticked product.
 * @param {string} name - Product name in the display language.
 * @param {import("./shopping-list.js").TickedItem} item - Its details.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {HTMLElement[]} Stepper and comment elements.
 */
function createItemDetails(product, name, item, t) {
  const stepper = createElement("div", { class: "stepper" }, [
    createElement(
      "button",
      {
        type: "button",
        class: "stepper-button",
        "data-action": "decrease",
        "data-product-id": product.id,
        "aria-label": t("item.decrease", { name }),
        disabled: item.quantity <= MIN_QUANTITY,
      },
      ["−"],
    ),
    createElement("input", {
      type: "number",
      class: "quantity-input",
      inputmode: "numeric",
      min: MIN_QUANTITY,
      max: MAX_QUANTITY,
      value: item.quantity,
      "data-action": "quantity",
      "data-product-id": product.id,
      "aria-label": t("item.quantity", { name }),
    }),
    createElement(
      "button",
      {
        type: "button",
        class: "stepper-button",
        "data-action": "increase",
        "data-product-id": product.id,
        "aria-label": t("item.increase", { name }),
        disabled: item.quantity >= MAX_QUANTITY,
      },
      ["+"],
    ),
  ]);

  const comment = createElement("input", {
    type: "text",
    class: "comment-input",
    maxlength: MAX_COMMENT_LENGTH,
    placeholder: t("item.comment"),
    value: item.comment,
    autocomplete: "off",
    enterkeyhint: "done",
    "data-action": "comment",
    "data-product-id": product.id,
    "aria-label": t("item.commentLabel", { name }),
  });

  return [stepper, comment];
}

/**
 * Draw one product row.
 * @param {Product} product - Product to draw.
 * @param {ChecklistView} view - Checklist data.
 * @returns {HTMLLIElement} The row.
 */
function createProductRow(product, view) {
  const { ticked, language, editMode, t } = view;
  const name = localizedName(product.name, language, product.createdIn);
  const item = ticked[product.id];
  const isTicked = item !== undefined;

  const row = createElement("li", {
    class: "product",
    "data-ticked": isTicked,
    "data-product-id": product.id,
  });

  if (editMode) {
    row.append(
      createElement("span", { class: "product-name" }, [name]),
      createElement(
        "button",
        {
          type: "button",
          class: "delete-button",
          "data-action": "delete",
          "data-product-id": product.id,
          "aria-label": t("edit.delete", { name }),
          title: t("edit.delete", { name }),
        },
        ["✕"],
      ),
    );
    return row;
  }

  const checkboxId = `product-${product.id}`;
  row.append(
    createElement("input", {
      type: "checkbox",
      id: checkboxId,
      class: "product-checkbox",
      checked: isTicked,
      "data-action": "toggle",
      "data-product-id": product.id,
    }),
    createElement("label", { for: checkboxId, class: "product-name" }, [name]),
  );
  if (isTicked) {
    row.append(...createItemDetails(product, name, item, t));
  }
  return row;
}

/**
 * Draw the whole checklist: one block per category with its products.
 * @param {HTMLElement} container - Element to fill.
 * @param {ChecklistView} view - Checklist data.
 * @returns {void}
 */
export function renderChecklist(container, view) {
  if (view.groups.length === 0) {
    container.replaceChildren(
      createElement("p", { class: "hint" }, [view.t("search.noResults")]),
    );
    return;
  }
  const sections = view.groups.map((group) => {
    const headingId = `category-${group.category.id}`;
    return createElement("section", { class: "category", "aria-labelledby": headingId }, [
      createElement("h3", { id: headingId, class: "category-name" }, [
        localizedName(group.category.name, view.language),
      ]),
      createElement(
        "ul",
        { class: "product-list" },
        group.products.map((product) => createProductRow(product, view)),
      ),
    ]);
  });
  container.replaceChildren(...sections);
}

// Add-product form -----------------------------------------------------------

/**
 * Fill the category drop-down of the add-product form.
 * @param {HTMLSelectElement} select - The drop-down.
 * @param {Category[]} categories - Categories in display order.
 * @param {Language} language - Display language.
 * @param {string} selectedId - Category to select.
 * @returns {void}
 */
export function renderCategoryOptions(select, categories, language, selectedId) {
  const options = categories.map((category) =>
    createElement(
      "option",
      { value: category.id, selected: category.id === selectedId },
      [localizedName(category.name, language)],
    ),
  );
  select.replaceChildren(...options);
}

/**
 * Draw optional name fields for the languages other than the interface one.
 * @param {HTMLElement} container - Element to fill.
 * @param {Language} uiLanguage - Interface language (has its own field).
 * @returns {void}
 */
export function renderTranslationFields(container, uiLanguage) {
  const fields = SUPPORTED_LANGUAGES.filter((language) => language !== uiLanguage).map(
    (language) =>
      createElement("label", { class: "field" }, [
        createElement("span", {}, [LANGUAGE_LABELS[language]]),
        createElement("input", {
          type: "text",
          name: `name-${language}`,
          lang: language,
          maxlength: MAX_NAME_LENGTH,
          autocomplete: "off",
        }),
      ]),
  );
  container.replaceChildren(...fields);
}

// Generated list -------------------------------------------------------------

/**
 * Update the generated list panel and the buttons that act on it.
 * @param {OutputElements} elements - Panel elements.
 * @param {string} text - List text ("" when nothing is ticked).
 * @param {number} tickedCount - Number of ticked products.
 * @returns {void}
 */
export function renderOutput(elements, text, tickedCount) {
  const isEmpty = tickedCount === 0;
  elements.textArea.value = text;
  elements.textArea.hidden = isEmpty;
  // Fit the box to the text so the whole list is visible without scrolling.
  elements.textArea.rows = Math.max(4, text.split("\n").length);
  elements.emptyHint.hidden = !isEmpty;
  elements.count.textContent = isEmpty ? "" : `(${tickedCount})`;
  elements.jumpCount.textContent = String(tickedCount);
  elements.jumpBar.hidden = isEmpty;

  elements.copyButton.disabled = isEmpty;
  elements.shareButton.disabled = isEmpty;
  elements.clearButton.disabled = isEmpty;
  elements.whatsappLink.setAttribute("aria-disabled", String(isEmpty));
  if (isEmpty) {
    elements.whatsappLink.removeAttribute("href");
  } else {
    // wa.me opens WhatsApp (app or web) with the text ready to send.
    elements.whatsappLink.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
  }
}
