/**
 * Every log the alpha keeps (docs/NEXT_STAGES_PLAN.md, stage 6), written
 * from this one module so the rules live in one place:
 *
 * - **Request lines** in Cloudflare Workers Logs: one JSON line per API
 *   request (route, status, time, short user id, error code).
 * - **Error log** (`errorLog`, 30 days): server errors and the errors the
 *   app reports from phones.
 * - **Activity log** (`auditLog`, 1 year): who changed accounts and the
 *   shared catalogue, and whether a catalogue agent proposed it.
 * - **Voice log** (`voiceLogs`, 14 days, with daily totals in
 *   `voiceDaily` that are kept): each voice request, its time and cost.
 *
 * Rules: never a personal key, session token, link code or API key (every
 * text goes through `redact`); people appear as a short id; writing a log
 * entry never makes a request fail.
 * @module server/log
 */

import { randomId } from "./crypto.js";
import { col } from "./store.js";

// Types ----------------------------------------------------------------------

/** @typedef {Record<string, any>} Doc */

/**
 * Where a change came from: `null` for the admin's own edit, or the
 * proposal that was approved.
 * @typedef {{ proposalId: string, agent: string } | null} Via
 */

/**
 * One error, before it is stored.
 * @typedef {object} ErrorEntry
 * @property {"server" | "app"} source - Who caught it.
 * @property {string} message - What went wrong.
 * @property {string} [where] - Route, or file and line in the app.
 * @property {string | null} [user] - Full user id (shortened here).
 * @property {string} [appVersion] - App version that reported it.
 * @property {string} [browser] - "iPhone, Safari" and the like.
 */

/**
 * One voice request, before it is stored.
 * @typedef {object} VoiceEntry
 * @property {"transcribe" | "interpret"} step - Which call.
 * @property {string} user - Full user id (shortened here).
 * @property {string} language - Language asked for.
 * @property {boolean} ok - It answered without an error.
 * @property {number} ms - Time it took.
 * @property {string} [transcript] - What was said (or typed).
 * @property {string} [error] - Error code when it failed.
 * @property {number} [lineCount] - Suggestions returned.
 * @property {import("../../js/voice.js").VoiceLine[]} [lines] - The
 *   suggestions, to see which step went wrong when a request does.
 * @property {import("./claude.js").ClaudeUsage} [usage] - Claude tokens.
 * @property {number} [costUsd] - Estimated cost.
 */

// Constants ------------------------------------------------------------------

/** Longest text kept in any log field. */
export const MAX_LOG_TEXT = 500;

/** Characters of a user id that identify a person in logs. */
const SHORT_ID_LENGTH = 8;

/**
 * Secrets that might end up in a message (a pasted link in an error, a
 * header echoed back): the part after the `=` or prefix is replaced.
 */
