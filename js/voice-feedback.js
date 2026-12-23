/**
 * "That's not what I meant" (alpha only): under what a voice request
 * understood, the person can say it got them wrong. A tap opens a small
 * form (what went wrong, and what they meant, both optional) that goes to
 * `POST voice/feedback`; the admin reads it in Logs → Voice, next to what
 * was heard and suggested.
 * @module voice-feedback
 */

import { apiRequest } from "./api.js";
import { renderVoiceFeedbackForm } from "./render-voice.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./render.js").TranslateFn} TranslateFn */

// Feedback -------------------------------------------------------------------

/**
 * The feedback part of one "Use voice" box, drawn inside an empty element.
 */
export class VoiceFeedback {
  /**
   * @param {HTMLElement} container - Element `<prefix>-feedback`.
   * @param {TranslateFn} t - Interface text lookup.
   */
  constructor(container, t) {
    this.container = container;
    this.t = t;
    /** Voice request it is about, or null when there is none. @type {string | null} */
    this.requestId = null;
  }

  /**
   * Offer to report a request.
   * @param {string | null} requestId - Id the server gave the request
   *   (null when it could not log it: then there is nothing to report on).
   * @returns {void}
   */
  offer(requestId) {
    this.requestId = requestId;
    this.container.hidden = requestId === null;
    if (requestId !== null) {
      this.showButton();
    }
  }

  /**
   * Nothing to report (a new recording started, or the box was reset).
   * @returns {void}
   */
  hide() {
    this.requestId = null;
    this.container.hidden = true;
    this.container.replaceChildren();
  }

  /**
   * Show the closed state: only the button.
   * @returns {HTMLButtonElement} The button.
   */
  showButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button text";
    button.textContent = this.t("voice.feedback.open");
    button.addEventListener("click", () => this.showForm());
    this.container.replaceChildren(button);
    return button;
  }

  /**
   * Show the form, ready to type in.
   * @returns {void}
   */
  showForm() {
    const form = renderVoiceFeedbackForm(this.container, this.container.id, this.t);
    form.send.addEventListener("click", () => void this.send(form));
    form.cancel.addEventListener("click", () => this.showButton().focus());
    form.firstReason.focus();
  }

  /**
   * Send the report and say thank you; a failure keeps what was typed.
   * @param {import("./render-voice.js").FeedbackForm} form - The form.
   * @returns {Promise<void>}
   */
  async send(form) {
    const { requestId } = this;
    form.send.disabled = true;
    form.status.textContent = "";
    try {
      await apiRequest("POST", "voice/feedback", { requestId, ...form.read() });
      // Another recording may have started meanwhile.
      if (requestId !== this.requestId) return;
      const thanks = document.createElement("p");
      thanks.className = "voice-status";
      thanks.tabIndex = -1;
      thanks.textContent = this.t("voice.feedback.thanks");
      this.container.replaceChildren(thanks);
      // The button that had the focus is gone; this also reads it aloud.
      thanks.focus();
    } catch {
      form.send.disabled = false;
      form.status.textContent = this.t("voice.feedback.failed");
    }
  }
}
