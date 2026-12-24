/**
 * Voice requests (docs/NEXT_STAGES_PLAN.md, section 3): the pure checking
 * step between Claude's proposal and the suggested actions shown under
 * "You said". The Worker runs it on Claude's answer, so the app only ever
 * sees lines about products that exist; tests run it on fake answers.
 *
 * Nothing here changes the list: the app applies the lines the person
 * confirms (`AccountSession.applyVoiceLines`).
 * @module voice
 */

import { findVariant } from "./catalogue.js";
import { localizedName } from "./i18n.js";
import {
  clampQuantity,
  findSameLine,
  formatItemLine,
  isSameComment,
  keyForItem,
  lineSuffix,
  linesOfProduct,
  MAX_COMMENT_LENGTH,
  NEW_TICKED_ITEM,
  productIdOfLine,
  sanitizeTicked,
  setTickedItem,
} from "./shopping-list.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./catalogue.js").Product} Product */
/** @typedef {import("./i18n.js").LocalizedName} LocalizedName */
/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {(key: string, params?: Record<string, string | number>) => string} TranslateFn */

/**
 * One change Claude proposes. Fields that were not said are empty ("" or
 * 0), because structured outputs ask for every field.
 * @typedef {object} ProposedAction
 * @property {"add" | "remove" | "set"} op - What to do.
 * @property {string} productId - Product id, or "" when none fits.
 * @property {string} newName - Name of a product that is not in the
 *   catalogue, in the person's language ("" otherwise).
 * @property {string} categoryId - Category of that new product, or "".
 * @property {string} variantId - Variant id, or "".
 * @property {number} line - With `set` and `remove`: number of the line of
 *   the current list it is about (`numberedLines`), or 0 when not clear.
 * @property {number} quantity - How many, or 0 when not said.
 * @property {string} comment - Comment, or "".
 * @property {string} heard - The words this action comes from.
 */

/**
 * Claude's answer, as the JSON schema below describes it.
 * @typedef {object} Proposal
 * @property {ProposedAction[]} actions - Changes.
 * @property {{ heard: string, reason: string }[]} unclear - Parts it could
 *   not place.
 */

/**
 * An item of the current list.
 * @typedef {object} ListItem
 * @property {number} quantity - How many.
 * @property {string} variantId - Chosen variant ("" for any).
 * @property {string} comment - Comment.
 */

/**
 * A line of the confirmation sheet.
 * - `add`: tick a product (from the checklist, or from the central
 *   catalogue when `fromCatalogue`).
 * - `change`: a product already on the list gets a new quantity, kind or
 *   comment; `previous` is what it has now.
 * - `remove`: take a line off (`item` says which kind).
 * - `new`: nothing in the catalogue fits; a product would have to be
 *   created (not done in this step).
 * - `already`: what was said is already on the list (information only).
 * - `unclear`: could not be placed; `reason` is a code (`notOnList`,
 *   `unknownProduct`, `whichKind`) or Claude's short explanation.
 * @typedef {object} VoiceLine
 * @property {"add" | "change" | "remove" | "new" | "already" | "unclear"} kind
 * @property {string} heard - The words it comes from.
 * @property {string} [key] - Line of the current list it is about
 *   (`change`, `remove`, `already`).
 * @property {string} [productId] - Product id.
 * @property {LocalizedName} [name] - Product name.
 * @property {string} [newName] - Name of a missing product (`new`).
 * @property {string} [categoryId] - Category it would go in (`new`).
 * @property {boolean} [fromCatalogue] - Not in the household's checklist
 *   yet: it would be added to it too.
 * @property {ListItem} [item] - The item after the change.
 * @property {LocalizedName | null} [variantName] - Name of `item.variantId`.
 * @property {ListItem} [previous] - The item before (`change`).
 * @property {LocalizedName | null} [previousVariantName] - Its variant name.
 * @property {string} [reason] - Why it is unclear.
 */

// Constants ------------------------------------------------------------------

/** Longest typed request, in characters. */
export const MAX_REQUEST_TEXT_LENGTH = 500;

/** Most lines one request can produce (a longer answer is cut). */
export const MAX_VOICE_LINES = 30;

