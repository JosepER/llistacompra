/**
 * Links that open WhatsApp with a text ready to send.
 * @module whatsapp
 */

import { isInstalledOnApple } from "./install.js";

/**
 * Address that opens WhatsApp with a text.
 * @param {string} text - Text to send.
 * @param {boolean} inAppleApp - The app runs from an iPhone's home screen.
 * @returns {string} Link address.
 */
export function whatsappUrl(text, inAppleApp) {
  // wa.me works with and without WhatsApp installed. From an iPhone's home
  // screen, though, it opens as a web page over the app and can lose the
  // text, so there WhatsApp is opened directly.
  const base = inAppleApp ? "whatsapp://send" : "https://wa.me/";
  return `${base}?text=${encodeURIComponent(text)}`;
}

/**
 * Point a link at WhatsApp with a text ready to send.
 * @param {HTMLAnchorElement} link - The link.
 * @param {string} text - Text to send.
 * @returns {void}
 */
export function setWhatsappLink(link, text) {
  const inAppleApp = isInstalledOnApple(navigator);
  link.href = whatsappUrl(text, inAppleApp);
  if (inAppleApp) {
    // A new tab would leave an empty page over the app.
    link.removeAttribute("target");
  }
}
