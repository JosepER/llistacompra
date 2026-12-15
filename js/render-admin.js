/**
 * DOM rendering of the alpha's admin page: people with their personal
 * links, and product editors for the review queue and the shared
 * catalogue. Events live in admin.js; controls carry `data-action`.
 * @module render-admin
 */

import { LANGUAGE_LABELS, localizedName, SUPPORTED_LANGUAGES } from "./i18n.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./render.js").TranslateFn} TranslateFn */

/**
 * A product as the admin API lists it.
 * @typedef {import("./catalogue.js").Product & {
 *   tags: string[], starter: boolean, status: string,
 *   suggestedBy: string[], householdCount: number
 * }} AdminProduct
 */

/**
 * A tag of the shared vocabulary.
 * @typedef {object} Tag
 * @property {string} id - Tag id, e.g. "organic".
 * @property {string} kind - "label", "diet", "contains" or "health".
 * @property {import("./i18n.js").LocalizedName} name - Translated name.
 */

// Element builder ------------------------------------------------------------

/**
 * Create an element with attributes and children.
 * @param {string} tagName - Tag name.
 * @param {Record<string, string | boolean>} [attributes] - Attributes;
 *   `true` sets an empty attribute, `false` leaves it out.
 * @param {(Node | string)[]} [children] - Children.
 * @returns {HTMLElement} The element.
 */
export function createElement(tagName, attributes = {}, children = []) {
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

// People ---------------------------------------------------------------------

/**
 * Draw the list of people with "New link" and "Delete" buttons.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {any[]} users - Users from `GET admin/users`.
 * @param {string} myId - The admin's own id (cannot be deleted here).
 * @param {Language} language - Interface language (for dates).
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderPeople(list, users, myId, language, t) {
  const formatDate = (/** @type {string | null} */ value) =>
    value ? new Date(value).toLocaleDateString(language) : t("admin.never");
  list.replaceChildren(
    ...users.map((user) => {
      const details = [
        t("admin.lastSeen", { date: formatDate(user.lastSeenAt) }),
        t("admin.devices", { count: user.deviceCount }),
      ];
      if (user.sharesWith.length > 0) {
        details.unshift(t("admin.sharesWith", { names: user.sharesWith.join(", ") }));
      }
      if (user.invitedBy) {
        details.unshift(t("admin.invitedBy", { name: user.invitedBy }));
      }
      const buttons = createElement("div", { class: "tool-buttons" }, [
        createElement(
          "button",
          { type: "button", class: "button secondary", "data-action": "new-link", "data-user-id": user.id },
          [t("admin.newLink")],
        ),
      ]);
      if (user.id !== myId) {
        buttons.append(
          createElement(
            "button",
            { type: "button", class: "button text danger", "data-action": "delete-user", "data-user-id": user.id },
            [t("admin.deleteUser")],
          ),
        );
      }
      return createElement("li", { class: "admin-person" }, [
        // A guest shows as "guest3 · Laia" once they have typed a name.
        createElement("strong", {}, [
          user.username && user.username !== user.displayName ? `${user.username} · ${user.displayName}` : user.displayName,
        ]),
        createElement("span", { class: "hint" }, [details.join(" · ")]),
        buttons,
      ]);
    }),
  );
}

/**
 * Fill the "Shares the list with" drop-down: own household, or the
 * household of an existing person.
 * @param {HTMLSelectElement} select - The drop-down.
 * @param {any[]} users - Users.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderHouseholdOptions(select, users, t) {
  /** @type {Map<string, string[]>} */
  const households = new Map();
  for (const user of users) {
    households.set(user.householdId, [...(households.get(user.householdId) ?? []), user.displayName]);
  }
  select.replaceChildren(
    createElement("option", { value: "" }, [t("admin.ownHousehold")]),
    ...[...households].map(([id, names]) => createElement("option", { value: id }, [names.join(", ")])),
  );
}

// Products -------------------------------------------------------------------

/**
 * Write a product's variants as text, one per line:
 * `id | English | Català | Español`.
 * @param {import("./catalogue.js").Variant[]} variants - Variants.
 * @returns {string} Text for the textarea.
 */
