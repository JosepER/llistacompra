/**
 * DOM rendering: turns the current state into page elements.
 *
 * Elements are built with `createElement` and `textContent`, never with
 * `innerHTML`, because product names and comments are typed by users.
 * These functions only draw; event handling lives in main.js, which finds
 * the target through `data-action`, `data-product-id` and, for a line of
 * the list, `data-line-key`.
 * @module render
 */

import {
  capitalizeFirst,
  localizedName,
  LANGUAGE_CODES,
  LANGUAGE_LABELS,
  SUPPORTED_LANGUAGES,
} from "./i18n.js";
import { linesOfProduct, MAX_COMMENT_LENGTH, MAX_QUANTITY, MIN_QUANTITY, tickedProductIds } from "./shopping-list.js";
import { findVariant, MAX_NAME_LENGTH } from "./catalogue.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./i18n.js").Translations} Translations */
/** @typedef {import("./catalogue.js").Category} Category */
/** @typedef {import("./catalogue.js").CategoryGroup} CategoryGroup */
/** @typedef {import("./catalogue.js").Product} Product */
/** @typedef {import("./shopping-list.js").TickedItem} TickedItem */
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
 * @property {string | null} openCommentId - List line whose (still empty)
 *   comment field the user has just opened with "Add comment".
 * @property {Set<string>} openOptionsIds - Products whose "More options"
 *   (the variant picker) are shown.
 * @property {Set<string>} openCategoryIds - Categories the person opened
 *   to see all their products.
 * @property {boolean} showAll - Every product is shown (a search or edit
 *   mode), so no category needs opening.
 * @property {TranslateFn} t - Interface text lookup.
 * @property {string} [deleteLabelKey] - Message id of the edit-mode button
 *   ("edit.delete" by default; "edit.remove" with an alpha account, where
 *   the product stays in the shared catalogue).
 * @property {Record<string, { initials: string, name: string }>} [tickedBy]
 *   - Who else ticked each item, in a shared alpha list.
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

// Version tag ----------------------------------------------------------------

/**
 * Fill the version tag at the top right, e.g. "Alpha · v2026.12.12 ·
 * 39e7746". The pre-deployment tag is coloured (css/styles.css) so it is
 * never mistaken for the alpha.
 * @param {HTMLElement} element - The tag.
 * @param {import("./version.js").VersionTag} tag - What to show.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderVersionTag(element, tag, t) {
  element.textContent = [t(tag.labelKey), tag.version, tag.commit].filter(Boolean).join(" · ");
  element.dataset.stage = tag.stage;
  element.hidden = false;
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

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/**
 * Draw the "add comment" icon: a speech bubble with a plus sign.
 * @returns {SVGSVGElement} The icon (decorative; the button has a label).
 */
function createCommentIcon() {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const shapes = [
    "M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9.5L5 20v-3.5H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z",
    "M12 7.5v6M9 10.5h6",
  ];
  for (const shape of shapes) {
    const path = document.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", shape);
    svg.append(path);
  }
  return svg;
}

/**
 * Draw the controls of a ticked row: an optional "add comment" button, the
 * quantity stepper (− n +) and, when shown, the comment field.
 *
 * The comment field is hidden until the user asks for it (or a comment
 * exists), so a ticked row stays one line high.
 * @param {Product} product - The ticked product.
 * @param {string} key - Key of the list line.
 * @param {string} name - Product name (and kind) in the display language.
 * @param {TickedItem} item - Its details.
 * @param {boolean} showComment - Show the comment field.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {HTMLElement[]} Controls, plus the comment field when shown,
 *   with "Another": the same product again, to give it another comment.
 */
function createItemDetails(product, key, name, item, showComment, t) {
  const addCommentButton = createElement("button", {
    type: "button",
    class: "add-comment-button",
    "data-action": "add-comment",
    "data-product-id": product.id,
    "data-line-key": key,
    "aria-label": t("item.addComment"),
    title: t("item.addComment"),
  });
  addCommentButton.append(createCommentIcon());

  const stepper = createElement("div", { class: "stepper" }, [
    createElement(
      "button",
      {
        type: "button",
        class: "stepper-button",
        "data-action": "decrease",
        "data-product-id": product.id,
        "data-line-key": key,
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
      "data-line-key": key,
      "aria-label": t("item.quantity", { name }),
    }),
    createElement(
      "button",
      {
        type: "button",
        class: "stepper-button",
        "data-action": "increase",
        "data-product-id": product.id,
        "data-line-key": key,
        "aria-label": t("item.increase", { name }),
        disabled: item.quantity >= MAX_QUANTITY,
      },
      ["+"],
    ),
  ]);

  const controls = createElement("div", { class: "item-controls" }, [stepper]);
  if (!showComment) {
    controls.prepend(addCommentButton);
    return [controls];
  }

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
    "data-line-key": key,
    "aria-label": t("item.commentLabel", { name }),
  });

  const anotherButton = createElement(
    "button",
    {
      type: "button",
      class: "another-button",
      "data-action": "another",
      "data-product-id": product.id,
      "data-line-key": key,
      "aria-label": t("item.anotherLabel", { name }),
    },
    [t("item.another")],
  );

  return [controls, createElement("div", { class: "comment-row" }, [comment, anotherButton])];
}

