/**
 * Households of the alpha backend: people who share one checklist and one
 * current list (docs/ALPHA_BACKEND_PLAN.md, 4.6). Pure helpers used by both
 * the app and the server.
 * @module household
 */

// Types ----------------------------------------------------------------------

/**
 * A member of a household, as the app sees it.
 * @typedef {object} Member
 * @property {string} id - User id.
 * @property {string} displayName - Name chosen by the owner, e.g. "Anna".
 */

// Initials -------------------------------------------------------------------

/**
 * Short marks shown next to items another member ticked ("A" for Anna).
 *
 * One letter when it is enough to tell members apart; two letters for
 * members whose first letters clash ("An" and "Al" for Anna and Albert).
 * @param {Member[]} members - Household members.
 * @returns {Record<string, string>} Initials by user id.
 */
export function memberInitials(members) {
  const firstLetters = members.map((member) => leadingLetters(member.displayName, 1));
  /** @type {Record<string, string>} */
  const initials = {};
  members.forEach((member, index) => {
    const letter = firstLetters[index];
    const clashes = firstLetters.filter((other) => other === letter).length > 1;
    initials[member.id] = clashes ? leadingLetters(member.displayName, 2) : letter;
  });
  return initials;
}

/**
 * First letters of a name, the first one in upper case.
 * @param {string} name - Display name.
 * @param {number} count - How many letters.
 * @returns {string} E.g. "A" or "An"; "?" for an empty name.
 */
function leadingLetters(name, count) {
  // Array.from splits by code point, so an accented or emoji first letter
  // is not cut in half.
  const letters = Array.from(name.trim()).slice(0, count);
  if (letters.length === 0) {
    return "?";
  }
  return letters[0].toUpperCase() + letters.slice(1).join("").toLowerCase();
}