export function variantsToText(variants) {
  return variants
    .map((variant) => [variant.id, ...SUPPORTED_LANGUAGES.map((language) => variant.name[language] ?? "")].join(" | "))
    .join("\n");
}

/**
 * Read variants typed one per line as `id | English | Català | Español`.
 * The server validates the result.
 * @param {string} text - Textarea content.
 * @returns {{ id: string, name: Record<string, string> }[]} Variants.
 */
export function variantsFromText(text) {
  return text
    .split("\n")
    .map((line) => line.split("|").map((part) => part.trim()))
    .filter((parts) => parts[0])
    .map(([id, ...names]) => ({
      id,
      name: Object.fromEntries(
        SUPPORTED_LANGUAGES.map((language, index) => [language, names[index] ?? ""]).filter(([, name]) => name),
      ),
    }));
}

/**
 * Draw one editor per product: names in each language, category, tags,
 * starter flag, variants, and Save / Publish / Merge.
 * @param {HTMLElement} container - Where to draw.
 * @param {object} view - What to show.
 * @param {AdminProduct[]} view.products - Products to edit.
 * @param {import("./catalogue.js").Category[]} view.categories - Categories.
 * @param {Tag[]} view.tags - Tag vocabulary.
 * @param {string} view.emptyText - Shown when there are no products.
 * @param {Language} view.language - Interface language.
 * @param {TranslateFn} view.t - Interface text lookup.
 * @returns {void}
 */
export function renderProductEditors(container, { products, categories, tags, emptyText, language, t }) {
  if (products.length === 0) {
    container.replaceChildren(createElement("p", { class: "hint" }, [emptyText]));
    return;
  }
  container.replaceChildren(...products.map((product) => productEditor(product, categories, tags, language, t)));
}

/**
 * The editable fields of a product: names in each language, category,
 * tags, starter flag (optional) and variants. Shared by the product
 * editors and the proposals, so `readProductForm` in admin.js reads both.
 * @param {{ name: Record<string, string>, categoryId: string,
 *   tags: string[], variants?: import("./catalogue.js").Variant[],
 *   starter?: boolean }} product - Values to show.
 * @param {import("./catalogue.js").Category[]} categories - Categories.
 * @param {Tag[]} tags - Tags.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @param {boolean} withStarter - Show the "new households start with it"
 *   box.
 * @returns {HTMLElement[]} The fields.
 */
function productFields(product, categories, tags, language, t, withStarter) {
  const nameFields = SUPPORTED_LANGUAGES.map((lang) =>
    createElement("label", { class: "field" }, [
      createElement("span", {}, [LANGUAGE_LABELS[lang]]),
      createElement("input", { type: "text", name: `name-${lang}`, maxlength: "60", value: product.name[lang] ?? "" }),
    ]),
  );
  const categorySelect = createElement(
    "select",
    { name: "categoryId" },
    categories.map((category) =>
      createElement("option", { value: category.id, selected: category.id === product.categoryId }, [
        localizedName(category.name, language),
      ]),
    ),
  );
  const tagBoxes = tags.map((tag) =>
    createElement("label", { class: "checkbox-option" }, [
      createElement("input", { type: "checkbox", name: "tag", value: tag.id, checked: product.tags.includes(tag.id) }),
      createElement("span", {}, [localizedName(tag.name, language)]),
    ]),
  );
  const fields = [
    createElement("div", { class: "admin-names" }, nameFields),
    createElement("label", { class: "field" }, [createElement("span", {}, [t("edit.category")]), categorySelect]),
    createElement("fieldset", { class: "admin-tags" }, [createElement("legend", {}, [t("admin.tags")]), ...tagBoxes]),
  ];
  if (withStarter) {
    fields.push(
      createElement("label", { class: "checkbox-option" }, [
        createElement("input", { type: "checkbox", name: "starter", checked: Boolean(product.starter) }),
        createElement("span", {}, [t("admin.starter")]),
      ]),
    );
  }
  fields.push(
    createElement("label", { class: "field" }, [
      createElement("span", {}, [t("admin.variants")]),
      createElement("textarea", { name: "variants", rows: "3" }, [variantsToText(product.variants ?? [])]),
    ]),
  );
  return fields;
}