const SECRET_PATTERNS = Object.freeze([
  /((?:#|\b)(?:key|link|code)=)[\w-]+/gi,
  /(lc_session=)[^;\s]+/gi,
  /(sk-ant-)[\w-]+/gi,
  /(Bearer\s+)[\w.-]+/gi,
]);

/** Activity kinds the admin page filters by, from the event's prefix. */
const ACTIVITY_KINDS = Object.freeze({
  account: "accounts",
  household: "accounts",
  product: "catalogue",
  category: "catalogue",
  tag: "catalogue",
  catalogue: "catalogue",
});

// Helpers --------------------------------------------------------------------

/**
 * Remove anything that looks like a secret from a text, and cut it short.
 * @param {unknown} text - Any value; non-strings become "".
 * @param {number} [max] - Longest result.
 * @returns {string} Safe text.
 */
export function redact(text, max = MAX_LOG_TEXT) {
  if (typeof text !== "string") {
    return "";
  }
  let safe = text;
  for (const pattern of SECRET_PATTERNS) {
    safe = safe.replace(pattern, "$1[hidden]");
  }
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe;
}

/**
 * The short form of a user id that logs use.
 * @param {string | null | undefined} userId - Full id.
 * @returns {string | null} First characters, or null.
 */
export function shortUser(userId) {
  return typeof userId === "string" && userId ? userId.slice(0, SHORT_ID_LENGTH) : null;
}

/**
 * The activity kind of an event ("product.publish" → "catalogue").
 * @param {string} event - Event name.
 * @returns {string} Kind, or "other".
 */
export function activityKind(event) {
  return ACTIVITY_KINDS[/** @type {keyof typeof ACTIVITY_KINDS} */ (event.split(".")[0])] ?? "other";
}

/**
 * The first line of a stack that points at our code, to say where a
 * server error happened without printing the whole stack.
 * @param {unknown} error - Thrown value.
 * @returns {string} E.g. "store.js:120:11", or "".
 */
export function errorWhere(error) {
  const stack = error instanceof Error ? error.stack ?? "" : "";
  const frame = stack.split("\n").find((line) => /\/src\/.*\.js:\d+/.test(line));
  return frame?.match(/([\w-]+\.js:\d+(?::\d+)?)/)?.[1] ?? "";
}

// Workers Logs ---------------------------------------------------------------

/**
 * Where log lines go: the console, which is Workers Logs on Cloudflare.
 * Tests swap it to keep their output quiet and to read the lines.
 * @type {(level: "info" | "warn" | "error", text: string) => void}
 */
let sink = (level, text) => (level === "error" ? console.error(text) : console.log(text));

/**
 * Send log lines somewhere else (tests only).
 * @param {(level: "info" | "warn" | "error", text: string) => void} next -
 *   Receives each line.
 * @returns {void}
 */
export function setLogSink(next) {
  sink = next;
}

/**
 * Write one JSON line to Workers Logs. Every string value is redacted, so
 * a caller cannot leak a secret by mistake.
 * @param {"info" | "warn" | "error"} level - Severity.
 * @param {string} event - What happened, e.g. "request".
 * @param {Record<string, unknown>} [fields] - Details.
 * @returns {void}
 */
export function logLine(level, event, fields = {}) {
  /** @type {Record<string, unknown>} */
  const line = { level, event };
  for (const [name, value] of Object.entries(fields)) {
    line[name] = typeof value === "string" ? redact(value) : value;
  }
  sink(level, JSON.stringify(line));
}

/**
 * The request line: one per API request.
 * @param {{ method: string, route: string, status: number, ms: number,
 *   user: string | null, error?: string }} request - What to log; `route`
 *   is the route pattern (`list/items/:key`), never the raw path.
 * @returns {void}
 */
export function logRequest({ method, route, status, ms, user, error }) {
  logLine(status >= 500 ? "error" : "info", "request", {
    method,
    route,
    status,
    ms,
    user: shortUser(user),
    ...(error ? { error } : {}),
  });
}

// Error log ------------------------------------------------------------------

/**
 * Store one error in `errorLog`, and write it to Workers Logs too. Errors
 * with the same source, message and place share a `group`, so the admin
 * page can say "12 times".
 * @param {{ collection: (name: string) => any } | null} db - Database, or
 *   null when it is the database that failed.
 * @param {Date} now - Current time.
 * @param {ErrorEntry} entry - The error.
 * @returns {Promise<void>}
 */
export async function recordError(db, now, entry) {
  const message = redact(entry.message) || "(no message)";
  const where = redact(entry.where ?? "", 200);
  const doc = {
    _id: `e-${randomId()}`,
    at: now,
    source: entry.source,
    message,
    where,
    group: `${entry.source}|${message.slice(0, 120)}|${where}`,
    user: shortUser(entry.user),
    appVersion: redact(entry.appVersion ?? "", 60),
    browser: redact(entry.browser ?? "", 60),
  };
  logLine("error", `${entry.source}.error`, { message, where, user: doc.user, appVersion: doc.appVersion });
  if (!db) {
    return;
  }
  try {
    await col(db, "errorLog").insertOne(doc);
  } catch {
    logLine("error", "errorlog.write_failed", { message });
  }
}

// Activity log ---------------------------------------------------------------

/**
 * Write one activity entry. Never makes the request fail: when MongoDB
 * refuses it, the entry still goes to Workers Logs.
 * @param {{ collection: (name: string) => any }} db - Database.
 * @param {Date} now - Current time.
 * @param {string} event - What happened, e.g. "product.publish".
 * @param {{ user: string, productId?: string, via?: Via, before?: Doc,
 *   after?: Doc, [key: string]: unknown }} data - Who (full user id, so
 *   "Export my data" can find a person's own entries), what, and the
 *   values before and after.
 * @returns {Promise<void>}
 */
export async function audit(db, now, event, data) {
  const entry = { _id: `a-${randomId()}`, event, kind: activityKind(event), at: now, via: null, ...data };
  try {
    await col(db, "auditLog").insertOne(entry);
  } catch {
    logLine("error", "audit.write_failed", { audited: event, productId: data.productId });
  }
}

// Voice log ------------------------------------------------------------------

/**
 * A suggestion as the voice log keeps it, with the words that come from
 * the person cleaned like the transcript.
 * @param {import("../../js/voice.js").VoiceLine} line - Suggestion.
 * @returns {Doc} What is stored.
 */
function redactVoiceLine(line) {
  /** @type {Doc} */
  const kept = { ...line, heard: redact(line.heard) };
  if (line.newName) kept.newName = redact(line.newName);
  if (line.reason) kept.reason = redact(line.reason);
  if (line.item) kept.item = { ...line.item, comment: redact(line.item.comment) };
  if (line.previous) kept.previous = { ...line.previous, comment: redact(line.previous.comment) };
  return kept;
}

/**
 * Store one voice request, and add it to the day's totals (kept after the
 * entries themselves expire, so the month's cost stays visible).
 * Workers Logs get the timing and counts only: what was said stays in the
 * database, which only the admin reads.
 * @param {{ collection: (name: string) => any }} db - Database.
 * @param {Date} now - Current time.
 * @param {VoiceEntry} entry - The request.
 * @returns {Promise<string | null>} Id of the entry, for a later report
 *   (`addVoiceFeedback`), or null when it could not be written.
 */
export async function recordVoice(db, now, entry) {
  const { transcript, usage, lines, ...counts } = entry;
  const user = shortUser(entry.user);
  logLine(entry.ok ? "info" : "warn", `voice.${entry.step}`, {
    ...counts,
    user,
    chars: transcript?.length ?? 0,
    ...(usage ?? {}),
  });
  const costUsd = entry.costUsd ?? 0;
  const id = `v-${randomId()}`;
  try {
    await col(db, "voiceLogs").insertOne({
      _id: id,
      at: now,
      ...counts,
      user,
      transcript: redact(transcript ?? ""),
      lines: (lines ?? []).map(redactVoiceLine),
      usage: usage ?? null,
      costUsd,
    });
    await col(db, "voiceDaily").updateOne(
      { _id: now.toISOString().slice(0, 10) },
      { $inc: { [`${entry.step}Count`]: 1, failedCount: entry.ok ? 0 : 1, costUsd } },
      { upsert: true },
    );
    return id;
  } catch {
    logLine("error", "voicelog.write_failed", { step: entry.step });
    return null;
  }
}

/**
 * Add a person's "That's not what I meant" to one of their own voice
 * requests. It lives in the same entry, so it expires with it; a second
 * report replaces the first.
 * @param {{ collection: (name: string) => any }} db - Database.
 * @param {Date} now - Current time.
 * @param {{ requestId: string, user: string, reason: string, meant: string }} report
 *   - Entry, full user id, what went wrong and what they meant.
 * @returns {Promise<boolean>} False when this person has no such entry.
 */
export async function addVoiceFeedback(db, now, { requestId, user, reason, meant }) {
  const result = await col(db, "voiceLogs").updateOne(
    { _id: requestId, user: shortUser(user) },
    { $set: { feedback: { at: now, reason, meant: redact(meant) } } },
  );
  if (result.matchedCount === 0) {
    return false;
  }
  logLine("info", "voice.feedback", { user: shortUser(user), reason, chars: meant.length });
  return true;
}
