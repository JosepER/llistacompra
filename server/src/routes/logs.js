/**
 * Logs (docs/NEXT_STAGES_PLAN.md, stage 6): the app reports the errors it
 * catches, and the admin page reads the activity, error and voice logs.
 * Writing them is server/src/log.js's job; this module only reads them,
 * and takes in the app's error reports.
 * @module server/routes/logs
 */

import { HttpError, json } from "../http.js";
import { activityKind, recordError, redact } from "../log.js";
import { col } from "../store.js";
import { describeDevice } from "./auth.js";
import { currentUser } from "./me.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("../app.js").Context} Context */
/** @typedef {import("../app.js").Route} Route */
/** @typedef {Record<string, any>} Doc */

// Constants ------------------------------------------------------------------

/** Error reports per person per day: a page stuck in a loop must not fill
 * the database. */
export const CLIENT_ERRORS_PER_DAY = 10;

/** Entries per page of the activity and voice logs. */
export const LOG_PAGE_SIZE = 50;

/** Days of errors the admin page shows (the TTL index keeps 30). */
const ERROR_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Name shown for activity of an account that no longer exists. */
export const DELETED_ACCOUNT = "deleted account";

// Helpers --------------------------------------------------------------------

/**
 * Read the `before` query parameter: entries older than it are the next
 * page.
 * @param {Context} ctx - Request context.
 * @returns {Date | null} The time, or null for the first page.
 * @throws {HttpError} 400 when it is not a date.
 */
function readBefore(ctx) {
  const value = ctx.url.searchParams.get("before");
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, "bad_request", "before must be a date");
  }
  return date;
}

/**
 * Display names by short user id (logs keep the short id).
 * @param {Context} ctx - Request context.
 * @returns {Promise<Map<string, string>>} Short id → name.
 */
async function namesByShortId(ctx) {
  const users = await col(ctx.db, "users").find({}).toArray();
  return new Map(users.map((/** @type {Doc} */ user) => [String(user._id).slice(0, 8), user.displayName]));
}

/**
 * The name to show for a user id in a log, short or full.
 * @param {Map<string, string>} names - Short id → name.
 * @param {string | null | undefined} userId - Id in the entry.
 * @returns {string | null} Name, "deleted account", or null for nobody.
 */
function nameOf(names, userId) {
  if (!userId) {
    return null;
  }
  return names.get(String(userId).slice(0, 8)) ?? DELETED_ACCOUNT;
}

// App errors -----------------------------------------------------------------

/**
 * `POST logs/client-error`: the app reports an error it caught. Text is
 * cut and cleaned of anything that looks like a key; past today's
 * allowance reports are dropped without an error, so the app never loops
 * on a failing report.
 * @param {Context} ctx - Request context; body `{ message, where,
 *   appVersion }`.
 * @returns {Promise<Response>} 202 `{ ok, stored }`.
 */
async function reportClientError(ctx) {
  const user = currentUser(ctx);
  const message = typeof ctx.body.message === "string" ? ctx.body.message.trim() : "";
  if (!message) {
    throw new HttpError(400, "bad_request", "Send { message }");
  }
  const day = ctx.now.toISOString().slice(0, 10);
  const used = user.clientErrorUsage?.day === day ? user.clientErrorUsage.count : 0;
  if (used >= CLIENT_ERRORS_PER_DAY) {
    return json({ ok: true, stored: false }, 202);
  }
  await col(ctx.db, "users").updateOne({ _id: user._id }, { $set: { clientErrorUsage: { day, count: used + 1 } } });
  await recordError(ctx.db, ctx.now, {
    source: "app",
    message,
    where: typeof ctx.body.where === "string" ? ctx.body.where : "",
    user: user._id,
    appVersion: typeof ctx.body.appVersion === "string" ? ctx.body.appVersion : "",
    browser: describeDevice(ctx.request.headers.get("user-agent") ?? ""),
  });
  return json({ ok: true, stored: true }, 202);
}

// Admin: activity ------------------------------------------------------------

/**
 * `GET admin/logs/activity?before=&kind=&user=`: the activity log, newest
 * first, 50 at a time, with names for people and products.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ entries, next }`; `next` is the `before`
 *   of the following page, or null.
 */
async function listActivity(ctx) {
  /** @type {Doc} */
  const filter = {};
  const before = readBefore(ctx);
  if (before) filter.at = { $lt: before };
  const kind = ctx.url.searchParams.get("kind");
  if (kind) filter.kind = kind;
  const user = ctx.url.searchParams.get("user");
  if (user) filter.user = user;

  const entries = await col(ctx.db, "auditLog").find(filter, { sort: { at: -1 }, limit: LOG_PAGE_SIZE }).toArray();
  const productIds = [...new Set(entries.map((/** @type {Doc} */ entry) => entry.productId).filter(Boolean))];
  const [names, products] = await Promise.all([
    namesByShortId(ctx),
    col(ctx.db, "products").find({ _id: { $in: productIds } }).toArray(),
  ]);
  const productNames = new Map(products.map((/** @type {Doc} */ product) => [product._id, product.name]));

  return {
    entries: entries.map((/** @type {Doc} */ entry) => ({
      id: entry._id,
      at: entry.at,
      event: entry.event,
      // Entries written before `kind` existed.
      kind: entry.kind ?? activityKind(entry.event),
      user: nameOf(names, entry.user),
      target: entry.targetUser ? nameOf(names, entry.targetUser) : null,
      productId: entry.productId ?? null,
      productName: entry.productId ? productNames.get(entry.productId) ?? entry.after?.name ?? null : null,
      via: entry.via ?? null,
    })),
    next: entries.length === LOG_PAGE_SIZE ? entries[entries.length - 1].at : null,
  };
}