/**
 * One product editor.
 * @param {AdminProduct} product - Product.
 * @param {import("./catalogue.js").Category[]} categories - Categories.
 * @param {Tag[]} tags - Tags.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {HTMLElement} The editor.
 */
function productEditor(product, categories, tags, language, t) {
  const meta = [t("admin.usedBy", { count: product.householdCount })];
  if (product.suggestedBy.length > 0) {
    meta.unshift(t("admin.suggestedBy", { names: product.suggestedBy.join(", ") }));
  }
  const buttons = createElement("div", { class: "tool-buttons" }, [
    createElement("button", { type: "button", class: "button secondary", "data-action": "save-product" }, [t("admin.save")]),
  ]);
  if (product.status === "suggested") {
    buttons.append(
      createElement("button", { type: "button", class: "button primary", "data-action": "publish-product" }, [
        t("admin.publish"),
      ]),
      createElement("button", { type: "button", class: "button secondary", "data-action": "draft-product" }, [
        t("admin.draftOne"),
      ]),
    );
  }
  const merge = createElement("div", { class: "admin-merge" }, [
    createElement("label", { class: "field" }, [
      createElement("span", {}, [t("admin.mergeInto")]),
      createElement("input", { type: "text", name: "mergeInto", list: "public-products", autocomplete: "off" }),
    ]),
    createElement("button", { type: "button", class: "button text", "data-action": "merge-product" }, [t("admin.merge")]),
  ]);

  return createElement("form", { class: "admin-product", "data-product-id": product.id }, [
    createElement("h3", {}, [localizedName(product.name, language, product.createdIn)]),
    createElement("p", { class: "hint" }, [`${product.id} · ${meta.join(" · ")}`]),
    ...productFields(product, categories, tags, language, t, true),
    buttons,
    product.status === "merged" ? "" : merge,
  ]);
}

// Proposals ------------------------------------------------------------------

/**
 * A proposal of a catalogue agent, as `GET admin/proposals` lists it.
 * @typedef {object} Proposal
 * @property {string} id - Proposal id.
 * @property {import("./curation.js").ProposalKind} kind - What approving
 *   does.
 * @property {string | null} productId - The product it is mainly about.
 * @property {{ id: string, name: Record<string, string>,
 *   createdIn: string | null }[]} products - Its products, as they are now.
 * @property {{ name: Record<string, string>, categoryId: string,
 *   variants: import("./catalogue.js").Variant[], tags: string[],
 *   createdIn: string | null } | null} before - The main product when
 *   Claude looked at it.
 * @property {import("./curation.js").ProductFields | null} changes - What
 *   publishing or editing writes (an edit lists only changed fields).
 * @property {{ id: string, name: Record<string, string> } | null} into -
 *   Merge target.
 * @property {import("./catalogue.js").Variant | null} variant - Kind of a
 *   merge as variant.
 * @property {{ id: string, name: Record<string, string> } | null} category
 *   - New category.
 * @property {{ id: string, kind: string, name: Record<string, string> } | null} tag
 *   - New tag.
 * @property {string} reason - Claude's reason.
 * @property {"high" | "medium" | "low"} confidence - How sure Claude is.
 */

/**
 * Draw the pending proposals. A publish or a fix shows the product's
 * fields filled with Claude's version, which the admin can change before
 * approving; a new category or tag shows its names.
 * @param {HTMLElement} container - Where to draw.
 * @param {object} view - What to show.
 * @param {Proposal[]} view.proposals - Pending proposals.
 * @param {import("./catalogue.js").Category[]} view.categories - Categories.
 * @param {Tag[]} view.tags - Tag vocabulary.
 * @param {Language} view.language - Interface language.
 * @param {TranslateFn} view.t - Interface text lookup.
 * @returns {void}
 */
export function renderProposals(container, { proposals, categories, tags, language, t }) {
  if (proposals.length === 0) {
    container.replaceChildren(createElement("p", { class: "hint" }, [t("admin.proposalsEmpty")]));
    return;
  }
  container.replaceChildren(...proposals.map((proposal) => proposalCard(proposal, categories, tags, language, t)));
}

