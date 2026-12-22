/**
 * Keeping the current list in sync with the alpha backend
 * (docs/ALPHA_BACKEND_PLAN.md, 7.1 and 7.4).
 *
 * Every change is applied on the device first (instant, works with poor
 * signal in the shop) and queued; the queue is saved in localStorage and
 * sent in order, retrying when the connection comes back. While the app is
 * visible it asks every 30 seconds whether someone else changed the list.
 * @module sync
 */

import { ApiError, apiRequest, NetworkError } from "./api.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./shopping-list.js").TickedItem} TickedItem */

/**
 * One change waiting to be sent. `productId` is the key of the list line
 * (`lineKey` in shopping-list.js): the product id alone, or with a variant.
 * The field keeps its name because queues are saved on people's phones.
 * @typedef {{ op: "put", productId: string, item: TickedItem, updatedAt: string }
 *   | { op: "delete", productId: string, updatedAt: string }
 *   | { op: "clear", updatedAt: string }} QueuedChange
 */

/**
 * The list as the server sends it.
 * @typedef {object} RemoteList
 * @property {number} version - Goes up by one on every change.
 * @property {Record<string, TickedItem & { updatedBy: string }>} items -
 *   Ticked items.
 */

/**
 * What the sync tells the app.
 * @typedef {object} SyncCallbacks
 * @property {(list: RemoteList) => void} onRemoteList - A newer list
 *   arrived.
 * @property {(isOnline: boolean) => void} onConnection - The server became
 *   reachable or unreachable.
 * @property {() => void} onLoggedOut - The session ended (e.g. new link).
 */

// Constants ------------------------------------------------------------------

export const POLL_INTERVAL_MS = 30_000;
const RETRY_DELAY_MS = 10_000;
const QUEUE_KEY = "llistacompra.account.queue";

// Queue ----------------------------------------------------------------------

/**
 * Add a change to the queue. Only the latest change of a line matters, so
 * older ones of the same line are dropped; emptying the list drops
 * every earlier change.
 * @param {QueuedChange[]} queue - Current queue.
 * @param {QueuedChange} change - New change.
 * @returns {QueuedChange[]} New queue.
 */
export function enqueueChange(queue, change) {
  if (change.op === "clear") {
    return [change];
  }
  return [
    ...queue.filter((queued) => queued.op === "clear" || queued.productId !== change.productId),
    change,
  ];
}

/**
 * Lines with a change still waiting: their state on the device is newer
 * than what the server says.
 * @param {QueuedChange[]} queue - Queue.
 * @returns {Set<string>} Line keys.
 */
export function pendingProductIds(queue) {
  return new Set(queue.flatMap((change) => (change.op === "clear" ? [] : [change.productId])));
}

/**
 * The API request that sends a change.
 * @param {QueuedChange} change - Change.
 * @returns {[string, string, unknown]} Method, path and body.
 */
function requestFor(change) {
  if (change.op === "clear") {
    return ["DELETE", "list/items", {}];
  }
  const path = `list/items/${encodeURIComponent(change.productId)}`;
  if (change.op === "delete") {
    return ["DELETE", path, { updatedAt: change.updatedAt }];
  }
  return ["PUT", path, { ...change.item, updatedAt: change.updatedAt }];
}

// Sync -----------------------------------------------------------------------

/**
 * Sends queued list changes and fetches the other members' changes.
 */
export class ListSync {
  /**
   * @param {SyncCallbacks} callbacks - What to tell the app.
   * @param {number} version - Version of the list the app has.
   */
  constructor(callbacks, version) {
    this.callbacks = callbacks;
    this.version = version;
    /** @type {QueuedChange[]} */
    this.queue = readQueue();
    this.isFlushing = false;
    /** @type {number | undefined} */
    this.flushTimer = undefined;
    /** @type {number | undefined} */
    this.pollTimer = undefined;
  }

  /**
   * Lines whose change has not reached the server yet.
   * @returns {Set<string>} Line keys.
   */
  pendingIds() {
    return pendingProductIds(this.queue);
  }

