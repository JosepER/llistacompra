/**
 * Random keys and hashes, with the Web Crypto API that both Workers and
 * Node (version 20 or newer) provide.
 * @module server/crypto
 */

// Keys -----------------------------------------------------------------------

/** Bytes of randomness in personal keys, session tokens and link codes. */
const KEY_BYTES = 32;

/**
 * Make an unguessable random key: 32 random bytes in base64url (43
 * characters), safe in URLs and cookies.
 * @returns {string} The key.
 */
export function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  return toBase64Url(bytes);
}

/**
 * Make a random id for users, households and other documents.
 * @returns {string} A UUID.
 */
export function randomId() {
  return crypto.randomUUID();
}

/**
 * SHA-256 of a text, in hex. Only hashes of keys, tokens and codes are
 * stored, so a database leak gives no working links or sessions.
 * @param {string} text - Key, token or code.
 * @returns {Promise<string>} 64 hex characters.
 */
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Encode bytes as base64url without padding.
 * @param {Uint8Array} bytes - Bytes.
 * @returns {string} Encoded text.
 */
function toBase64Url(bytes) {
  const binary = String.fromCharCode(...bytes);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
