/**
 * Language handling: language detection, interface text lookup and the
 * fallback rules for product names that miss a translation (SPEC.md, 4).
 *
 * Every function is pure except `loadTranslations`, which fetches files.
 * @module i18n
 */

// Types ----------------------------------------------------------------------

/** @typedef {"en" | "ca" | "es"} Language */

/**
 * Name of a product or category in one or more languages.
 * @typedef {Partial<Record<Language, string>>} LocalizedName
 */

/**
 * Interface strings of one language, keyed by message id.
 * @typedef {Record<string, string>} Translations
 */

// Constants ------------------------------------------------------------------

/** Languages the app supports, in switcher order. */
export const SUPPORTED_LANGUAGES = /** @type {readonly Language[]} */ (
  Object.freeze(["en", "ca", "es"])
);

/** Language used when the browser asks for none of the supported ones. */
export const DEFAULT_LANGUAGE = /** @type {Language} */ ("en");

/** Order in which other languages are tried when a name is missing. */
const NAME_FALLBACK_ORDER = /** @type {readonly Language[]} */ (
  Object.freeze(["ca", "es", "en"])
);

/** Each language's own name, shown in the language switchers. */
export const LANGUAGE_LABELS = /** @type {Readonly<Record<Language, string>>} */ (
  Object.freeze({ en: "English", ca: "Català", es: "Español" })
);

/** Short codes shown on the language switcher buttons. */
export const LANGUAGE_CODES = /** @type {Readonly<Record<Language, string>>} */ (
  Object.freeze({ en: "EN", ca: "CA", es: "ES" })
);

// Language detection ---------------------------------------------------------

/**
 * Check whether a value is one of the supported language codes.
 * @param {unknown} value - Value to check.
 * @returns {value is Language} True when the value is a supported language.
 */
export function isSupportedLanguage(value) {
  return SUPPORTED_LANGUAGES.includes(/** @type {Language} */ (value));
}

/**
 * Pick the interface language from the browser's preferred languages.
 * @param {readonly string[]} browserLanguages - BCP 47 tags, most preferred
 *   first (e.g. `navigator.languages`).
 * @returns {Language} First supported match, or English.
 */
export function detectLanguage(browserLanguages) {
  for (const tag of browserLanguages) {
    const baseLanguage = tag.toLowerCase().split("-")[0];
    if (isSupportedLanguage(baseLanguage)) {
      return baseLanguage;
    }
  }
  return DEFAULT_LANGUAGE;
}

// Interface text -------------------------------------------------------------

/**
 * Fetch the interface strings of every supported language.
 *
 * All languages are loaded up front because the shopping list text can be
 * in a different language from the interface.
 * @returns {Promise<Record<Language, Translations>>} Strings per language.
 */
export async function loadTranslations() {
  const entries = await Promise.all(
    SUPPORTED_LANGUAGES.map(async (language) => {
      const response = await fetch(`i18n/${language}.json`);
      if (!response.ok) {
        throw new Error(`Could not load i18n/${language}.json`);
      }
      return [language, await response.json()];
    }),
  );
  return /** @type {Record<Language, Translations>} */ (
    Object.fromEntries(entries)
  );
}

/**
 * Look up an interface string and fill in its `{placeholders}`.
 * @param {Translations} translations - Strings of one language.
 * @param {string} key - Message id, e.g. `"list.copy"`.
 * @param {Record<string, string | number>} [params] - Values for the
 *   placeholders, e.g. `{ count: 3 }`.
 * @returns {string} The text, or the key itself when it is missing.
 */
export function translate(translations, key, params = {}) {
  const template = translations[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (placeholder, name) =>
    name in params ? String(params[name]) : placeholder,
  );
}

/**
 * Greeting shown at the top of the page: with the account's name when
 * there is one (alpha), otherwise a plain greeting (guest mode).
 * @param {Translations} translations - Strings of one language.
 * @param {string | null | undefined} name - Display name, or none.
 * @returns {string} For example "Hello Josep" or "Hello".
 */
export function greetingText(translations, name) {
  const trimmed = name?.trim() ?? "";
  return trimmed
    ? translate(translations, "greeting.named", { name: trimmed })
    : translate(translations, "greeting.guest");
}

// Product and category names -------------------------------------------------

/**
 * Get a name in the requested language, falling back to other languages.
 *
 * Order: requested language, the language the item was created in, then
 * Catalan, Spanish and English (SPEC.md, 4).
 * @param {LocalizedName} name - Name in one or more languages.
 * @param {Language} language - Requested language.
 * @param {Language} [createdIn] - Language the item was created in.
 * @returns {string} The best available name, or "" when there is none.
 */
export function localizedName(name, language, createdIn) {
  const candidates = [language, createdIn, ...NAME_FALLBACK_ORDER];
  for (const candidate of candidates) {
    const value = candidate ? name[candidate]?.trim() : "";
    if (value) {
      return value;
    }
  }
  return "";
}

/**
 * Write the first letter in upper case ("whole" → "Whole"), for variant
 * names, which are stored as they read in the middle of a list line.
 * @param {string} text - Text to change.
 * @param {Language} language - Language of the text (for its case rules).
 * @returns {string} Text starting with a capital letter.
 */
export function capitalizeFirst(text, language) {
  return text.charAt(0).toLocaleUpperCase(language) + text.slice(1);
}

/**
 * Normalise text for search and duplicate checks: lower case, no accents,
 * no surrounding spaces ("  Plàtans " → "platans").
 * @param {string} text - Text to normalise.
 * @returns {string} Normalised text.
 */
export function normalizeForComparison(text) {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}