/** Longest "what did you mean?" of a report, in characters. */
export const MAX_FEEDBACK_LENGTH = 300;

/**
 * What went wrong, in a "That's not what I meant" report: the words were
 * misheard, or heard well but turned into the wrong changes. It tells the
 * admin which step to improve.
 * @type {readonly string[]}
 */
export const FEEDBACK_REASONS = Object.freeze(["misheard", "wrongChanges"]);

const MAX_HEARD_LENGTH = 120;

/** Category of a new product when Claude names none that exists. */
export const FALLBACK_CATEGORY_ID = "other";

/**
 * JSON schema of Claude's answer (structured outputs). Every field is
 * required, so "not said" is an empty value rather than a missing one.
 */
export const PROPOSAL_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["actions", "unclear"],
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["op", "productId", "newName", "categoryId", "variantId", "line", "quantity", "comment", "heard"],
        properties: {
          op: { type: "string", enum: ["add", "remove", "set"] },
          productId: { type: "string" },
          newName: { type: "string" },
          categoryId: { type: "string" },
          variantId: { type: "string" },
          line: { type: "integer" },
          quantity: { type: "integer" },
          comment: { type: "string" },
          heard: { type: "string" },
        },
      },
    },
    unclear: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["heard", "reason"],
        properties: {
          heard: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
});

// Helpers --------------------------------------------------------------------

/**
 * A short, trimmed string from an untrusted value.
 * @param {unknown} value - Value.
 * @param {number} maxLength - Longest allowed.
 * @returns {string} Text ("" when not a string).
 */
function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

/**
 * The name of a product's variant, or null for "any".
 * @param {Product} product - Product.
 * @param {string} variantId - Variant id.
 * @returns {LocalizedName | null} Name.
 */
function variantName(product, variantId) {
  return findVariant(product, variantId)?.name ?? null;
}

/**
 * True when two list items are the same.
 * @param {ListItem} a - Item.
 * @param {ListItem} b - Item.
 * @returns {boolean} Same quantity, kind and comment.
 */
function sameItem(a, b) {
  return a.quantity === b.quantity && a.variantId === b.variantId && a.comment === b.comment;
}

// Checking -------------------------------------------------------------------

/**
 * The lines of the current list, in the order Claude sees them numbered
 * (1 for the first). The prompt and the check of the answer both use this,
 * so a number always means the same line.
 * @param {Record<string, ListItem>} items - Current list, by line key.
 * @returns {[string, ListItem][]} Line keys and items.
 */
