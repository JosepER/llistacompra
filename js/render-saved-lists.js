/**
 * DOM rendering of the "Saved lists" sheet (SPEC.md, 6.5). It only draws,
 * with `createElement` and `textContent` (list names are typed by people);
 * events live in main.js and find the list by `data-saved-id`.
 * @module render-saved-lists
 */

import { savedListSize } from "./saved-lists.js";
import { tickedProductIds } from "./shopping-list.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./render.js").TranslateFn} TranslateFn */
/** @typedef {import("./saved-lists.js").SavedList} SavedList */

/**
 * What the sheet shows.
 * @typedef {object} SavedListsView
 * @property {SavedList[]} savedLists - Saved lists, in display order.
 * @property {string | null} renamingId - List whose name is being edited.
 * @property {boolean} busy - A change is being saved: buttons are off.
 * @property {(productId: string) => string} productName - Product name in
 *   the interface language ("" when it is not in the checklist).
 * @property {TranslateFn} t - Interface text lookup.
 */

// Constants ------------------------------------------------------------------

/** Product names shown under each list name before "…". */
const PREVIEW_NAMES = 5;

// Element builder ------------------------------------------------------------

/**
 * Create an element with attributes and children (same helper as
 * render.js, kept private to each module).
 * @param {string} tagName - Tag name.
 * @param {Record<string, string | boolean>} [attributes] - Attributes;
 *   `true` sets an empty attribute, `false` leaves it out.
 * @param {(Node | string)[]} [children] - Children.
 * @returns {HTMLElement} The element.
 */
function createElement(tagName, attributes = {}, children = []) {
  const element = document.createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === true) {
      element.setAttribute(name, "");
    } else if (value !== false) {
      element.setAttribute(name, value);
    }
  }
  element.append(...children);
  return element;
}

/**
 * A button that main.js recognises by its `data-action`.
 * @param {string} action - Action name, e.g. "saved-add".
 * @param {string} id - Saved list id.
 * @param {string} label - Button text.
 * @param {string} className - Button classes.
 * @param {boolean} disabled - Turned off while saving.
 * @returns {HTMLElement} The button.
 */
function actionButton(action, id, label, className, disabled) {
  return createElement(
    "button",
    { type: "button", class: `button ${className}`, "data-action": action, "data-saved-id": id, disabled },
    [label],
  );
}

// Sheet ----------------------------------------------------------------------

/**
 * Draw the saved lists: name, size and a few product names, the two load
 * buttons, and "More" with update, rename and delete.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {HTMLElement} emptyHint - "No saved lists yet".
 * @param {SavedListsView} view - What to show.
 * @returns {void}
 */
export function renderSavedLists(list, emptyHint, view) {
  const { savedLists, t, busy } = view;
  emptyHint.hidden = savedLists.length > 0;
  list.replaceChildren(
    ...savedLists.map((saved) => {
      const head = view.renamingId === saved.id ? renameRow(saved, view) : nameRow(saved, view);
      const actions = createElement("div", { class: "saved-list-actions" }, [
        actionButton("saved-add", saved.id, t("saved.add"), "primary", busy),
        actionButton("saved-replace", saved.id, t("saved.replace"), "secondary", busy),
      ]);
      const more = createElement("details", { class: "saved-list-more" }, [
        createElement("summary", {}, [t("saved.more")]),
        createElement("div", { class: "tool-buttons" }, [
          actionButton("saved-update", saved.id, t("saved.update"), "secondary", busy),
          actionButton("saved-rename", saved.id, t("saved.rename"), "secondary", busy),
          actionButton("saved-delete", saved.id, t("saved.delete"), "text danger", busy),
        ]),
      ]);
      return createElement("li", { class: "saved-list", "data-saved-id": saved.id }, [head, actions, more]);
    }),
  );
}

/**
 * Name, item count and the first product names of a saved list.
 * @param {SavedList} saved - Saved list.
 * @param {SavedListsView} view - Sheet view.
 * @returns {HTMLElement} The heading block.
 */
function nameRow(saved, view) {
  const names = [...tickedProductIds(saved.items)].map(view.productName).filter((name) => name !== "");
  const preview = names.slice(0, PREVIEW_NAMES).join(", ") + (names.length > PREVIEW_NAMES ? ", …" : "");
  return createElement("div", { class: "saved-list-head" }, [
    createElement("p", { class: "saved-list-name" }, [
      createElement("strong", {}, [saved.name]),
      createElement("span", { class: "count" }, [` · ${view.t("saved.count", { count: savedListSize(saved) })}`]),
    ]),
    createElement("p", { class: "hint saved-list-preview" }, [preview]),
  ]);
}

/**
 * The name field shown instead of the name while renaming.
 * @param {SavedList} saved - Saved list.
 * @param {SavedListsView} view - Sheet view.
 * @returns {HTMLElement} The rename block.
 */
function renameRow(saved, view) {
  const input = /** @type {HTMLInputElement} */ (
    createElement("input", {
      type: "text",
      class: "saved-rename-input",
      maxlength: "40",
      "data-action": "saved-rename-input",
      "data-saved-id": saved.id,
      "aria-label": view.t("saved.nameLabel"),
    })
  );
  input.value = saved.name;
  return createElement("div", { class: "saved-form-row" }, [
    input,
    actionButton("saved-rename-save", saved.id, view.t("saved.renameSave"), "primary", view.busy),
  ]);
}