/**
 * Draw the "more options" icon (three sliders) of a ticked row.
 * @returns {SVGSVGElement} The icon (decorative).
 */
function createOptionsIcon() {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const shapes = ["M4 7h9M17 7h3M4 17h3M11 17h9", "M15 5v4M9 15v4"];
  for (const shape of shapes) {
    const path = document.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", shape);
    svg.append(path);
  }
  return svg;
}

/**
 * Draw the "More options" button of a ticked product that has variants. It
 * shows or hides the variant picker, which is hidden by default so a ticked
 * row stays one line high.
 * @param {Product} product - The ticked product (with variants).
 * @param {string} key - Key of the list line of this row.
 * @param {string} name - Product name in the display language.
 * @param {boolean} isOpen - The picker is shown.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {HTMLButtonElement} The button.
 */
function createOptionsButton(product, key, name, isOpen, t) {
  const button = createElement("button", {
    type: "button",
    class: "options-button",
    "data-action": "options",
    "data-product-id": product.id,
    "data-line-key": key,
    "aria-expanded": String(isOpen),
    "aria-controls": `variant-${product.id}`,
    "aria-label": t("item.moreOptions", { name }),
    title: t("item.moreOptionsShort"),
  });
  button.append(createOptionsIcon());
  return button;
}

/**
 * Draw the variant picker of a ticked product: one button per kind, and
 * "Any type" first. Several kinds can be on at once; each one is a line of
 * its own on the list.
 * @param {Product} product - The ticked product (with variants).
 * @param {string} name - Product name in the display language.
 * @param {TickedItem[]} items - Its lines on the list.
 * @param {Language} language - Display language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {HTMLElement} The picker.
 */
function createVariantPicker(product, name, items, language, t) {
  const chosenIds = new Set(items.map((item) => item.variantId));
  const options = [
    { id: "", label: t("item.variantAny") },
    ...(product.variants ?? []).map((variant) => ({
      id: variant.id,
      label: capitalizeFirst(localizedName(variant.name, language), language),
    })),
  ];
  return createElement(
    "div",
    { class: "variant-picker", id: `variant-${product.id}`, role: "group", "aria-label": t("item.variant", { name }) },
    options.map(({ id, label }) =>
      createElement(
        "button",
        {
          type: "button",
          class: "variant-button",
          "data-action": "variant",
          "data-product-id": product.id,
          "data-variant-id": id,
          "aria-pressed": String(chosenIds.has(id)),
        },
        [label],
      ),
    ),
  );
}

/**
 * Draw the rows of one product: one, or one per line when it is on the list
 * with several kinds or comments. The variant picker goes under the last.
 * @param {Product} product - Product to draw.
 * @param {ChecklistView} view - Checklist data.
 * @returns {HTMLLIElement[]} The rows.
 */
function createProductRows(product, view) {
  const lines = view.editMode ? [] : linesOfProduct(view.ticked, product);
  if (lines.length === 0) {
    return [createProductRow(product, view, null, false)];
  }
  const rows = lines.map((line) => createProductRow(product, view, line, lines.length > 1));
  if (product.variants?.length && view.openOptionsIds.has(product.id)) {
    const name = localizedName(product.name, view.language, product.createdIn);
    rows[rows.length - 1].append(
      createVariantPicker(product, name, lines.map(([, item]) => item), view.language, view.t),
    );
  }
  return rows;
}

/**
 * Draw one product row.
 * @param {Product} product - Product to draw.
 * @param {ChecklistView} view - Checklist data.
 * @param {[string, TickedItem] | null} line - The list line it shows (key
 *   and details), or null when the product is not ticked.
 * @param {boolean} isOneOfSeveral - The product has other rows too.
 * @returns {HTMLLIElement} The row.
 */
