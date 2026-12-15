/**
 * Logging in with a personal link, and logging out (plan, section 6).
 * @module server/routes/auth
 */

import { randomId, randomKey, sha256Hex } from "../crypto.js";
import { HttpError, json, SESSION_LIFETIME_MS, sessionCookie } from "../http.js";
import { col } from "../store.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */

// Rate limit -----------------------------------------------------------------

/** Login attempts allowed per IP address and minute (plan, 6.3). */
export const LOGIN_ATTEMPTS_PER_MINUTE = 10;

/** @type {Map<string, { windowStart: number, count: number }>} */
const localAttempts = new Map();

/**
 * Count a login attempt and refuse it when there were too many. Uses
 * Cloudflare's rate-limiting binding when configured (`AUTH_LIMITER`);
 * otherwise a simple counter in memory, which is enough locally and still
 * slows down a flood hitting the same Worker instance.
 * @param {Context} ctx - Request context.
 * @returns {Promise<void>}
 * @throws {HttpError} 429 when over the limit.
 */
export async function checkLoginRate(ctx) {
  const ip = ctx.request.headers.get("cf-connecting-ip") ?? "local";
  if (ctx.env.AUTH_LIMITER) {
    const { success } = await ctx.env.AUTH_LIMITER.limit({ key: ip });
    if (!success) {
      throw new HttpError(429, "too_many_attempts", "Too many attempts, wait a minute");
    }
    return;
  }
  const minute = Math.floor(ctx.now.getTime() / 60_000);
  const entry = localAttempts.get(ip);
  if (!entry || entry.windowStart !== minute) {
    localAttempts.set(ip, { windowStart: minute, count: 1 });
    return;
  }
  entry.count += 1;
  if (entry.count > LOGIN_ATTEMPTS_PER_MINUTE) {
    throw new HttpError(429, "too_many_attempts", "Too many attempts, wait a minute");
  }
}

/**
 * A short description of the device, to tell sessions apart under "My
 * devices" ("iPhone", "Android", "Mac"...). The full user agent is not kept.
 * @param {string} userAgent - User-Agent header.
 * @returns {string} Device description.
 */
export function describeDevice(userAgent) {
  const known = [
    ["iPhone", "iPhone"],
    ["iPad", "iPad"],
    ["Android", "Android"],
    ["Windows", "Windows"],
    ["Macintosh", "Mac"],
    ["Linux", "Linux"],
  ];
  const device = known.find(([needle]) => userAgent.includes(needle))?.[1] ?? "Browser";
  const browser = /Firefox\//.test(userAgent)
    ? "Firefox"
    : /Edg\//.test(userAgent)
      ? "Edge"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : "";
  return browser ? `${device}, ${browser}` : device;
}

// Handlers -------------------------------------------------------------------

/**
 * `POST auth/key`: log in with the key of a personal link.
 * @param {Context} ctx - Request context; body `{ key }`.
 * @returns {Promise<object>} `{ displayName }`, with the session cookie.
 */
async function loginWithKey(ctx) {
  await checkLoginRate(ctx);
  const key = ctx.body.key;
  if (typeof key !== "string" || key.length < 20 || key.length > 100) {
    throw new HttpError(401, "bad_key", "This link is not valid");
  }
  const user = await col(ctx.db, "users").findOne({ "accessKey.hash": await sha256Hex(key) });
  if (!user) {
    throw new HttpError(401, "bad_key", "This link is not valid");
  }
  await startSession(ctx, user);
  return { displayName: user.displayName };
}

/**
 * Log a user in on this device: store a new session and queue its cookie
 * in `ctx.setCookies`.
 * @param {Context} ctx - Request context.
 * @param {Record<string, any>} user - User document.
 * @returns {Promise<void>}
 */
export async function startSession(ctx, user) {
  const token = randomKey();
  await col(ctx.db, "sessions").insertOne({
    _id: await sha256Hex(token),
    deviceId: randomId(),
    userId: user._id,
    userAgent: describeDevice(ctx.request.headers.get("user-agent") ?? ""),
    createdAt: ctx.now,
    lastUsedAt: ctx.now,
    expiresAt: new Date(ctx.now.getTime() + SESSION_LIFETIME_MS),
  });
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { lastSeenAt: ctx.now } });
  ctx.setCookies.push(sessionCookie(ctx.request, token, SESSION_LIFETIME_MS / 1000));
}

/**
 * `POST auth/logout`: end this device's session.
 * @param {Context} ctx - Request context.
 * @returns {Promise<Response>} `{ ok: true }` and a cookie that deletes the
 *   session cookie.
 */
async function logout(ctx) {
  await col(ctx.db, "sessions").deleteOne({ _id: ctx.session?._id });
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(ctx.request, "", 0) });
}

/** @type {Route[]} */
export const authRoutes = [
  { method: "POST", path: "auth/key", access: "public", handler: loginWithKey },
  { method: "POST", path: "auth/logout", access: "user", handler: logout },
];
