/**
 * The activity log (`auditLog`): who changed the shared catalogue, when,
 * and whether a catalogue agent proposed it. Only the catalogue events of
 * docs/CATALOGUE_AGENTS_PLAN.md (section 6.3) are written so far, in the
 * shape that stage 6 of docs/NEXT_STAGES_PLAN.md describes, so the
 * account events can join later.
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

// Writing --------------------------------------------------------------------

/**
 * Write one activity entry. Never makes the request fail: when MongoDB
 * refuses it, the entry still goes to Workers Logs.
 * @param {{ collection: (name: string) => any }} db - Database.
 * @param {Date} now - Current time.
 * @param {string} event - What happened, e.g. "product.publish".
 * @param {{ user: string, productId?: string, via?: Via, before?: Doc,
 *   after?: Doc, [key: string]: unknown }} data - Who, what, and the
 *   values before and after.
 * @returns {Promise<void>}
 */
export async function audit(db, now, event, data) {
  const entry = { _id: `a-${randomId()}`, event, at: now, via: null, ...data };
  try {
    await col(db, "auditLog").insertOne(entry);
  } catch {
    console.error(JSON.stringify({ level: "error", event: "audit.write_failed", audited: event, productId: data.productId }));
  }
}