export function numberedLines(items) {
  return Object.entries(sanitizeTicked(items)).sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * A line of the list while a proposal is being checked.
 * @typedef {object} DraftLine
 * @property {string | null} sourceKey - Its key on the current list, or
 *   null when the request adds it.
 * @property {number | null} slot - Where its suggestion is in the answer,
 *   or null when nothing was said about it yet.
 */

/**
 * The list as the request leaves it so far, and the suggestions made. It
 * lets "add milk, two of them" be one suggestion, and "change the whole
 * milk to skimmed and add whole milk" be two.
 */
class Draft {
  /**
   * @param {Record<string, ListItem>} items - Current list, by line key.
   */
  constructor(items) {
    /** The current list, unchanged. */
    this.original = sanitizeTicked(items);
    /** Its lines, as numbered in the prompt. */
    this.numbered = numberedLines(items);
    /** The list with the suggestions made so far. */
    this.ticked = this.original;
    /** @type {Map<string, DraftLine>} What is known of each line. */
    this.lines = new Map(Object.keys(this.original).map((key) => [key, { sourceKey: key, slot: null }]));
    /** @type {(VoiceLine | null)[]} Suggestions, in the order said. */
    this.answer = [];
  }

  /**
   * Current key of the line with a number, if it is of a product.
   * @param {number} number - Number Claude gave (0 for none).
   * @param {Product} product - Product the action is about.
   * @returns {string | null} Key in `ticked`, or null.
   */
  keyOfNumber(number, product) {
    const sourceKey = this.numbered[number - 1]?.[0];
    if (!sourceKey || productIdOfLine(sourceKey) !== product.id) {
      return null;
    }
    const found = [...this.lines].find(([, line]) => line.sourceKey === sourceKey);
    return found ? found[0] : null;
  }

  /**
   * Set an item of the list, joining the line that already has its kind
   * and comment, and suggest it.
   * @param {Product} product - Product.
   * @param {string | null} key - Line it changes, or null for a new line.
   * @param {ListItem} item - The item wanted.
   * @param {{ heard: string, saidQuantity: number, inChecklist: boolean }} said
   *   - Words, quantity said (0 for none), and if the product is in the
   *   household's checklist.
   * @returns {void}
   */
  put(product, key, item, { heard, saidQuantity, inChecklist }) {
    /** @type {DraftLine} */
    const line = (key !== null && this.lines.get(key)) || { sourceKey: null, slot: null };
    if (key !== null) {
      this.ticked = setTickedItem(this.ticked, key, null);
      this.lines.delete(key);
    }
    const newKey = keyForItem(this.ticked, product.id, item, key === null ? undefined : lineSuffix(key));
    const joined = this.ticked[newKey];
    const result = joined && !saidQuantity ? { ...item, quantity: clampQuantity(joined.quantity + item.quantity) } : item;
    const joinedSlot = this.lines.get(newKey)?.slot ?? null;
    if (joinedSlot !== null) {
      this.answer[joinedSlot] = null;
    }
    this.ticked = setTickedItem(this.ticked, newKey, result);
    this.lines.set(newKey, line);
    this.suggest(line, this.describe(product, line.sourceKey, result, heard, inChecklist));
  }

  /**
   * The suggestion for an item: a new line, a change or nothing to do.
   * @param {Product} product - Product.
   * @param {string | null} sourceKey - Its key on the current list.
   * @param {ListItem} item - The item wanted.
   * @param {string} heard - The words it comes from.
   * @param {boolean} inChecklist - In the household's checklist.
   * @returns {VoiceLine} The suggestion.
   */
  describe(product, sourceKey, item, heard, inChecklist) {
    const line = { heard, productId: product.id, name: product.name, item, variantName: variantName(product, item.variantId) };
    if (sourceKey === null) {
      return { kind: "add", ...line, fromCatalogue: !inChecklist };
    }
    const previous = this.original[sourceKey];
    if (sameItem(item, previous)) {
      return { kind: "already", key: sourceKey, ...line };
    }
    return { kind: "change", key: sourceKey, ...line, previous, previousVariantName: variantName(product, previous.variantId) };
  }

  /**
   * Take a line off and suggest it. One the request itself added is just
   * forgotten.
   * @param {Product} product - Product.
   * @param {string} key - Line.
   * @param {string} heard - The words it comes from.
   * @returns {void}
   */
  remove(product, key, heard) {
    const line = /** @type {DraftLine} */ (this.lines.get(key));
    this.ticked = setTickedItem(this.ticked, key, null);
    this.lines.delete(key);
    if (line.sourceKey === null) {
      this.answer[/** @type {number} */ (line.slot)] = null;
      return;
    }
    const item = this.original[line.sourceKey];
    this.suggest(line, { kind: "remove", key: line.sourceKey, heard, productId: product.id, name: product.name, item,
      variantName: variantName(product, item.variantId) });
  }

  /**
   * Add a suggestion, or replace the one already made for the same line.
   * @param {DraftLine} line - Line it is about.
   * @param {VoiceLine} suggestion - The suggestion.
   * @returns {void}
   */
  suggest(line, suggestion) {
    if (line.slot === null) {
      line.slot = this.answer.length;
    }
    this.answer[line.slot] = suggestion;
  }
}

/**
 * Lines of a product that fit what was said, among those already on the
 * list: the ones of that kind, or all of them when no kind was said.
 * @param {Draft} draft - List so far.
 * @param {Product} product - Product.
 * @param {string} variantId - Kind said ("" for none).
 * @returns {string[]} Line keys.
 */
function matchingKeys(draft, product, variantId) {
  return linesOfProduct(draft.ticked, product)
    .filter(([key, item]) => draft.lines.get(key)?.sourceKey !== null && (variantId === "" || item.variantId === variantId))
    .map(([key]) => key);
}

/**
 * Check an `add`. The same product with another kind or comment is another
 * thing to buy, so it always gets a line of its own and what is on the list
 * stays as it is. Only when nothing said differs ("milk", with whole milk
 * on the list) is it about the line already there.
 * @param {Draft} draft - List so far; changed.
 * @param {ProposedAction} action - Cleaned action.
 * @param {Product} product - The product.
 * @param {boolean} inChecklist - In the household's checklist.
 * @returns {void}
 */
function checkAdd(draft, action, product, inChecklist) {
  const { variantId, comment, heard } = action;
  const saidQuantity = action.quantity > 0 ? clampQuantity(action.quantity) : 0;
  const said = { heard, saidQuantity, inChecklist };
  const same = findSameLine(draft.ticked, product.id, action);
  const matching = same !== null ? [same] : comment === "" ? matchingKeys(draft, product, variantId) : [];
  if (matching.length === 0) {
    draft.put(product, null, { quantity: saidQuantity || 1, variantId, comment }, said);
    return;
  }
  if (matching.length > 1 && saidQuantity) {
    draft.answer.push({ kind: "unclear", heard, productId: product.id, name: product.name, reason: "whichKind" });
    return;
  }
  // "Milk", with whole and skimmed on the list: both are there.
  for (const key of matching) {
    const item = draft.ticked[key];
    draft.put(product, key, { ...item, quantity: saidQuantity || item.quantity }, said);
  }
}

/**
 * Check a `set`: a line on the list gets another quantity, kind or
 * comment. What is not on the list yet is added.
 * @param {Draft} draft - List so far; changed.
 * @param {ProposedAction} action - Cleaned action.
 * @param {Product} product - The product.
 * @param {boolean} inChecklist - In the household's checklist.
 * @returns {void}
 */
function checkSet(draft, action, product, inChecklist) {
  const all = matchingKeys(draft, product, "");
  if (all.length === 0) {
    checkAdd(draft, action, product, inChecklist);
    return;
  }
  // Without a number: the line it already describes, the only one of the
  // kind said, or the only one there is ("change the milk to skimmed").
  const ofKind = matchingKeys(draft, product, action.variantId);
  const key = draft.keyOfNumber(action.line, product) ?? findSameLine(draft.ticked, product.id, action) ??
    (ofKind.length === 1 ? ofKind[0] : all.length === 1 ? all[0] : null);
  if (key === null) {
    draft.answer.push({ kind: "unclear", heard: action.heard, productId: product.id, name: product.name, reason: "whichKind" });
    return;
  }
  const current = draft.ticked[key];
  const saidQuantity = action.quantity > 0 ? clampQuantity(action.quantity) : 0;
  const item = {
    quantity: saidQuantity || current.quantity,
    variantId: action.variantId || current.variantId,
    comment: action.comment || current.comment,
  };
  draft.put(product, key, item, { heard: action.heard, saidQuantity, inChecklist });
}

/**
 * Check a `remove`: the line said, or every line of the product when
 * neither a line, a kind nor a comment was.
 * @param {Draft} draft - List so far; changed.
 * @param {ProposedAction} action - Cleaned action.
 * @param {Product} product - The product.
 * @returns {void}
 */
function checkRemove(draft, action, product) {
  const { variantId, comment, heard } = action;
  const numbered = draft.keyOfNumber(action.line, product);
  const lines = linesOfProduct(draft.ticked, product);
  const ofKind = lines.filter(([, item]) => variantId === "" || item.variantId === variantId);
  // "Remove the whole milk" also means a milk without a kind.
  const candidates = ofKind.length > 0 ? ofKind : lines.filter(([, item]) => item.variantId === "");
  const wanted = numbered !== null
    ? [numbered]
    : candidates.filter(([, item]) => comment === "" || isSameComment(item.comment, comment)).map(([key]) => key);
  for (const key of wanted) {
    draft.remove(product, key, heard);
  }
  const wasRemoved = draft.answer.some((line) => line?.kind === "remove" && line.productId === product.id);
  if (wanted.length === 0 && !wasRemoved) {
    const isThere = candidates.length > 0;
    draft.answer.push({ kind: "unclear", heard, productId: product.id, name: product.name,
      variantName: variantName(product, variantId), reason: isThere ? "whichKind" : "notOnList" });
  }
}

/**
 * Turn Claude's proposal into confirmation-sheet lines, trusting nothing:
 * unknown products become `unclear` (or `new` when Claude gave a name),
 * unknown kinds are dropped, quantities are clamped to 1–99 and comments
 * cut to the app's length. A product has a line for each kind and comment.
 * When one line is said twice, the later action wins.
 * @param {object} input - What to check against.
 * @param {unknown} input.proposal - Claude's parsed answer (untrusted).
 * @param {Product[]} input.products - Products the household can see.
 * @param {Iterable<string>} input.checklistIds - Ids in its checklist.
 * @param {Record<string, ListItem>} input.items - Current list, by line
 *   key.
 * @param {Iterable<string>} [input.categoryIds] - Category ids, to check
 *   the category of a new product (`FALLBACK_CATEGORY_ID` otherwise).
 * @returns {VoiceLine[]} Lines, in the order they were said.
 */
export function checkProposal({ proposal, products, checklistIds, items, categoryIds = [] }) {
  const raw = /** @type {Partial<Proposal> | null} */ (proposal && typeof proposal === "object" ? proposal : null);
  const productsById = new Map(products.map((product) => [product.id, product]));
  const checklist = new Set(checklistIds);
  const categories = new Set(categoryIds);
  const draft = new Draft(items);

  for (const rawAction of Array.isArray(raw?.actions) ? raw.actions : []) {
    if (!rawAction || !["add", "remove", "set"].includes(rawAction.op)) {
      continue;
    }
    /** @type {ProposedAction} */
    const action = {
      op: rawAction.op,
      productId: cleanText(rawAction.productId, 80),
      newName: cleanText(rawAction.newName, 60),
      categoryId: cleanText(rawAction.categoryId, 80),
      variantId: cleanText(rawAction.variantId, 80),
      line: Number.isInteger(rawAction.line) ? Number(rawAction.line) : 0,
      quantity: Number.isFinite(rawAction.quantity) ? Number(rawAction.quantity) : 0,
      comment: cleanText(rawAction.comment, MAX_COMMENT_LENGTH),
      heard: cleanText(rawAction.heard, MAX_HEARD_LENGTH),
    };
    const product = productsById.get(action.productId);
    if (!product) {
      draft.answer.push(action.newName && action.op !== "remove"
        ? { kind: "new", heard: action.heard, newName: action.newName,
            categoryId: categories.has(action.categoryId) ? action.categoryId : FALLBACK_CATEGORY_ID,
            item: { quantity: action.quantity > 0 ? clampQuantity(action.quantity) : 1, variantId: "", comment: action.comment } }
        : { kind: "unclear", heard: action.heard || action.newName, reason: "unknownProduct" });
      continue;
    }
    // A kind the product does not have becomes "not said".
    action.variantId = findVariant(product, action.variantId) ? action.variantId : "";
    if (action.op === "remove") {
      checkRemove(draft, action, product);
    } else if (action.op === "set") {
      checkSet(draft, action, product, checklist.has(product.id));
    } else {
      checkAdd(draft, action, product, checklist.has(product.id));
    }
  }

  for (const entry of Array.isArray(raw?.unclear) ? raw.unclear : []) {
    const heard = cleanText(entry?.heard, MAX_HEARD_LENGTH);
    if (heard) {
      draft.answer.push({ kind: "unclear", heard, reason: cleanText(entry?.reason, MAX_HEARD_LENGTH) });
    }
  }
  return draft.answer.filter((line) => line !== null).slice(0, MAX_VOICE_LINES);
}

/**
 * True when a line is a change the person can keep or untick (the others
 * only inform).
 * @param {VoiceLine} line - Line.
 * @returns {boolean} Selectable.
 */
export function isActionLine(line) {
  return line.kind === "add" || line.kind === "change" || line.kind === "remove" || line.kind === "new";
}

// Applying -------------------------------------------------------------------

/**
 * The list after the changes the person kept. Keys are worked out here and
 * not when the request was checked: some changes may have been unticked,
 * and someone else may have changed the list in the meantime.
 * @param {Record<string, ListItem>} ticked - Current list, by line key.
 * @param {VoiceLine[]} lines - Lines to apply (`add`, `change`, `remove`;
 *   others are skipped, `new` ones become `add` once the product exists).
 * @returns {Record<string, ListItem>} New list.
 */
export function applyLines(ticked, lines) {
  return lines.reduce((list, line) => {
    const { kind, key = "", productId, item } = line;
    if (kind === "remove") {
      return setTickedItem(list, key, null);
    }
    if ((kind !== "add" && kind !== "change") || !productId) {
      return list;
    }
    const rest = kind === "change" ? setTickedItem(list, key, null) : list;
    const wanted = item ?? NEW_TICKED_ITEM;
    const newKey = keyForItem(rest, productId, wanted, kind === "change" ? lineSuffix(key) : undefined);
    return setTickedItem(rest, newKey, { ...wanted });
  }, ticked);
}

// Display --------------------------------------------------------------------

/** Symbol shown before each kind of line. */
const LINE_ICONS = Object.freeze({
  add: "+",
  change: "✎",
  remove: "−",
  new: "✨",
  already: "✓",
  unclear: "?",
});

/**
 * A product with its quantity, kind and comment, as it reads in the list
 * ("2 × Milk (brick), whole (Pascual)").
 * @param {LocalizedName} name - Product name.
 * @param {ListItem} item - Item.
 * @param {LocalizedName | null | undefined} variant - Variant name.
 * @param {Language} language - Interface language.
 * @returns {string} Text.
 */
function itemText(name, item, variant, language) {
  const variantText = variant ? localizedName(variant, language) : "";
  return formatItemLine(localizedName(name, language), item, variantText).replace(/^- /, "");
}

/**
 * The words of one confirmation-sheet line, in the interface language.
 * @param {VoiceLine} line - Line.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {{ icon: string, text: string, note: string }} Symbol, main
 *   text and an optional smaller note ("" when none).
 */
export function describeVoiceLine(line, language, t) {
  const icon = LINE_ICONS[line.kind];
  const name = line.name ? localizedName(line.name, language) : "";
  const item = line.name && line.item ? itemText(line.name, line.item, line.variantName, language) : "";
  const nameWithKind = line.variantName ? `${name}, ${localizedName(line.variantName, language)}` : name;
  switch (line.kind) {
    case "add":
      return { icon, text: t("voice.lineAdd", { item }), note: line.fromCatalogue ? t("voice.noteFromCatalogue") : "" };
    case "change": {
      const before = itemText(/** @type {LocalizedName} */ (line.name), /** @type {ListItem} */ (line.previous),
        line.previousVariantName, language);
      return { icon, text: t("voice.lineChange", { before, after: item }), note: "" };
    }
    case "remove": {
      // Without the quantity: "Remove 2 × Milk" could mean two of four.
      const removed = line.name && line.item
        ? itemText(line.name, { ...line.item, quantity: 1 }, line.variantName, language)
        : nameWithKind;
      return { icon, text: t("voice.lineRemove", { name: removed }), note: "" };
    }
    case "new": {
      const newItem = line.item ?? { quantity: 1, variantId: "", comment: "" };
      const text = formatItemLine(line.newName ?? "", newItem).replace(/^- /, "");
      return { icon, text: t("voice.lineNew", { item: text }), note: t("voice.noteNew") };
    }
    case "already":
      return { icon, text: t("voice.lineAlready", { item }), note: "" };
    default: {
      const reasons = { notOnList: t("voice.reasonNotOnList", { name: nameWithKind }), unknownProduct: t("voice.reasonUnknown"), whichKind: t("voice.reasonWhichKind", { name }) };
      const reason = line.reason ?? "";
      return {
        icon,
        text: t("voice.lineUnclear", { heard: line.heard }),
        note: reason in reasons ? reasons[/** @type {keyof typeof reasons} */ (reason)] : reason,
      };
    }
  }
}

// Microphone -----------------------------------------------------------------

/**
 * Which browser this is, as far as the microphone is concerned. On iPhone
 * and iPad every browser is Safari inside, but each app has its own
 * microphone switch in the system Settings, and apps' built-in browsers
 * (Google, Facebook, Instagram...) often cannot record at all.
 * @typedef {object} BrowserInfo
 * @property {boolean} apple - iPhone or iPad.
 * @property {string} app - App whose microphone switch counts: "Safari",
 *   "Chrome", "Firefox", "Edge", or "" for an app's built-in browser (on
 *   Apple) or any browser elsewhere.
 * @property {string} label - Short description for the details line,
 *   e.g. "Chrome, iPhone".
 */

/**
 * Tell the browser from its user agent.
 * @param {string} userAgent - `navigator.userAgent`.
 * @param {number} maxTouchPoints - `navigator.maxTouchPoints` (an iPad
 *   says "Macintosh" but has a touch screen).
 * @returns {BrowserInfo} What is known.
 */
export function describeBrowser(userAgent, maxTouchPoints) {
  const device = /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
    ? "iPad"
    : /iPhone|iPod/.test(userAgent) ? "iPhone" : "";
  if (!device) {
    // Elsewhere a short "Chrome/131, Android" is enough for the details.
    // Checked in this order: Edge says Chrome too, Chrome says Safari, and
    // Android says Linux.
    const engine = ["Edg", "Firefox", "Chrome", "Safari"]
      .map((name) => new RegExp(`${name}/\\d+`).exec(userAgent)?.[0])
      .find(Boolean) ?? "browser";
    const system = ["Android", "Windows", "Mac OS X", "Linux"].find((name) => userAgent.includes(name)) ?? "";
    return { apple: false, app: "", label: system ? `${engine}, ${system}` : engine };
  }
  const apps = [["CriOS", "Chrome"], ["FxiOS", "Firefox"], ["EdgiOS", "Edge"]];
  const known = apps.find(([token]) => userAgent.includes(token));
  // Safari itself ends with "Safari/<n>"; apps' built-in browsers do not,
  // or add their own name (GSA, FBAN, Instagram...).
  const isSafari = /Version\/[\d.]+ (Mobile\/\w+ )?Safari\//.test(userAgent);
  const app = known ? known[1] : isSafari ? "Safari" : "";
  return { apple: true, app, label: `${app || "in-app browser"}, ${device}` };
}

/**
 * Message id that explains why the microphone could not be opened, from
 * the error `getUserMedia` threw, the site's microphone permission and
 * the browser. A refusal the browser remembers ("denied") is only fixed
 * in the settings; on iPhone a refusal often comes without any question,
 * from the system Settings or Safari's website settings, so it gets its
 * own steps instead of "tap again and allow".
 * @param {string} errorName - `DOMException.name` of the error.
 * @param {PermissionState | "unknown"} permission - Microphone permission
 *   after the error ("unknown" when the browser cannot tell).
 * @param {BrowserInfo} browser - From `describeBrowser`.
 * @param {boolean} [inAppleApp] - Opened from an iPhone's home screen,
 *   where there is no address bar and no site settings to go to.
 * @returns {string} Message id under `voice.`.
 */
export function microphoneErrorKey(errorName, permission, browser, inAppleApp = false) {
  if (errorName === "NotAllowedError" || errorName === "SecurityError") {
    if (inAppleApp) {
      return "voice.micDeniedAppleHome";
    }
    if (browser.apple) {
      if (!browser.app) {
        return "voice.micInApp";
      }
      // Safari's site settings sit under "aA"; Chrome, Firefox and Edge
      // keep them behind the icon left of the address.
      return browser.app === "Safari" ? "voice.micDeniedApple" : "voice.micDeniedAppleApp";
    }
    return permission === "denied" ? "voice.micBlocked" : "voice.micDenied";
  }
  if (errorName === "NotFoundError" || errorName === "OverconstrainedError") {
    return "voice.micMissing";
  }
  if (errorName === "NotReadableError" || errorName === "AbortError") {
    return "voice.micBusy";
  }
  return "voice.micFailed";
}
