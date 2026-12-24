/**
 * Service worker: keeps a copy of the app's own files on the device, so the
 * installed app opens without a connection (a supermarket basement). The
 * list itself is not kept here: it is in localStorage (js/state.js), and
 * API calls never go through this file.
 *
 * With a connection the network always wins, so a deploy reaches everyone
 * on their next visit without any version number to bump.
 */

// Constants ------------------------------------------------------------------

const CACHE_NAME = "llistacompra-app-v1";

/** After this long without the page, open the copy on the device. */
const SLOW_NETWORK_MS = 4000;

/**
 * Everything the app needs to open. A test checks that every module
 * main.js loads is here. The admin page needs a connection anyway.
 */
const APP_FILES = [
  "./",
  "manifest.webmanifest",
  "css/styles.css",
  "data/products.json",
  "i18n/ca.json",
  "i18n/en.json",
  "i18n/es.json",
  "icons/icon-192.png",
  "js/account.js",
  "js/api.js",
  "js/build-info.js",
  "js/catalogue.js",
  "js/error-report.js",
  "js/household.js",
  "js/i18n.js",
  "js/install.js",
  "js/main.js",
  "js/render-account.js",
  "js/render-saved-lists.js",
  "js/render-voice.js",
  "js/render.js",
  "js/saved-lists.js",
  "js/shopping-list.js",
  "js/state.js",
  "js/sync.js",
  "js/version.js",
  "js/voice-feedback.js",
  "js/voice-input.js",
  "js/voice.js",
  "js/whatsapp.js",
];

/** Folder the app is served from: "/" or "/llistacompra/". */
const SCOPE_PATH = new URL(self.registration.scope).pathname;

/**
 * Pages opened from the copy on the device. The rest of their files come
 * from the copy too: mixing old and new modules could break the app.
 * @type {Set<string>}
 */
const offlineClients = new Set();

// Copy on the device ---------------------------------------------------------

/**
 * Address a file is kept under: without `?v=` or `?theme=`, so a new `?v=`
 * replaces the old copy.
 * @param {string} url - Requested address.
 * @returns {string} Key in the cache.
 */
function cacheKey(url) {
  const { origin, pathname } = new URL(url);
  return origin + pathname;
}

/**
 * The copy of a file, if there is one.
 * @param {Request} request - Request of the page.
 * @returns {Promise<Response | undefined>} The copy.
 */
async function readCopy(request) {
  const cache = await caches.open(CACHE_NAME);
  return cache.match(cacheKey(request.url));
}

/**
 * Keep a good answer for later. Errors and redirects are not kept: a
 * browser refuses a redirected copy as a page.
 * @param {Request} request - Request of the page.
 * @param {Response} response - Answer of the server.
 * @returns {Promise<void>}
 */
async function keepCopy(request, response) {
  if (response.status !== 200 || response.redirected) {
    return;
  }
  const copy = response.clone();
  const cache = await caches.open(CACHE_NAME);
  await cache.put(cacheKey(request.url), copy);
}

// Answers --------------------------------------------------------------------

/**
 * Answer the app's page: from the network, or from the device when there
 * is no connection or it takes too long.
 * @param {FetchEvent} event - Page load.
 * @returns {Promise<Response>} The page.
 */
async function openPage(event) {
  const network = fetch(event.request);
  /** @type {number | undefined} */
  let timer;
  const tooSlow = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Slow network")), SLOW_NETWORK_MS);
  });
  try {
    const response = await Promise.race([network, tooSlow]);
    event.waitUntil(keepCopy(event.request, response));
    return response;
  } catch {
    const copy = await readCopy(event.request);
    if (!copy) {
      return network;
    }
    // The answer may still fail later; nobody is waiting for it any more.
    network.catch(() => {});
    offlineClients.add(event.resultingClientId);
    return copy;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Answer a file of the app (module, style, translation...).
 * @param {FetchEvent} event - File request.
 * @returns {Promise<Response>} The file.
 */
async function openFile(event) {
  if (offlineClients.has(event.clientId)) {
    return (await readCopy(event.request)) ?? fetch(event.request);
  }
  try {
    const response = await fetch(event.request);
    event.waitUntil(keepCopy(event.request, response));
    return response;
  } catch (error) {
    const copy = await readCopy(event.request);
    if (!copy) {
      throw error;
    }
    return copy;
  }
}

// Events ---------------------------------------------------------------------

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // "reload" skips the browser's own cache, which may hold older files.
      await cache.addAll(APP_FILES.map((path) => new Request(path, { cache: "reload" })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Only this app's caches: on GitHub Pages other sites of the same
      // owner share the address.
      const names = await caches.keys();
      const old = names.filter((name) => name.startsWith("llistacompra-app-") && name !== CACHE_NAME);
      await Promise.all(old.map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { method, mode, url } = event.request;
  const { origin, pathname } = new URL(url);
  const isAppFile = method === "GET" && origin === self.location.origin && pathname.startsWith(SCOPE_PATH);
  if (!isAppFile || pathname.startsWith(`${SCOPE_PATH}api/`)) {
    return;
  }
  if (mode !== "navigate") {
    event.respondWith(openFile(event));
    return;
  }
  // Other pages (admin, preprod) load as if this file did not exist.
  if (pathname === SCOPE_PATH) {
    event.respondWith(openPage(event));
  }
});
