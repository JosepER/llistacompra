/**
 * Tests of the installable app: the manifest, its icons, and the service
 * worker (sw.js), run in a small stand-in for the browser's worker.
 * @module tests/install
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { canAddOnApple, isInstalledOnApple } from "../js/install.js";
import { whatsappUrl } from "../js/whatsapp.js";
import { manifestSource } from "../server/scripts/build-info.js";

/**
 * Read a file of the app.
 * @param {string} path - Path from the repository root.
 * @returns {string} Its text.
 */
function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const SCOPE = "https://example.test/llistacompra/";

/**
 * Load sw.js with a fake network and cache.
 * @param {(url: string) => Promise<Response>} network - Answers fetches.
 * @returns {{ copies: Map<string, Response>, added: string[],
 *   install: () => Promise<void>,
 *   request: (path: string, options?: object) => Promise<Response> | null }}
 *   The worker's cache and ways to send it events.
 */
function loadWorker(network) {
  /** @type {Record<string, (event: any) => void>} */
  const listeners = {};
  const copies = new Map();
  /** @type {string[]} */
  const added = [];
  const cache = {
    match: async (key) => copies.get(key)?.clone(),
    put: async (key, response) => void copies.set(key, response),
    addAll: async (requests) => void added.push(...requests.map((request) => request.url)),
  };
  const self = {
    registration: { scope: SCOPE },
    location: new URL(`${SCOPE}sw.js`),
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type, listener) => void (listeners[type] = listener),
  };
  class WorkerRequest {
    constructor(path) {
      this.url = new URL(path, SCOPE).href;
    }
  }
  vm.runInNewContext(read("sw.js"), {
    self,
    caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    fetch: (request) => network(request.url),
    Request: WorkerRequest,
    URL,
    clearTimeout,
    // The 4-second wait passes at once.
    setTimeout: (callback) => setTimeout(callback, 5),
  });
  return {
    copies,
    added,
    install: async () => {
      let done;
      listeners.install({ waitUntil: (promise) => (done = promise) });
      await done;
    },
    request: (path, { method = "GET", mode = "cors", clientId = "", resultingClientId = "" } = {}) => {
      let answer = null;
      const waits = [];
      listeners.fetch({
        request: { url: new URL(path, SCOPE).href, method, mode },
        clientId,
        resultingClientId,
        respondWith: (promise) => (answer = promise),
        waitUntil: (promise) => waits.push(promise),
      });
      return answer?.then(async (response) => {
        await Promise.all(waits);
        return response;
      }) ?? null;
    },
  };
}

/** @returns {Promise<Response>} What a fetch does without a connection. */
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

// Manifest -------------------------------------------------------------------

test("the manifest has what Android needs, with relative paths", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  for (const icon of manifest.icons) {
    assert.ok(!icon.src.startsWith("/"));
    const png = readFileSync(new URL(`../${icon.src}`, import.meta.url));
    // Width and height are at bytes 16 and 20 of a PNG.
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  }
  for (const purpose of ["any", "maskable"]) {
    assert.ok(manifest.icons.some((icon) => icon.purpose === purpose && icon.sizes === "512x512"));
  }
});

test("only the pre-deployment's app gets another name", () => {
  const source = read("manifest.webmanifest");
  assert.equal(manifestSource(source, "alpha"), source);
  const renamed = JSON.parse(manifestSource(source, "pre-deployment"));
  assert.notEqual(renamed.short_name, JSON.parse(source).short_name);
  assert.equal(renamed.start_url, "./");
});

// iPhone and iPad ------------------------------------------------------------

test("the iPhone steps show in its browsers, not in the installed app", () => {
  const system = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const safari = { userAgent: `${system} Version/18.2 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5, standalone: false };
  const installed = { userAgent: `${system} Mobile/15E148`, maxTouchPoints: 5, standalone: true };
  const inApp = { userAgent: `${system} GSA/349.0.0 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 };
  const android = { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36", maxTouchPoints: 5 };
  assert.deepEqual([safari, installed, inApp, android].map(canAddOnApple), [true, false, false, false]);
  assert.deepEqual([safari, installed, inApp, android].map(isInstalledOnApple), [false, true, false, false]);
});

test("WhatsApp opens directly from an iPhone's home screen, else through wa.me", () => {
  assert.equal(whatsappUrl("2 × Pa & ous", true), "whatsapp://send?text=2%20%C3%97%20Pa%20%26%20ous");
  assert.equal(whatsappUrl("a\nb", false), "https://wa.me/?text=a%0Ab");
});

// Service worker -------------------------------------------------------------

test("the copy for offline use has every file the app loads", async () => {
  const worker = loadWorker(offline);
  await worker.install();
  const kept = new Set(worker.added.map((url) => url.slice(SCOPE.length)));
  for (const path of kept) {
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} exists`);
  }
  const seen = new Set();
  const visit = (/** @type {string} */ path) => {
    if (seen.has(path)) return;
    seen.add(path);
    assert.ok(kept.has(path), `${path} is missing from APP_FILES in sw.js`);
    for (const [, name] of read(path).matchAll(/^(?:import|export|\}).*?from "\.\/([\w-]+\.js)";/gm)) {
      visit(`js/${name}`);
    }
  };
  visit("js/main.js");
  assert.ok(seen.size > 15);
});

test("the network wins, and its answer is kept without ?v=", async () => {
  const worker = loadWorker(async () => new Response("new"));
  worker.copies.set(`${SCOPE}css/styles.css`, new Response("old"));
  assert.equal(await (await worker.request("css/styles.css?v=9")).text(), "new");
  assert.equal(await worker.copies.get(`${SCOPE}css/styles.css`).text(), "new");
});

test("without a connection the copy opens", async () => {
  const worker = loadWorker(offline);
  worker.copies.set(SCOPE, new Response("page"));
  const page = await worker.request("./?theme=x", { mode: "navigate", resultingClientId: "a" });
  assert.equal(await page.text(), "page");
  await assert.rejects(worker.request("js/unknown.js", { clientId: "a" }));
});

test("a page opened from the copy on a slow network gets no newer files", async () => {
  const worker = loadWorker((url) =>
    url === SCOPE ? new Promise(() => {}) : Promise.resolve(new Response("new")));
  worker.copies.set(SCOPE, new Response("page"));
  worker.copies.set(`${SCOPE}js/main.js`, new Response("old"));
  await worker.request("./", { mode: "navigate", resultingClientId: "a" });
  assert.equal(await (await worker.request("js/main.js", { clientId: "a" })).text(), "old");
  assert.equal(await (await worker.request("js/main.js", { clientId: "b" })).text(), "new");
});

test("errors are not kept, and the API, writes and other pages are left alone", async () => {
  const worker = loadWorker(async () => new Response("no", { status: 500 }));
  await worker.request("js/main.js");
  assert.equal(worker.copies.size, 0);
  assert.equal(worker.request("api/v1/list"), null);
  assert.equal(worker.request("js/main.js", { method: "POST" }), null);
  assert.equal(worker.request("admin.html", { mode: "navigate" }), null);
  assert.equal(worker.request("https://other.test/x.js"), null);
});
