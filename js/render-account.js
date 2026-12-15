/**
 * DOM rendering of the alpha's account features: the account card, the
 * device list and the "Choose your products" list. Like render.js, it only
 * draws (with `createElement` and `textContent`); events live in account.js.
 * @module render-account
 */

import { capitalizeFirst, localizedName } from "./i18n.js";
import { countChosenInCategory, productMatches } from "./catalogue.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./catalogue.js").Category} Category */
/** @typedef {import("./render.js").TranslateFn} TranslateFn */

/**
 * A product offered in "Choose your products".
 * @typedef {import("./catalogue.js").Product & {
 *   tags: string[], inChecklist: boolean, isNew: boolean
 * }} OfferedProduct
 */

/**
 * Elements of the account card.
 * @typedef {object} AccountCardElements
 * @property {HTMLElement} card - The card.
 * @property {HTMLElement} status - "Logged in as…" line.
 * @property {HTMLElement} memberTools - Buttons for logged-in people.
 * @property {HTMLElement} moreTools - Export, log out, delete...
 * @property {HTMLElement} devices - "My devices" section.
 * @property {HTMLElement} guestTools - "Log in with my link".
 * @property {HTMLElement} leaveButton - "Stop sharing".
 * @property {HTMLElement} shareButton - "Share my list".
 * @property {HTMLElement} inviteButton - "Invite someone" (guest accounts).
 * @property {HTMLAnchorElement} adminLink - Link to the admin page.
 */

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

// Account card ---------------------------------------------------------------

/**
 * Draw the account card: who is logged in and with whom the list is
 * shared, or the guest version with a "Log in" button.
 * @param {AccountCardElements} elements - Card elements.
 * @param {object} view - What to show.
 * @param {any | null} view.me - Profile from `GET me`, or null for guests.
 * @param {TranslateFn} view.t - Interface text lookup.
 * @returns {void}
 */
export function renderAccountCard(elements, { me, t }) {
  elements.card.hidden = false;
  const isGuest = me === null;
  elements.memberTools.hidden = isGuest;
  elements.moreTools.hidden = isGuest;
  elements.devices.hidden = isGuest;
  elements.guestTools.hidden = !isGuest;
  if (isGuest) {
    elements.status.textContent = t("account.guestText");
    return;
  }
  const others = me.household.members
    .filter((/** @type {any} */ member) => member.id !== me.id)
    .map((/** @type {any} */ member) => member.displayName);
  const shared = others.length > 0
    ? t("account.sharedWith", { names: others.join(", ") })
    : t("account.notShared");
  elements.status.textContent = `${t("account.signedInAs", { name: me.displayName })}. ${shared}.`;
  elements.leaveButton.hidden = others.length === 0;
  // A guest account shares through its invite link, which makes an
  // account for the other person; "Share my list" needs them to have one.
  elements.shareButton.hidden = Boolean(me.guest);
  elements.inviteButton.hidden = !(me.guest && me.invitesLeft > 0);
  elements.adminLink.hidden = me.role !== "admin";
}

/**
 * Draw "My devices", each with a "Log out" button except this one.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {any[]} devices - Devices from `GET me`.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderDevices(list, devices, t) {
  list.replaceChildren(
    ...devices.map((device) => {
      const label = device.current ? t("account.thisDevice", { device: device.device }) : device.device;
      const item = createElement("li", { class: "device" }, [createElement("span", {}, [label])]);
      if (!device.current) {
        item.append(
          createElement(
            "button",
            { type: "button", class: "button text", "data-action": "logout-device", "data-device-id": device.id },
            [t("account.logoutDevice")],
          ),
        );
      }
      return item;
    }),
  );
}

// Choose your products -------------------------------------------------------

/**
 * Draw a small "v" that turns when a category is folded (as in the
 * checklist). SVG needs its own namespace, so `createElement` cannot.
 * @returns {SVGSVGElement} The icon.
 */
function createChevronIcon() {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon chevron");
  const path = document.createElementNS(namespace, "path");
  path.setAttribute("d", "M6 9l6 6 6-6");
  svg.append(path);
  return svg;
}

