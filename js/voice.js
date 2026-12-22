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
  formatItemLine,
  lineKey,
  linesOfProduct,
  MAX_COMMENT_LENGTH,
  sanitizeTicked,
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
 * @property {string} fromVariantId - With `set`: the kind it has now, when
 *   the person asks to change it into another ("" otherwise).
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
        required: ["op", "productId", "newName", "categoryId", "variantId", "fromVariantId", "quantity", "comment", "heard"],
        properties: {
          op: { type: "string", enum: ["add", "remove", "set"] },
          productId: { type: "string" },
          newName: { type: "string" },
          categoryId: { type: "string" },
          variantId: { type: "string" },
          fromVariantId: { type: "string" },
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
 * What an action does to the lines of its product.
 * @typedef {object} LineTarget
 * @property {string} variantId - Kind of the resulting line.
 * @property {[string, ListItem] | null} source - Line on the current list
 *   that it changes (its key and item), or null for a new line.
 */

/**
 * Find the line an `add` or `set` of a known product is about.
 *
 * Adding a kind that is not on the list makes a line of its own ("add
 * skimmed milk" keeps the whole milk), except when the product is there as
 * "Any type": then the person is saying which one. Only `set` ("change the
 * whole milk to skimmed") turns one kind into another.
 * @param {ProposedAction} action - Cleaned action.
 * @param {Product} product - The product.
 * @param {[string, ListItem][]} lines - Its lines on the current list.
 * @param {Map<string, string>} usedBy - Lines an earlier action of the same
 *   request already changes, with the key each one ends up as.
 * @returns {LineTarget | null} The target, or null when the product has
 *   several kinds on the list and it is not clear which one is meant.
 */
function findTarget(action, product, lines, usedBy) {
  const { variantId } = action;
  const from = action.op === "set"
    ? lines.find(([, item]) => action.fromVariantId !== "" && item.variantId === action.fromVariantId)
    : undefined;
  if (from) {
    return { variantId: variantId || from[1].variantId, source: from };
  }
  if (variantId === "") {
    if (lines.length === 0) {
      return { variantId: "", source: null };
    }
    const any = lines.find(([, item]) => item.variantId === "");
    const source = any ?? (lines.length === 1 ? lines[0] : null);
    return source && { variantId: source[1].variantId, source };
  }

  const same = lines.find(([, item]) => item.variantId === variantId);
  if (same) {
    return { variantId, source: same };
  }
  // "Normal and compost bags" with "Garbage bags" on the list: the first
  // kind takes that line, the second gets its own.
  const key = lineKey(product.id, variantId);
  const isFree = (/** @type {[string, ListItem]} */ [lineId]) => (usedBy.get(lineId) ?? key) === key;
  const any = lines.find((line) => line[1].variantId === "" && isFree(line));
  if (any) {
    return { variantId, source: any };
  }
  if (action.op === "set" && lines.length > 0) {
    return lines.length === 1 && isFree(lines[0]) ? { variantId, source: lines[0] } : null;
  }
  return { variantId, source: null };
}

/**
 * The confirmation-sheet line for an `add` or `set` of a known product.
 * @param {ProposedAction} action - Cleaned action.
 * @param {Product} product - The product.
 * @param {LineTarget} target - What it changes.
 * @param {ListItem | undefined} replaced - Another line on the list that
 *   already has the resulting kind; the two become one.
 * @param {boolean} inChecklist - In the household's checklist.
 * @returns {VoiceLine} The line.
 */
function addOrSetLine(action, product, { variantId, source }, replaced, inChecklist) {
  const current = source?.[1];
  const saidQuantity = action.quantity > 0 ? clampQuantity(action.quantity) : 0;
  /** @type {ListItem} */
  const item = {
    quantity: saidQuantity || clampQuantity((current?.quantity ?? 1) + (replaced?.quantity ?? 0)),
    variantId,
    comment: action.comment || current?.comment || replaced?.comment || "",
  };
  const line = {
    heard: action.heard,
    productId: product.id,
    name: product.name,
    item,
    variantName: variantName(product, variantId),
  };
  if (!current) {
    return { kind: "add", ...line, fromCatalogue: !inChecklist };
  }
  if (sameItem(item, current)) {
    return { kind: "already", ...line };
  }
  return {
    kind: "change",
    ...line,
    previous: { quantity: current.quantity, variantId: current.variantId, comment: current.comment },
    previousVariantName: variantName(product, current.variantId),
  };
}

/**
 * The lines for a `remove` of a known product: the kind said, or every
 * line of the product when none was.
 * @param {ProposedAction} action - Cleaned action.
 * @param {Product} product - The product.
 * @param {[string, ListItem][]} lines - Its lines on the current list.
 * @returns {VoiceLine[]} One line each; `unclear` when it is not there.
 */
function removeLines(action, product, lines) {
  const base = { heard: action.heard, productId: product.id, name: product.name };
  const exact = lines.filter(([, item]) => item.variantId === action.variantId);
  // "Remove the whole milk" also means a milk without a kind.
  const any = lines.filter(([, item]) => item.variantId === "");
  const wanted = action.variantId === "" ? lines : exact.length > 0 ? exact : any;
  if (wanted.length === 0) {
    return [{ kind: "unclear", ...base, variantName: variantName(product, action.variantId), reason: "notOnList" }];
  }
  return wanted.map(([, item]) => ({
    kind: "remove",
    ...base,
    item: { quantity: item.quantity, variantId: item.variantId, comment: item.comment },
    variantName: variantName(product, item.variantId),
  }));
}

/**
 * Join two additions of one line that differ in their comment, so neither
 * is lost: "normal bags and two compost ones", for a product without
 * kinds, becomes 3 × Bags (1 normal, 2 compost).
 * @param {ProposedAction[]} actions - Additions of the same line.
 * @returns {ProposedAction} One action for all of them.
 */
function joinActions(actions) {
  const quantities = actions.map((action) => clampQuantity(action.quantity || 1));
  const showQuantities = quantities.some((quantity) => quantity > 1);
  const parts = actions.map((action, index) => (showQuantities ? `${quantities[index]} ${action.comment}` : action.comment));
  return {
    ...actions[0],
    quantity: clampQuantity(quantities.reduce((sum, quantity) => sum + quantity, 0)),
    comment: cleanText(parts.join(", "), MAX_COMMENT_LENGTH),
    heard: cleanText(actions.map((action) => action.heard).filter(Boolean).join(", "), MAX_HEARD_LENGTH),
  };
}

/**
 * Turn Claude's proposal into confirmation-sheet lines, trusting nothing:
 * unknown products become `unclear` (or `new` when Claude gave a name),
 * unknown kinds are dropped, quantities are clamped to 1–99 and comments
 * cut to the app's length. Each kind of a product is a line of its own.
 * When one line appears twice, the later action wins, unless both add it
 * with different comments: then they are joined.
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
  /** @type {Map<string, VoiceLine>} */
  const byLine = new Map();
  /** @type {(VoiceLine | string)[]} */
  const order = [];
  /** @type {Map<string, string>} */
  const usedBy = new Map();
  /** @type {Map<string, ProposedAction[]>} */
  const additions = new Map();
  const ticked = sanitizeTicked(items);

  /**
   * Keep the line for a key, in the place where the key was first said.
   * @param {string} key - Line key.
   * @param {VoiceLine} line - Line.
   */
  const putLine = (key, line) => {
    if (!byLine.has(key)) {
      order.push(key);
    }
    byLine.set(key, line);
  };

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
      fromVariantId: cleanText(rawAction.fromVariantId, 80),
      quantity: Number.isFinite(rawAction.quantity) ? Number(rawAction.quantity) : 0,
      comment: cleanText(rawAction.comment, MAX_COMMENT_LENGTH),
      heard: cleanText(rawAction.heard, MAX_HEARD_LENGTH),
    };
    const product = productsById.get(action.productId);
    if (!product) {
      const line = action.newName && action.op !== "remove"
        ? { kind: /** @type {const} */ ("new"), heard: action.heard, newName: action.newName,
            categoryId: categories.has(action.categoryId) ? action.categoryId : FALLBACK_CATEGORY_ID,
            item: { quantity: action.quantity > 0 ? clampQuantity(action.quantity) : 1, variantId: "", comment: action.comment } }
        : { kind: /** @type {const} */ ("unclear"), heard: action.heard || action.newName, reason: "unknownProduct" };
      order.push(line);
      continue;
    }
    // A kind the product does not have becomes "not said".
    action.variantId = findVariant(product, action.variantId) ? action.variantId : "";
    const lines = linesOfProduct(ticked, product);
    if (action.op === "remove") {
      for (const line of removeLines(action, product, lines)) {
        putLine(lineKey(product.id, line.item?.variantId ?? action.variantId), line);
      }
      continue;
    }

    const target = findTarget(action, product, lines, usedBy);
    if (!target) {
      const isAlready = action.op === "add" && action.quantity <= 0 && action.comment === "";
      if (!isAlready) {
        order.push({ kind: "unclear", heard: action.heard, productId: product.id, name: product.name, reason: "whichKind" });
        continue;
      }
      // "Milk", with whole and skimmed on the list: both are there.
      for (const [key, item] of lines) {
        putLine(key, { kind: "already", heard: action.heard, productId: product.id, name: product.name, item,
          variantName: variantName(product, item.variantId) });
      }
      continue;
    }
    const key = lineKey(product.id, target.variantId);
    const sourceKey = target.source?.[0] ?? key;
    usedBy.set(sourceKey, key);
    const earlier = action.op === "add" ? additions.get(key) ?? [] : [];
    const isJoined = earlier.length > 0 && action.comment !== "" &&
      earlier.every((other) => other.comment !== "" && other.comment !== action.comment);
    const joined = isJoined ? [...earlier, action] : [action];
    additions.set(key, action.op === "add" ? joined : []);
    const replaced = sourceKey === key ? undefined : ticked[key];
    putLine(key, addOrSetLine(isJoined ? joinActions(joined) : action, product, target, replaced, checklist.has(product.id)));
  }

  for (const entry of Array.isArray(raw?.unclear) ? raw.unclear : []) {
    const heard = cleanText(entry?.heard, MAX_HEARD_LENGTH);
    if (heard) {
      const line = { kind: /** @type {const} */ ("unclear"), heard, reason: cleanText(entry?.reason, MAX_HEARD_LENGTH) };
      order.push(line);
    }
  }

  return order
    .map((entry) => (typeof entry === "string" ? /** @type {VoiceLine} */ (byLine.get(entry)) : entry))
    .slice(0, MAX_VOICE_LINES);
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
    case "remove":
      return { icon, text: t("voice.lineRemove", { name: nameWithKind }), note: "" };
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
 * @returns {string} Message id under `voice.`.
 */
export function microphoneErrorKey(errorName, permission, browser) {
  if (errorName === "NotAllowedError" || errorName === "SecurityError") {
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
