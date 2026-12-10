/**
 * Client of the alpha backend's JSON API (docs/ALPHA_BACKEND_PLAN.md,
 * section 5). URLs are relative, so the same code works on the alpha
 * address and does nothing harmful on GitHub Pages, where every call fails
 * and the app runs as the static pre-alpha deployment.
 * @module api
 */

// Types ----------------------------------------------------------------------

/**
 * Answer of the API.
 * @typedef {object} ApiResponse
 * @property {number} status - HTTP status (304 for "nothing new").
 * @property {any} body - Parsed JSON body (null when empty).
 */

/**
 * How the app should run, found out at start-up. `static` is the static
 * pre-alpha deployment (GitHub Pages, no backend). On the alpha address
 * there is no guest mode: without a session the app shows the welcome
 * screen, with `error` when the server could not be reached.
 * @typedef {{ mode: "account", me: any }
 *   | { mode: "welcome", error?: string }
 *   | { mode: "static" }
 *   | { mode: "offline" }} BackendStatus
 */

// Constants ------------------------------------------------------------------

const API_BASE = "api/v1/";

// Errors ---------------------------------------------------------------------

/**
 * An error answer of the API, with its stable code (e.g. "duplicate").
 */
export class ApiError extends Error {
  /**
   * @param {number} status - HTTP status.
   * @param {string} code - Error code from the server.
   * @param {any} body - Full error body.
   */
  constructor(status, code, body) {
    super(`${status} ${code}`);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/**
 * The request did not reach the server (offline, server down...).
 */
export class NetworkError extends Error {}

/**
 * Something answered, but not the API: the app is not on the alpha (e.g.
 * GitHub Pages answers with its 404 page).
 */
export class NoBackendError extends Error {}

// Requests -------------------------------------------------------------------

/**
 * Call the API.
 * @param {string} method - HTTP method.
 * @param {string} path - Path after `api/v1/`, e.g. `list?since=3`.
 * @param {unknown} [body] - JSON body for writes.
 * @returns {Promise<ApiResponse>} The answer (2xx or 304).
 * @throws {ApiError} For error answers of the API.
 * @throws {NetworkError} When the server could not be reached.
 * @throws {NoBackendError} When what answered is not the API.
 */
export async function apiRequest(method, path, body) {
  /** @type {RequestInit} */
  const init = { method, credentials: "same-origin", headers: {} };
  if (method !== "GET") {
    // JSON content type on every write: the server refuses writes without
    // it, which protects against cross-site forms.
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body ?? {});
  }
  let response;
  try {
    response = await fetch(API_BASE + path, init);
  } catch (error) {
    throw new NetworkError(String(error));
  }
  if (response.status === 304) {
    return { status: 304, body: null };
  }
  const isJson = (response.headers.get("content-type") ?? "").includes("application/json");
  if (!isJson) {
    throw new NoBackendError(`Not the API (${response.status})`);
  }
  const data = await response.json();
  if (!response.ok) {
    throw new ApiError(response.status, data?.error ?? "unknown", data);
  }
  return { status: response.status, body: data };
}

// Start-up -------------------------------------------------------------------

/**
 * Find out whether the app runs on the alpha and who is logged in.
 * @param {boolean} hasAccountCache - This device was logged in before, so
 *   a network failure means "offline", not "no backend".
 * @returns {Promise<BackendStatus>} How to run.
 */
export async function detectBackend(hasAccountCache) {
  // The production app on GitHub Pages has no backend: do not even ask, so
  // it behaves exactly as before the alpha existed.
  if (location.hostname.endsWith("github.io")) {
    return { mode: "static" };
  }
  try {
    const { body } = await apiRequest("GET", "me");
    return { mode: "account", me: body };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { mode: "welcome" };
    }
    if (error instanceof NetworkError && hasAccountCache) {
      return { mode: "offline" };
    }
    // What answered is not the API (e.g. `python3 -m http.server` while
    // developing): run like the static pre-alpha deployment.
    if (error instanceof NoBackendError) {
      return { mode: "static" };
    }
    // The alpha needs an account (no guest mode for now), so a server that
    // cannot be reached leaves the person on the welcome screen.
    return { mode: "welcome", error: "welcome.unreachable" };
  }
}

/**
 * Read a personal key (`#key=…`) or sharing code (`#link=…`) from the
 * address. These live after `#` so browsers never send them to servers.
 * @param {string} hash - `location.hash`.
 * @returns {{ key: string | null, linkCode: string | null }} What was found.
 */
export function readHashParams(hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  return { key: params.get("key"), linkCode: params.get("link") };
}

/**
 * Pull the key out of a pasted personal link (or a bare key).
 * @param {string} text - Pasted text.
 * @returns {string | null} The key, or null when none is found.
 */
export function keyFromPastedLink(text) {
  const trimmed = text.trim();
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex !== -1) {
    return readHashParams(trimmed.slice(hashIndex)).key;
  }
  return /^[\w-]{20,100}$/.test(trimmed) ? trimmed : null;
}