// Admin: errors --------------------------------------------------------------

/**
 * `GET admin/logs/errors`: errors of the last 30 days, grouped by message
 * and place, most recent first ("TypeError in sync.js · 12 times").
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ groups, total }`.
 */
async function listErrors(ctx) {
  const since = new Date(ctx.now.getTime() - ERROR_DAYS * DAY_MS);
  const entries = await col(ctx.db, "errorLog").find({ at: { $gte: since } }, { sort: { at: -1 } }).toArray();
  const names = await namesByShortId(ctx);
  /** @type {Map<string, Doc>} */
  const groups = new Map();
  for (const entry of entries) {
    const group = groups.get(entry.group);
    if (group) {
      group.count += 1;
      group.firstAt = entry.at;
      if (entry.user) group.users.add(nameOf(names, entry.user));
      continue;
    }
    // Entries come newest first, so the first one sets "last" and the
    // version and browser shown.
    groups.set(entry.group, {
      source: entry.source,
      message: entry.message,
      where: entry.where,
      count: 1,
      lastAt: entry.at,
      firstAt: entry.at,
      appVersion: entry.appVersion,
      browser: entry.browser,
      users: new Set(entry.user ? [nameOf(names, entry.user)] : []),
    });
  }
  return {
    total: entries.length,
    groups: [...groups.values()].map((group) => ({ ...group, users: [...group.users] })),
  };
}

// Admin: voice ---------------------------------------------------------------

/**
 * `GET admin/logs/voice?before=&reported=`: voice requests, newest first,
 * with the cost today and this month. `reported=1` gives only those a
 * person said were misunderstood.
 * @param {Context} ctx - Request context.
 * @returns {Promise<object>} `{ entries, next, today, month, reported }`;
 *   `reported` counts every misunderstood request still kept.
 */
async function listVoice(ctx) {
  /** @type {Doc} */
  const filter = {};
  const before = readBefore(ctx);
  if (before) filter.at = { $lt: before };
  const isReported = { feedback: { $exists: true } };
  if (ctx.url.searchParams.get("reported") === "1") Object.assign(filter, isReported);
  const today = ctx.now.toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const [entries, days, names, reported] = await Promise.all([
    col(ctx.db, "voiceLogs").find(filter, { sort: { at: -1 }, limit: LOG_PAGE_SIZE }).toArray(),
    col(ctx.db, "voiceDaily").find({ _id: { $gte: `${month}-01` } }).toArray(),
    namesByShortId(ctx),
    col(ctx.db, "voiceLogs").countDocuments(isReported),
  ]);

  /**
   * Add up the daily totals.
   * @param {Doc[]} chosen - Days.
   * @returns {{ requests: number, failed: number, costUsd: number }} Sum.
   */
  const total = (chosen) => ({
    requests: chosen.reduce((sum, day) => sum + (day.transcribeCount ?? 0) + (day.interpretCount ?? 0), 0),
    failed: chosen.reduce((sum, day) => sum + (day.failedCount ?? 0), 0),
    costUsd: Math.round(chosen.reduce((sum, day) => sum + (day.costUsd ?? 0), 0) * 1000) / 1000,
  });

  return {
    today: total(days.filter((/** @type {Doc} */ day) => day._id === today)),
    month: total(days),
    reported,
    entries: entries.map((/** @type {Doc} */ entry) => ({
      id: entry._id,
      at: entry.at,
      step: entry.step,
      user: nameOf(names, entry.user),
      language: entry.language,
      ok: entry.ok,
      error: entry.error ?? null,
      ms: entry.ms,
      transcript: entry.transcript,
      lineCount: entry.lineCount ?? null,
      lines: entry.lines ?? [],
      costUsd: entry.costUsd ?? 0,
      feedback: entry.feedback ? { reason: entry.feedback.reason, meant: entry.feedback.meant } : null,
    })),
    next: entries.length === LOG_PAGE_SIZE ? entries[entries.length - 1].at : null,
  };
}

/** @type {Route[]} */
export const logRoutes = [
  { method: "POST", path: "logs/client-error", access: "user", handler: reportClientError },
  { method: "GET", path: "admin/logs/activity", access: "admin", handler: listActivity },
  { method: "GET", path: "admin/logs/errors", access: "admin", handler: listErrors },
  { method: "GET", path: "admin/logs/voice", access: "admin", handler: listVoice },
];