function createProductRow(product, view, line, isOneOfSeveral) {
  const { language, editMode, t } = view;
  const name = localizedName(product.name, language, product.createdIn);
  const isTicked = line !== null;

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
          "aria-label": t(view.deleteLabelKey ?? "edit.delete", { name }),
          title: t(view.deleteLabelKey ?? "edit.delete", { name }),
        },
        ["✕"],
      ),
    );
    return row;
  }

  const key = line ? line[0] : product.id;
  const checkboxId = `product-${key}`;
  const label = createElement("label", { for: checkboxId, class: "product-name" }, [name]);
  // The kind shows small, under the name, so the row tells what goes in the
  // list. With the picker open it already does, unless there are several.
  const hasVariants = isTicked && Boolean(product.variants?.length);
  const showOptions = hasVariants && view.openOptionsIds.has(product.id);
  const chosenVariant = line ? findVariant(product, line[1].variantId) : null;
  const variantName = chosenVariant ? localizedName(chosenVariant.name, language) : "";
  if (variantName && (!showOptions || isOneOfSeveral)) {
    label.append(
      createElement("span", { class: "product-variant" }, [
        capitalizeFirst(variantName, language),
      ]),
    );
  }
  row.append(
    createElement("input", {
      type: "checkbox",
      id: checkboxId,
      class: "product-checkbox",
      checked: isTicked,
      "data-action": "toggle",
      "data-product-id": product.id,
      "data-line-key": key,
    }),
    label,
  );
  const tickedBy = isTicked ? view.tickedBy?.[key] : undefined;
  if (tickedBy) {
    const label = t("item.tickedBy", { name: tickedBy.name });
    row.querySelector(".product-name")?.append(
      " ",
      createElement("span", { class: "ticked-by", title: label, "aria-label": label }, [tickedBy.initials]),
    );
  }
  if (line) {
    const [, item] = line;
    const showComment = item.comment !== "" || view.openCommentId === key;
    const lineName = variantName ? `${name}, ${variantName}` : name;
    const [controls, ...commentField] = createItemDetails(product, key, lineName, item, showComment, t);
    if (hasVariants) {
      controls.prepend(createOptionsButton(product, key, name, showOptions, t));
    }
    row.append(controls, ...commentField);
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
  const sections = view.groups.map((group) => createCategorySection(group, view));
  container.replaceChildren(...sections);
}

/**
 * Draw the chevron of a category heading (points down when closed: there
 * is more to see).
 * @returns {SVGSVGElement} The icon (decorative).
 */
function createChevronIcon() {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon chevron");
  const path = document.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute("d", "M6 9l6 6 6-6");
  svg.append(path);
  return svg;
}

/**
 * Draw one category: a heading button that opens it (all its products) or
 * closes it (only the ticked ones), and its product list.
 *
 * The heading shows how many products of the category are ticked. While
 * searching or editing every product is shown, so the button has nothing
 * to open and the category looks open.
 * @param {CategoryGroup} group - Category and its shown products.
 * @param {ChecklistView} view - Checklist data.
 * @returns {HTMLElement} The category section.
 */
function createCategorySection(group, view) {
  const categoryId = group.category.id;
  const headingId = `category-${categoryId}`;
  const listId = `category-list-${categoryId}`;
  const isOpen = view.showAll || view.openCategoryIds.has(categoryId);
  const tickedIds = tickedProductIds(view.ticked);
  const tickedCount = group.products.filter((product) => tickedIds.has(product.id)).length;

  const toggle = createElement(
    "button",
    {
      type: "button",
      id: headingId,
      class: "category-toggle",
      "aria-expanded": String(isOpen),
      "aria-controls": listId,
      "data-action": "open-category",
      "data-category-id": categoryId,
    },
    [createElement("span", { class: "category-name" }, [localizedName(group.category.name, view.language)])],
  );
  if (tickedCount > 0) {
    toggle.append(
      createElement("span", { class: "category-count", "aria-hidden": "true" }, [String(tickedCount)]),
      createElement("span", { class: "visually-hidden" }, [view.t("category.ticked", { count: tickedCount })]),
    );
  }
  if (!view.showAll) {
    toggle.append(createChevronIcon());
  }

  return createElement("section", { class: "category", "data-open": isOpen, "aria-labelledby": headingId }, [
    createElement("h3", { class: "category-heading" }, [toggle]),
    createElement(
      "ul",
      { class: "product-list", id: listId, hidden: group.products.length === 0 },
      group.products.flatMap((product) => createProductRows(product, view)),
    ),
  ]);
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
 * @param {number} tickedCount - Number of lines on the list.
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
