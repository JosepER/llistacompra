/**
 * HTTP helpers of the API: JSON responses, errors, request bodies, cookies
 * and the cross-site request check.
 * @module server/http
 */

// Errors ---------------------------------------------------------------------

/**
 * An error the API sends to the app as `{ error, message }` with a status.
 * The app translates `error` codes through its i18n files.
 */
export class HttpError extends Error {
  /**
   * @param {number} status - HTTP status.
   * @param {string} code - Stable error code, e.g. "not_found".
   * @param {string} [message] - English explanation for developers.
   * @param {Record<string, unknown>} [details] - Extra fields for the app.
   */
  constructor(status, code, message = code, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Responses ------------------------------------------------------------------

/**
 * A JSON response that is never cached (it holds personal data).
 * @param {unknown} body - Response body.
 * @param {number} [status] - HTTP status (200 by default).
 * @param {Record<string, string>} [headers] - Extra headers.
 * @returns {Response} The response.
 */
export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

/**
 * The response for an error.
 * @param {HttpError} error - The error.
 * @returns {Response} JSON error response.
 */
export function errorResponse(error) {
  return json({ ...error.details, error: error.code, message: error.message }, error.status);
}

// Requests -------------------------------------------------------------------

/** Largest request body accepted (a catalogue import is the biggest). */
export const MAX_BODY_BYTES = 1_000_000;

/**
 * Read a JSON object body.
 * @param {Request} request - The request.
 * @returns {Promise<Record<string, any>>} The parsed object ({} when empty).
 * @throws {HttpError} 413 when too large, 400 when not a JSON object.
 */
export async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new HttpError(413, "too_large", "Request body is too large");
  }
  if (text.trim() === "") {
    return {};
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, "bad_json", "Body is not valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "bad_json", "Body must be a JSON object");
  }
  return body;
}

/**
 * Refuse requests that change data unless they come from the app itself:
 * they must be JSON (a plain HTML form cannot send that) and, when the
 * browser says where they come from, from the same origin. Together with
 * the SameSite cookie this blocks cross-site request forgery.
 * @param {Request} request - The request.
 * @returns {void}
 * @throws {HttpError} 403 for a cross-site or non-JSON write.
 */
export function checkSameOrigin(request) {
  if (request.method === "GET" || request.method === "HEAD") {
    return;
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("application/json")) {
    throw new HttpError(403, "forbidden", "Writes must be sent as application/json");
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== new URL(request.url).origin) {
    throw new HttpError(403, "forbidden", "Cross-site request refused");
  }
}

// Cookies --------------------------------------------------------------------

/** Sessions last a year and are renewed on use (plan, 6.1). */
export const SESSION_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

/** Name of the session cookie. */
export const SESSION_COOKIE = "lc_session";

/**
 * Read one cookie from a request.
 * @param {Request} request - The request.
 * @param {string} name - Cookie name.
 * @returns {string | null} Its value, or null.
 */
export function readCookie(request, name) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      return rest.join("=");
    }
  }
  return null;
}

/**
 * Build the Set-Cookie header of the session cookie.
 * @param {Request} request - The request (its scheme decides `Secure`).
 * @param {string} value - Token, or "" to delete the cookie.
 * @param {number} maxAgeSeconds - Lifetime (0 deletes it).
 * @returns {string} Header value.
 */
export function sessionCookie(request, value, maxAgeSeconds) {
  // Secure would stop the cookie on the local http:// server; the alpha
  // itself is always served over HTTPS.
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}
