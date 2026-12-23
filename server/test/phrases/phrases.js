/**
 * Phrases people say, for `npm run voice-check`: what is on the list, what
 * is said, and what the list must hold afterwards. They run against the
 * real Claude, so this checks the instructions too, not only the code.
 *
 * To add one that went wrong: copy its text from the admin page (Logs →
 * Voice), write it without names or anything private, and say what should
 * have happened.
 * @module server/test/phrases
 */

// Types ----------------------------------------------------------------------

/**
 * A line of a list.
 * @typedef {object} PhraseLine
 * @property {string[]} product - Product id, or several that will do (the
 *   shared catalogue has two products for garbage bags).
 * @property {string} [variantId] - Kind on the list before (`before`).
 * @property {string} [comment] - Comment on the list before (`before`).
 * @property {RegExp | null} [says] - What the kind or comment must say
 *   afterwards (`after`), without accents; null when it must have neither.
 * @property {number} [quantity] - How many (1 when left out).
 */

/**
 * One phrase to check.
 * @typedef {object} Phrase
 * @property {import("../../../js/i18n.js").Language} language - Language.
 * @property {string} text - What is said.
 * @property {PhraseLine[]} before - The list before.
 * @property {PhraseLine[]} after - The list afterwards, in any order.
 */

// Products -------------------------------------------------------------------

const BIN_BAGS = ["p-3fef2e46-de40-4fb7-92ed-495b5108b2c1"];
const BAGS = [...BIN_BAGS, "garbage-bags"];
const MILK = ["milk-brick"];
const EGGS = ["eggs"];
const BREAD = ["bread"];
const YOGHURT = ["yoghurt"];
const APPLES = ["apples"];

const WHOLE = /whole|sencera/;
const SKIMMED = /^skimmed|desnatada/;
const NORMAL = /normal/;
const ORGANIC = /compost|organi/;

const wholeMilk = (quantity = 1) => ({ product: MILK, variantId: "whole", quantity });
const skimmedMilk = (quantity = 1) => ({ product: MILK, variantId: "skimmed", quantity });
const organicBags = { product: BIN_BAGS, comment: "orgàniques" };

// Phrases --------------------------------------------------------------------

/** @type {Phrase[]} */
export const PHRASES = [
  // Repeating a product with another kind or comment
  { language: "ca", text: "Afegeix també bosses d'escombraries normals", before: [organicBags],
    after: [{ product: BIN_BAGS, says: ORGANIC }, { product: BAGS, says: NORMAL }] },
  { language: "ca", text: "Bosses d'escombraries normals i bosses d'escombraries orgàniques", before: [],
    after: [{ product: BAGS, says: NORMAL }, { product: BAGS, says: ORGANIC }] },
  { language: "es", text: "Añade bolsas de basura normales y dos de compost", before: [],
    after: [{ product: BAGS, says: NORMAL }, { product: BAGS, says: ORGANIC, quantity: 2 }] },
  { language: "en", text: "Add normal garbage bags and garbage bags for compost", before: [],
    after: [{ product: BAGS, says: NORMAL }, { product: BAGS, says: ORGANIC }] },
  { language: "ca", text: "Afegeix llet desnatada", before: [wholeMilk(2)],
    after: [{ product: MILK, says: WHOLE, quantity: 2 }, { product: MILK, says: SKIMMED }] },
  { language: "en", text: "We also need skimmed milk", before: [wholeMilk()],
    after: [{ product: MILK, says: WHOLE }, { product: MILK, says: SKIMMED }] },
  { language: "es", text: "Dos leches enteras y una desnatada", before: [],
    after: [{ product: MILK, says: WHOLE, quantity: 2 }, { product: MILK, says: SKIMMED }] },
  { language: "ca", text: "Posa també pomes per fer pastís", before: [{ product: APPLES, comment: "Golden", quantity: 4 }],
    after: [{ product: APPLES, says: /golden/, quantity: 4 }, { product: APPLES, says: /pastis/ }] },

  // Changing and removing one of several lines
  { language: "ca", text: "Canvia la llet sencera per desnatada", before: [wholeMilk(2)],
    after: [{ product: MILK, says: SKIMMED, quantity: 2 }] },
  { language: "en", text: "Make it three skimmed milks", before: [wholeMilk(), skimmedMilk()],
    after: [{ product: MILK, says: WHOLE }, { product: MILK, says: SKIMMED, quantity: 3 }] },
  { language: "es", text: "Quita la leche entera", before: [wholeMilk(), skimmedMilk()],
    after: [{ product: MILK, says: SKIMMED }] },
  { language: "ca", text: "Treu les bosses d'escombraries orgàniques", before: [organicBags, { product: BIN_BAGS, comment: "normals" }],
    after: [{ product: BIN_BAGS, says: NORMAL }] },
  { language: "es", text: "Pon tres bolsas de basura normales en vez de una",
    before: [organicBags, { product: BIN_BAGS, comment: "normals" }],
    after: [{ product: BIN_BAGS, says: ORGANIC }, { product: BIN_BAGS, says: NORMAL, quantity: 3 }] },
  { language: "en", text: "Take milk off the list", before: [wholeMilk(), skimmedMilk(), { product: EGGS }],
    after: [{ product: EGGS, says: null }] },

  // Plain requests, which must keep working
  { language: "ca", text: "Dotze ous i pa integral", before: [],
    after: [{ product: EGGS, says: null, quantity: 12 }, { product: BREAD, says: /wholemeal|integral/ }] },
  { language: "es", text: "Añade huevos", before: [{ product: EGGS }], after: [{ product: EGGS, says: null }] },
  { language: "en", text: "Greek yogurt and four plain ones", before: [],
    after: [{ product: YOGHURT, says: /greek|grec/ }, { product: YOGHURT, says: /natural|plain/, quantity: 4 }] },
  { language: "ca", text: "Vull sis ous en lloc de dotze", before: [{ product: EGGS, quantity: 12 }],
    after: [{ product: EGGS, says: null, quantity: 6 }] },
  { language: "es", text: "Leche entera, huevos y pan blanco", before: [skimmedMilk()],
    after: [{ product: MILK, says: SKIMMED }, { product: MILK, says: WHOLE }, { product: EGGS, says: null },
      { product: BREAD, says: /white|blanc/ }] },
  { language: "ca", text: "Quin temps farà demà?", before: [{ product: EGGS }], after: [{ product: EGGS, says: null }] },
];