/**
 * Before → after lines for a fix, so the admin sees what changes without
 * comparing the fields one by one.
 * @param {Proposal} proposal - An edit.
 * @param {import("./catalogue.js").Category[]} categories - Categories.
 * @param {Tag[]} tags - Tags.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {string[]} Lines.
 */
export function describeChanges(proposal, categories, tags, language, t) {
  const before = proposal.before;
  const changes = proposal.changes;
  if (!before || !changes) {
    return [];
  }
  const categoryName = (/** @type {string} */ id) =>
    localizedName(categories.find((category) => category.id === id)?.name ?? { en: id }, language);
  const tagNames = (/** @type {string[]} */ ids) =>
    ids.map((id) => localizedName(tags.find((tag) => tag.id === id)?.name ?? { en: id }, language)).join(", ") || "–";
  const variantNames = (/** @type {import("./catalogue.js").Variant[]} */ variants) =>
    variants.map((variant) => localizedName(variant.name, language)).join(", ") || "–";
  /** @type {string[]} */
  const lines = [];
  if (changes.name) {
    for (const lang of SUPPORTED_LANGUAGES) {
      if ((before.name[lang] ?? "") !== (changes.name[lang] ?? "")) {
        lines.push(`${LANGUAGE_LABELS[lang]}: ${before.name[lang] || "–"} → ${changes.name[lang] || "–"}`);
      }
    }
  }
  if (changes.categoryId) {
    lines.push(`${t("edit.category")}: ${categoryName(before.categoryId)} → ${categoryName(changes.categoryId)}`);
  }
  if (changes.tags) {
    lines.push(`${t("admin.tags")}: ${tagNames(before.tags)} → ${tagNames(changes.tags)}`);
  }
  if (changes.variants) {
    lines.push(`${t("admin.kinds")}: ${variantNames(before.variants)} → ${variantNames(changes.variants)}`);
  }
  return lines;
}

/**
 * Three name fields (English, Català, Español), for a new category or tag.
 * @param {Record<string, string>} name - Names to show.
 * @returns {HTMLElement} The fields.
 */
function nameFields(name) {
  return createElement(
    "div",
    { class: "admin-names" },
    SUPPORTED_LANGUAGES.map((lang) =>
      createElement("label", { class: "field" }, [
        createElement("span", {}, [LANGUAGE_LABELS[lang]]),
        createElement("input", { type: "text", name: `name-${lang}`, maxlength: "60", value: name[lang] ?? "" }),
      ]),
    ),
  );
}

/**
 * One proposal.
 * @param {Proposal} proposal - Proposal.
 * @param {import("./catalogue.js").Category[]} categories - Categories.
 * @param {Tag[]} tags - Tags.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {HTMLElement} The card.
 */