/**
 * Draw every product the household can have, by category, each with a
 * checkbox (ticked when it is in the checklist) and a "New" badge on
 * recently published ones. Each category heading is a button that folds or
 * unfolds it and shows how many of its products are chosen ("6 of 12"), so
 * a folded category still tells what it holds. While searching, every
 * category is shown unfolded so no match is hidden.
 * @param {HTMLElement} container - Where to draw.
 * @param {object} view - What to show.
 * @param {Category[]} view.categories - Categories in display order.
 * @param {OfferedProduct[]} view.products - Products.
 * @param {Set<string>} view.selected - Ids currently chosen.
 * @param {Set<string>} view.folded - Ids of the folded categories.
 * @param {string} view.query - Search text (any language).
 * @param {Language} view.language - Display language.
 * @param {TranslateFn} view.t - Interface text lookup.
 * @returns {void}
 */
export function renderProductChooser(container, { categories, products, selected, folded, query, language, t }) {
  const collator = new Intl.Collator(language, { sensitivity: "base" });
  const nameOf = (/** @type {OfferedProduct} */ product) => localizedName(product.name, language, product.createdIn);
  const isSearching = query.trim() !== "";
  const sections = categories
    .map((category) => {
      const inCategory = products
        .filter((product) => product.categoryId === category.id && productMatches(product, query))
        .sort((first, second) => collator.compare(nameOf(first), nameOf(second)));
      if (inCategory.length === 0) {
        return null;
      }
      const isFolded = !isSearching && folded.has(category.id);
      const { chosen, total } = countChosenInCategory(products, category.id, selected);
      const listId = `choose-list-${category.id}`;
      const toggle = createElement(
        "button",
        {
          type: "button",
          class: "choose-category-toggle",
          "aria-expanded": String(!isFolded),
          "aria-controls": listId,
          "data-fold-category": category.id,
        },
        [
          createElement("span", {}, [localizedName(category.name, language)]),
          createElement("span", { class: "groups-count" }, [t("groups.count", { chosen, total })]),
        ],
      );
      toggle.append(createChevronIcon());
      return createElement("section", { class: "choose-category", "data-folded": isFolded }, [
        createElement("h3", {}, [toggle]),
        createElement(
          "ul",
          { id: listId, hidden: isFolded },
          inCategory.map((product) => {
            const id = `choose-${product.id}`;
            const label = createElement("label", { for: id }, [capitalizeFirst(nameOf(product), language)]);
            if (product.isNew) {
              label.append(" ", createElement("span", { class: "badge" }, [t("choose.new")]));
            }
            return createElement("li", { class: "choose-item" }, [
              createElement("input", {
                type: "checkbox",
                id,
                "data-product-id": product.id,
                checked: selected.has(product.id),
              }),
              label,
            ]);
          }),
        ),
      ]);
    })
    .filter((section) => section !== null);
  container.replaceChildren(...sections);
  if (sections.length === 0) {
    container.append(createElement("p", { class: "hint" }, [t("search.noResults")]));
  }
}

// Select categories and groups -----------------------------------------------

/**
 * Draw one checkbox per category with how many of its products are chosen.
 * A category with only some products chosen shows a half-ticked box, so
 * ticking it chooses the rest. Categories with no products are left out.
 * @param {HTMLElement} container - The list to fill.
 * @param {object} view - What to show.
 * @param {Category[]} view.categories - Categories in display order.
 * @param {OfferedProduct[]} view.products - Products.
 * @param {Set<string>} view.selected - Ids currently chosen.
 * @param {Language} view.language - Display language.
 * @param {TranslateFn} view.t - Interface text lookup.
 * @returns {void}
 */
export function renderCategoryChooser(container, { categories, products, selected, language, t }) {
  const items = categories
    .map((category) => {
      const { chosen, total } = countChosenInCategory(products, category.id, selected);
      if (total === 0) {
        return null;
      }
      const id = `groups-${category.id}`;
      const input = createElement("input", {
        type: "checkbox",
        id,
        "data-category-id": category.id,
        checked: chosen === total,
      });
      // `indeterminate` only exists as a property, not as an attribute.
      input.indeterminate = chosen > 0 && chosen < total;
      return createElement("li", { class: "choose-item" }, [
        input,
        createElement("label", { for: id }, [
          localizedName(category.name, language),
          " ",
          createElement("span", { class: "groups-count" }, [t("groups.count", { chosen, total })]),
        ]),
      ]);
    })
    .filter((item) => item !== null);
  container.replaceChildren(...items);
}