  /**
   * Queue a change and send it, after `delayMs` (to group typing).
   * @param {QueuedChange} change - Change.
   * @param {number} [delayMs] - Wait before sending (0 = now).
   * @returns {void}
   */
  push(change, delayMs = 0) {
    this.queue = enqueueChange(this.queue, change);
    writeQueue(this.queue);
    this.flushSoon(delayMs);
  }

  /**
   * Send the queue after a delay.
   * @param {number} delayMs - Delay.
   * @returns {void}
   */
  flushSoon(delayMs) {
    window.clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => this.flush(), delayMs);
  }

  /**
   * Send queued changes in order until the queue is empty or the server is
   * unreachable.
   * @returns {Promise<void>}
   */
  async flush() {
    if (this.isFlushing) {
      return;
    }
    this.isFlushing = true;
    try {
      while (this.queue.length > 0) {
        const change = this.queue[0];
        const [method, path, body] = requestFor(change);
        try {
          const { body: list } = await apiRequest(method, path, body);
          this.receive(list);
        } catch (error) {
          if (!this.handleError(error)) {
            return;
          }
        }
        // The change may have been replaced by a newer one meanwhile.
        this.queue = this.queue.filter((queued) => queued !== change);
        writeQueue(this.queue);
      }
      this.callbacks.onConnection(true);
    } finally {
      this.isFlushing = false;
    }
  }

  /**
   * Deal with a failed request.
   * @param {unknown} error - The error.
   * @returns {boolean} True to drop the change and go on; false to stop
   *   and retry later.
   */
  handleError(error) {
    if (error instanceof NetworkError) {
      this.callbacks.onConnection(false);
      this.flushSoon(RETRY_DELAY_MS);
      return false;
    }
    if (error instanceof ApiError && error.status === 401) {
      this.callbacks.onLoggedOut();
      return false;
    }
    // Refused by the server (e.g. the product left the checklist): retrying
    // would fail again, so the change is dropped.
    console.warn("[llistacompra] Change refused", error);
    return true;
  }

  /**
   * Pass a list from the server to the app if it is newer.
   * @param {RemoteList | null} list - List from the server.
   * @returns {void}
   */
  receive(list) {
    if (!list || typeof list.version !== "number") {
      return;
    }
    this.version = list.version;
    this.callbacks.onRemoteList(list);
  }

  /**
   * Ask the server whether the list changed (and send what is queued).
   * @returns {Promise<void>}
   */
  async poll() {
    if (this.queue.length > 0) {
      await this.flush();
    }
    try {
      const response = await apiRequest("GET", `list?since=${this.version}`);
      this.callbacks.onConnection(true);
      if (response.status === 200) {
        this.receive(response.body);
      }
    } catch (error) {
      this.handleError(error);
    }
  }

  /**
   * Poll every 30 seconds while the page is visible, and right away when it
   * comes back to the screen (e.g. the phone is unlocked in the shop).
   * @returns {void}
   */
  start() {
    const schedule = () => {
      window.clearInterval(this.pollTimer);
      this.pollTimer = window.setInterval(() => this.poll(), POLL_INTERVAL_MS);
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        this.poll();
        schedule();
      } else {
        window.clearInterval(this.pollTimer);
      }
    });
    window.addEventListener("online", () => this.flush());
    schedule();
    if (this.queue.length > 0) {
      this.flush();
    }
  }

  /**
   * Stop polling and forget queued changes (on log out).
   * @returns {void}
   */
  stop() {
    window.clearInterval(this.pollTimer);
    window.clearTimeout(this.flushTimer);
    this.queue = [];
    writeQueue(this.queue);
  }
}

// Storage --------------------------------------------------------------------

/**
 * Read the saved queue.
 * @returns {QueuedChange[]} Queue ([] when none or unreadable).
 */
function readQueue() {
  try {
    const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
    return Array.isArray(queue) ? queue : [];
  } catch {
    return [];
  }
}

/**
 * Save the queue, so changes made offline survive closing the app.
 * @param {QueuedChange[]} queue - Queue.
 * @returns {void}
 */
function writeQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Storage blocked: the queue still works until the page is closed.
  }
}