function proposalCard(proposal, categories, tags, language, t) {
  const main = proposal.products.find((product) => product.id === proposal.productId);
  const name = main
    ? localizedName(main.name, language, main.createdIn ?? undefined)
    : proposal.before
      ? localizedName(proposal.before.name, language, proposal.before.createdIn ?? undefined)
      : proposal.productId ?? "";
  const into = proposal.into ? localizedName(proposal.into.name, language) : "";
  const titles = {
    publish: () => t("admin.proposalPublish", { name }),
    merge: () => t("admin.proposalMerge", { name, into }),
    mergeAsVariant: () =>
      t("admin.proposalVariant", { name, into, variant: proposal.variant ? localizedName(proposal.variant.name, language) : "" }),
    edit: () => t("admin.proposalEdit", { name }),
    flag: () => t("admin.proposalFlag", { name }),
    unclear: () => t("admin.proposalUnclear", { name }),
    newCategory: () => t("admin.proposalNewCategory", { name: proposal.category ? localizedName(proposal.category.name, language) : "" }),
    newTag: () => t("admin.proposalNewTag", { name: proposal.tag ? localizedName(proposal.tag.name, language) : "" }),
  };
  const children = [
    createElement("h3", {}, [titles[proposal.kind]?.() ?? name]),
    createElement("p", { class: "hint" }, [
      [t(`admin.confidence.${proposal.confidence}`), proposal.reason].filter(Boolean).join(" · "),
    ]),
  ];

  if (proposal.kind === "publish" && proposal.changes) {
    children.push(...productFields(/** @type {any} */ (proposal.changes), categories, tags, language, t, false));
  } else if (proposal.kind === "edit" && proposal.before && proposal.changes) {
    const lines = describeChanges(proposal, categories, tags, language, t);
    children.push(createElement("ul", { class: "admin-changes" }, lines.map((line) => createElement("li", {}, [line]))));
    children.push(...productFields({ ...proposal.before, ...proposal.changes }, categories, tags, language, t, false));
  } else if ((proposal.kind === "newCategory" || proposal.kind === "newTag") && (proposal.category ?? proposal.tag)) {
    const added = /** @type {{ name: Record<string, string> }} */ (proposal.category ?? proposal.tag);
    children.push(nameFields(added.name));
    if (proposal.products.length > 0) {
      const names = proposal.products.map((product) => localizedName(product.name, language, product.createdIn ?? undefined));
      children.push(createElement("p", { class: "hint" }, [t("admin.proposalFor", { names: names.join(", ") })]));
    }
  }

  /** @type {Record<string, string>} */
  const approveLabels = {
    publish: t("admin.approvePublish"),
    merge: t("admin.approveMerge"),
    mergeAsVariant: t("admin.approveMerge"),
    edit: t("admin.approveFix"),
    newCategory: t("admin.approveCreate"),
    newTag: t("admin.approveCreate"),
  };
  const lookOnly = proposal.kind === "flag" || proposal.kind === "unclear";
  const buttons = createElement("div", { class: "tool-buttons" });
  if (!lookOnly) {
    buttons.append(
      createElement("button", { type: "button", class: "button primary", "data-action": "approve-proposal" }, [
        approveLabels[proposal.kind],
      ]),
    );
  }
  buttons.append(
    createElement("button", { type: "button", class: "button secondary", "data-action": "reject-proposal" }, [
      lookOnly ? t("admin.dismiss") : t("admin.reject"),
    ]),
  );
  children.push(buttons);
  return createElement(
    "form",
    { class: "admin-product", "data-proposal-id": proposal.id, "data-kind": proposal.kind },
    children,
  );
}

/**
 * Fill the "what to review" picker: the whole catalogue, or a category.
 * @param {HTMLSelectElement} select - The picker.
 * @param {import("./catalogue.js").Category[]} categories - Categories.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderReviewScope(select, categories, language, t) {
  const chosen = select.value;
  select.replaceChildren(
    createElement("option", { value: "" }, [t("admin.reviewAll")]),
    ...categories.map((category) =>
      createElement("option", { value: category.id, selected: category.id === chosen }, [localizedName(category.name, language)]),
    ),
  );
}

/**
 * Say when Claude last ran and what this month cost.
 * @param {HTMLElement} element - The status line.
 * @param {{ startedAt: string, examined: number, costUsd: number } | undefined} lastRun
 *   - The newest run.
 * @param {number} monthCostUsd - Cost this month.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderCurationStatus(element, lastRun, monthCostUsd, language, t) {
  if (!lastRun) {
    element.textContent = "";
    return;
  }
  const date = new Date(lastRun.startedAt).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" });
  element.textContent = t("admin.lastRun", {
    date,
    count: lastRun.examined,
    cost: `$${monthCostUsd.toFixed(2)}`,
  });
}

/**
 * Fill the datalist used to pick a product to merge into: "Name (id)".
 * @param {HTMLDataListElement} datalist - The datalist.
 * @param {AdminProduct[]} products - Public products.
 * @param {Language} language - Interface language.
 * @returns {void}
 */
export function renderMergeOptions(datalist, products, language) {
  datalist.replaceChildren(
    ...products.map((product) =>
      createElement("option", { value: `${localizedName(product.name, language)} (${product.id})` }),
    ),
  );
}

/**
 * Draw the tag vocabulary.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {Tag[]} tags - Tags.
 * @param {Language} language - Interface language.
 * @returns {void}
 */
export function renderTags(list, tags, language) {
  list.replaceChildren(
    ...tags.map((tag) =>
      createElement("li", {}, [`${localizedName(tag.name, language)} (${tag.id}, ${tag.kind})`]),
    ),
  );
}
