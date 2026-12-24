/**
 * Installing the app on a phone: registers the service worker (sw.js),
 * which lets the app open without a connection, and offers "Install app"
 * when the browser can install it (Chrome, Edge and Samsung Internet on
 * Android; Chrome and Edge on computers). Other browsers never send the
 * event, so there the offer stays hidden.
 * @module install
 */

// Types ----------------------------------------------------------------------

/**
 * The browser's offer to install; not in TypeScript's DOM types.
 * @typedef {Event & {
 *   prompt: () => Promise<unknown>,
 * }} InstallPromptEvent
 */

// Service worker -------------------------------------------------------------

/**
 * Register the service worker. The app works the same without it, except
 * offline, so a failure is only noted.
 * @returns {void}
 */
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return;
  }
  navigator.serviceWorker.register("sw.js").catch((error) => {
    console.warn("[llistacompra] The app will not open offline", error);
  });
}

// Install offer --------------------------------------------------------------

/**
 * Get ready to be installed. Call it first thing at start-up: the browser
 * sends its offer once, early.
 * @param {HTMLElement} card - Card with the offer, hidden until it applies.
 * @param {HTMLButtonElement} button - "Install app".
 * @returns {void}
 */
export function setUpInstall(card, button) {
  /** @type {InstallPromptEvent | null} */
  let offer = null;

  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep the browser's own banner away; the button opens the same prompt.
    event.preventDefault();
    offer = /** @type {InstallPromptEvent} */ (event);
    card.hidden = false;
  });
  button.addEventListener("click", () => {
    // An offer works once; after a "no" the browser may send a new one.
    offer?.prompt().catch((error) => console.warn("[llistacompra] Not installed", error));
    offer = null;
    card.hidden = true;
  });
  window.addEventListener("appinstalled", () => {
    card.hidden = true;
  });

  registerServiceWorker();
}
