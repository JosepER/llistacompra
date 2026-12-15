/**
 * The JSON API under `api/v1/` (docs/ALPHA_BACKEND_PLAN.md, section 5):
 * routing, session check and error handling. Route handlers live in
 * routes/; they receive a context with the database, so tests can call
 * `handleApi` with the in-memory database and no network.
 * @module server/app
 */

import { checkSameOrigin, errorResponse, HttpError, json, readCookie, readJsonBody, SESSION_COOKIE, SESSION_LIFETIME_MS, sessionCookie } from "./http.js";
import { sha256Hex } from "./crypto.js";
import { col } from "./store.js";
import { authRoutes } from "./routes/auth.js";
import { meRoutes } from "./routes/me.js";
import { catalogueRoutes } from "./routes/catalogue.js";
import { listRoutes } from "./routes/list.js";
import { householdRoutes } from "./routes/household.js";
import { guestRoutes } from "./routes/guests.js";
import { adminRoutes } from "./routes/admin.js";
import { curationRoutes, DEFAULT_CURATION_SERVICES } from "./routes/curation.js";
import { DEFAULT_VOICE_SERVICES, voiceRoutes } from "./routes/voice.js";
import { savedListRoutes } from "./routes/saved-lists.js";
import { logRoutes } from "./routes/logs.js";
import { errorWhere, logRequest, recordError } from "./log.js";

// Types ----------------------------------------------------------------------

/** @typedef {Record<string, any>} Doc */

/**
 * Everything a route handler gets.
 * @typedef {object} Context
 * @property {import("./store.js").Db} db - Database.
 * @property {Record<string, any>} env - Worker env (secrets, bindings).
 * @property {Request} request - The request.
 * @property {URL} url - Parsed request URL.
 * @property {string} origin - Address of the alpha, for links.
 * @property {Date} now - Time of the request.
 * @property {Record<string, string>} params - Path parameters (`:id`).
 * @property {Record<string, any>} body - Parsed JSON body ({} for GET).
 * @property {Doc | null} user - Logged-in user (null on public routes).
 * @property {Doc | null} session - Current session (null on public routes).
 * @property {string[]} setCookies - Set-Cookie headers to add.
 * @property {import("./routes/voice.js").VoiceServices &
 *   Partial<import("./routes/curation.js").CurationServices>} services -
 *   Speech to text and Claude (fakes in tests).
 */

/**
 * A route: method, path pattern under `api/v1/`, who may call it, handler.
 * @typedef {object} Route
 * @property {string} method - HTTP method.
 * @property {string} path - Pattern such as `list/items/:productId`.
 * @property {"public" | "user" | "admin"} access - Who may call it.
 * @property {(ctx: Context) => Promise<Response | unknown>} handler -
 *   Returns a Response, or a value sent as JSON with status 200.
 */

// Constants ------------------------------------------------------------------

export const API_PREFIX = "/api/v1/";

/** Renew the session (and lastSeenAt) at most once a day. */
const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

/** @type {Route[]} */
const ROUTES = [
  { method: "GET", path: "health", access: "public", handler: health },
  ...authRoutes,
  ...meRoutes,
  ...catalogueRoutes,
  ...listRoutes,
  ...householdRoutes,
  ...guestRoutes,
  ...savedListRoutes,
  ...adminRoutes,
  ...voiceRoutes,
  ...curationRoutes,
  ...logRoutes,
];

/** The real outside services; tests pass fakes. */
const DEFAULT_SERVICES = Object.freeze({ ...DEFAULT_VOICE_SERVICES, ...DEFAULT_CURATION_SERVICES });

// Routing --------------------------------------------------------------------

/**
 * Match a path against a route pattern.
 * @param {string} pattern - E.g. `list/items/:productId`.
 * @param {string} path - Request path after `api/v1/`.
 * @returns {Record<string, string> | null} Parameters, or null.
 */
export function matchPath(pattern, path) {
  const patternParts = pattern.split("/");
  const pathParts = path.split("/");
  if (patternParts.length !== pathParts.length) {
    return null;
  }
  /** @type {Record<string, string>} */
  const params = {};
  for (const [index, part] of patternParts.entries()) {
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(pathParts[index]);
    } else if (part !== pathParts[index]) {
      return null;
    }
  }
  return params;
}

/**
 * Find the route of a request.
 * @param {string} method - HTTP method.
 * @param {string} path - Path after `api/v1/`.
 * @returns {{ route: Route, params: Record<string, string> } | null} The
 *   route and its parameters, or null.
 */
function findRoute(method, path) {
  for (const route of ROUTES) {
    const params = matchPath(route.path, path);
    if (params && route.method === method) {
      return { route, params };
    }
  }
  return null;
}

// Sessions -------------------------------------------------------------------

