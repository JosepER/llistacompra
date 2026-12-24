/**
 * Installing the app on a phone: registers the service worker (sw.js),
 * which lets the app open without a connection, and offers "Install app"
 * when the browser can install it (Chrome, Edge and Samsung Internet on
 * Android; Chrome and Edge on computers). iPhones and iPads never offer it
 * to a site, so there the button shows the steps instead. In any other
 * browser the card stays hidden.
 * @module install
 */

import { describeBrowser } from "./voice.js";

// Types ----------------------------------------------------------------------

/**
 * The browser's offer to install; not in TypeScript's DOM types.
 * @typedef {Event & {
 *   prompt: () => Promise<unknown>,
 * }} InstallPromptEvent
 */

// iPhone and iPad ------------------------------------------------------------

/**
 * True when the app was opened from the home screen of an iPhone or iPad.
 * @param {Navigator} nav - `navigator`.
 * @returns {boolean} Running as an installed app there.
 */
export function isInstalledOnApple(nav) {
  // `standalone` only exists in Safari; a Mac has it too, without touch.
  return /** @type {any} */ (nav).standalone === true && nav.maxTouchPoints > 1;
}

/**
 * True in a browser on an iPhone or iPad that can add the site to the home
 * screen. Browsers inside other apps (Google, Facebook...) often cannot.
 * @param {Navigator} nav - `navigator`.
 * @returns {boolean} The steps apply here.
 */
export function canAddOnApple(nav) {
  const browser = describeBrowser(nav.userAgent, nav.maxTouchPoints);
  return browser.apple && browser.app !== "" && !isInstalledOnApple(nav);
}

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
 * @param {HTMLDialogElement} appleSteps - Steps for iPhone and iPad.
 * @returns {void}
 */
export function setUpInstall(card, button, appleSteps) {
  /** @type {InstallPromptEvent | null} */
  let offer = null;

  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep the browser's own banner away; the button opens the same prompt.
    event.preventDefault();
    offer = /** @type {InstallPromptEvent} */ (event);
    card.hidden = false;
  });
  if (canAddOnApple(navigator)) {
    card.hidden = false;
  }
  button.addEventListener("click", () => {
    if (!offer) {
      appleSteps.showModal();
      return;
    }
    // An offer works once; after a "no" the browser may send a new one.
    offer.prompt().catch((error) => console.warn("[llistacompra] Not installed", error));
    offer = null;
    card.hidden = true;
  });
  window.addEventListener("appinstalled", () => {
    card.hidden = true;
  });

  registerServiceWorker();
}
