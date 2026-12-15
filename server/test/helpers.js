/**
 * Test helpers: a seeded in-memory alpha and small "browser" clients that
 * keep their own session cookie, so tests read like two people using the
 * app.
 * @module server/test/helpers
 */

import { readFileSync } from "node:fs";
import { handleApi } from "../src/app.js";
import { createMemoryDb } from "../src/db/memory.js";
import { ensureIndexes } from "../src/db/indexes.js";
import { seedCatalogue } from "../src/seed.js";
import { createAccount } from "../src/store.js";
import { setLogSink } from "../src/log.js";

/** Every log line the tests' requests wrote, newest last. */
export const logLines = /** @type {string[]} */ ([]);
setLogSink((_level, text) => logLines.push(text));

// Setup ----------------------------------------------------------------------

export const ORIGIN = "https://alpha.example";

/**
 * Read a JSON file relative to this folder.
 * @param {string} path - Relative path.
 * @returns {any} Parsed JSON.
 */
export function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

/**
 * A seeded database with a clock the test can move.
 * @returns {Promise<{ db: any, clock: { now: Date }, advance: (ms: number) => void }>}
 *   The alpha.
 */
export async function createAlpha() {
  const db = createMemoryDb();
  await ensureIndexes(db);
  const clock = { now: new Date("2026-12-07T10:00:00Z") };
  await seedCatalogue(db, readJson("../../data/products.json"), readJson("../seed/tags.json"), clock.now);
  return {
    db,
    clock,
    advance(ms) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
}

// Clients --------------------------------------------------------------------

/**
 * A browser talking to the API: remembers its session cookie.
 */
export class Client {
  /**
   * @param {{ db: any, clock: { now: Date }, env?: Record<string, any>, services?: any }} alpha
   *   - The alpha; tests may set `env` and a fake voice `services` on it.
   */
  constructor(alpha) {
    this.alpha = alpha;
    // Each client is its own "IP address", so the login rate limit of one
    // test does not affect another.
    this.ip = crypto.randomUUID();
    /** @type {string | null} */
    this.cookie = null;
  }

  /**
   * Send a request to `api/v1/<path>`.
   * @param {string} method - HTTP method.
   * @param {string} path - Path after `api/v1/` (may have `?query`).
   * @param {unknown} [body] - JSON body.
   * @param {Record<string, string>} [extraHeaders] - Extra headers.
   * @returns {Promise<{ status: number, body: any, headers: Headers }>}
   *   Response.
   */
  async call(method, path, body, extraHeaders = {}) {
    /** @type {Record<string, string>} */
    const headers = { origin: ORIGIN, "cf-connecting-ip": this.ip, ...extraHeaders };
    if (method !== "GET") {
      headers["content-type"] = "application/json";
    }
    if (this.cookie) {
      headers.cookie = this.cookie;
    }
    const request = new Request(`${ORIGIN}/api/v1/${path}`, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
    const { db, clock, env, services } = this.alpha;
    const response = await handleApi(request, { db, now: clock.now, env, services });
    for (const cookie of response.headers.getSetCookie()) {
      const value = cookie.split(";")[0];
      this.cookie = value.endsWith("=") ? null : value;
    }
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  }

  /**
   * Log in with a personal link.
   * @param {string} link - Personal link (`…/#key=…`).
   * @returns {Promise<any>} Response body.
   */
  async login(link) {
    const key = new URL(link).hash.replace("#key=", "");
    const response = await this.call("POST", "auth/key", { key });
    if (response.status !== 200) {
      throw new Error(`Login failed: ${JSON.stringify(response.body)}`);
    }
    return response.body;
  }
}

/**
 * Create an account and a logged-in client for it.
 * @param {{ db: any, clock: { now: Date } }} alpha - The alpha.
 * @param {string} displayName - Name.
 * @param {object} [options] - Options.
 * @param {"member" | "admin"} [options.role] - Role.
 * @param {string | null} [options.householdId] - Household to join.
 * @returns {Promise<{ client: Client, userId: string, householdId: string, link: string }>}
 *   The account and its client.
 */
export async function createPerson(alpha, displayName, { role = "member", householdId = null } = {}) {
  const account = await createAccount(alpha.db, { displayName, role, householdId, origin: ORIGIN, now: alpha.clock.now });
  const client = new Client(alpha);
  await client.login(account.link);
  return { client, ...account };
}