/**
 * Find the user of the request's session cookie, renewing the session
 * once a day so active people stay logged in.
 * @param {Context} ctx - Request context (gets `user` and `session`).
 * @returns {Promise<void>}
 * @throws {HttpError} 401 when there is no valid session.
 */
async function authenticate(ctx) {
  const token = readCookie(ctx.request, SESSION_COOKIE);
  if (!token) {
    throw new HttpError(401, "not_logged_in", "No session");
  }
  const session = await col(ctx.db, "sessions").findOne({
    _id: await sha256Hex(token),
    expiresAt: { $gt: ctx.now },
  });
  const user = session ? await col(ctx.db, "users").findOne({ _id: session.userId }) : null;
  if (!session || !user) {
    ctx.setCookies.push(sessionCookie(ctx.request, "", 0));
    throw new HttpError(401, "not_logged_in", "Session expired");
  }
  if (ctx.now.getTime() - new Date(session.lastUsedAt).getTime() > SESSION_RENEW_AFTER_MS) {
    const expiresAt = new Date(ctx.now.getTime() + SESSION_LIFETIME_MS);
    await col(ctx.db, "sessions").updateOne({ _id: session._id }, { $set: { lastUsedAt: ctx.now, expiresAt } });
    await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { lastSeenAt: ctx.now } });
    ctx.setCookies.push(sessionCookie(ctx.request, token, SESSION_LIFETIME_MS / 1000));
  }
  ctx.session = session;
  ctx.user = user;
}

// Handler --------------------------------------------------------------------

/**
 * Answer one API request.
 * @param {Request} request - The request (its path starts with `/api/v1/`).
 * @param {object} options - Dependencies.
 * @param {import("./store.js").Db} options.db - Database.
 * @param {Record<string, any>} [options.env] - Worker env.
 * @param {Date} [options.now] - Current time (tests pass a fixed one).
 * @param {Record<string, Function>} [options.services] - Speech to text
 *   and Claude (tests pass fakes).
 * @returns {Promise<Response>} The response.
 */
export async function handleApi(request, { db, env = {}, now = new Date(), services = DEFAULT_SERVICES }) {
  const url = new URL(request.url);
  const path = url.pathname.slice(API_PREFIX.length).replace(/\/$/, "");
  /** @type {Context} */
  const ctx = {
    db,
    env,
    request,
    url,
    origin: url.origin,
    now,
    params: {},
    body: {},
    user: null,
    session: null,
    setCookies: [],
    services,
  };

  const started = Date.now();
  /** @type {Route | null} */
  let route = null;
  let response;
  try {
    const found = findRoute(request.method, path);
    route = found?.route ?? null;
    if (!found) {
      throw new HttpError(404, "not_found", `No route ${request.method} ${path}`);
    }
    checkSameOrigin(request);
    ctx.params = found.params;
    if (request.method !== "GET") {
      ctx.body = await readJsonBody(request);
    }
    if (found.route.access !== "public") {
      await authenticate(ctx);
    }
    if (found.route.access === "admin" && ctx.user?.role !== "admin") {
      throw new HttpError(403, "forbidden", "Admins only");
    }
    const result = await found.route.handler(ctx);
    response = result instanceof Response ? result : json(result);
  } catch (error) {
    if (!(error instanceof HttpError)) {
      await recordError(db, now, {
        source: "server",
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        where: `${request.method} ${route?.path ?? "?"} · ${errorWhere(error)}`,
        user: ctx.user?._id ?? null,
      });
    }
    response = errorResponse(
      error instanceof HttpError ? error : new HttpError(500, "server_error", "Something went wrong"),
    );
  }
  // The route pattern, not the raw path: ids stay out of the logs, and
  // Cloudflare's log view can group by it.
  logRequest({
    method: request.method,
    route: route?.path ?? "unknown",
    status: response.status,
    ms: Date.now() - started,
    user: ctx.user?._id ?? null,
    error: response.status >= 400 ? await errorCode(response) : undefined,
  });
  for (const cookie of ctx.setCookies) {
    response.headers.append("set-cookie", cookie);
  }
  return response;
}

/**
 * The error code of an error response, for the request line.
 * @param {Response} response - An error response of `errorResponse`.
 * @returns {Promise<string | undefined>} Its `error` field.
 */
async function errorCode(response) {
  try {
    return (await response.clone().json()).error;
  } catch {
    return undefined;
  }
}

// Health ---------------------------------------------------------------------

/**
 * `GET health`: says the API is up and the database answers. The app also
 * uses the API's presence to know it is on the alpha (plan, section 3).
 * @param {Context} ctx - Request context.
 * @returns {Promise<{ ok: true }>} Status.
 */
async function health(ctx) {
  await col(ctx.db, "categories").countDocuments({});
  return { ok: true };
}
