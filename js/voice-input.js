/**
 * "Use voice" (alpha only): record what the person says, send it to
 * `POST voice/transcribe` (Whisper on Cloudflare Workers AI) and show the
 * text, then send the text to `POST voice/interpret` (Claude) and show the
 * suggested actions. It is used twice: in "Edit product list", where the
 * suggestions are only shown, and in the current list card, where an
 * "Apply" button makes them (docs/NEXT_STAGES_PLAN.md, section 3).
 * @module voice-input
 */

import { ApiError, apiRequest } from "./api.js";
import { isInstalledOnApple } from "./install.js";
import { renderVoiceLines } from "./render-voice.js";
import { VoiceFeedback } from "./voice-feedback.js";
import { describeBrowser, isActionLine, microphoneErrorKey } from "./voice.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */

/**
 * What the voice input needs from the app.
 * @typedef {object} VoiceHooks
 * @property {(key: string, params?: Record<string, string | number>) => string} t
 *   - Interface text lookup.
 * @property {() => Language} getLanguage - Interface language, sent to
 *   Whisper as the expected language.
 * @property {string} prefix - Id of the record button; the other elements
 *   use it as a prefix (`<prefix>-label`, `<prefix>-status`...).
 * @property {string} labelKey - Interface text of the record button.
 * @property {string} [dialogId] - Dialog the box sits in: closing it
 *   resets the box and drops a late answer.
 * @property {(lines: VoiceLine[]) => Promise<number>} [onApply] - Make the
 *   suggested changes; returns how many were made. Without it the
 *   suggestions are only shown.
 */

/** @typedef {import("./voice.js").VoiceLine} VoiceLine */

// Constants ------------------------------------------------------------------

/** Longest recording, in seconds; it stops by itself after this. */
export const MAX_RECORDING_SECONDS = 30;

/** Largest recording sent, in bytes (the server checks it too). */
export const MAX_AUDIO_BYTES = 700_000;

/** Formats to record in, best first: WebM/Opus (Chrome, Android, Firefox),
 * then MP4/AAC (Safari, iOS). */
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

/** Speech needs little: 32 kbit/s keeps 30 seconds near 120 KB. */
const RECORDING_BITS_PER_SECOND = 32_000;

/** Error codes of the API that have their own message. */
const KNOWN_ERRORS = new Set([
  "voice_not_configured",
  "claude_not_configured",
  "voice_limit",
  "voice_nothing_heard",
  "voice_failed",
]);

// Helpers --------------------------------------------------------------------

/**
 * Get an element by id.
 * @template {HTMLElement} T
 * @param {string} id - Element id.
 * @returns {T} The element.
 */
function byId(id) {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id}`);
  }
  return /** @type {T} */ (element);
}

/**
 * True when this browser can record audio.
 * @returns {boolean} Recording is possible.
 */
function canRecord() {
  return typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

/**
 * The site's microphone permission: "prompt" means the browser will ask.
 * Some browsers cannot tell (no Permissions API, or no "microphone" name
 * in it), hence "unknown".
 * @returns {Promise<PermissionState | "unknown">} Permission state.
 */
async function microphonePermission() {
  try {
    const status = await navigator.permissions.query({ name: /** @type {PermissionName} */ ("microphone") });
    return status.state;
  } catch {
    return "unknown";
  }
}

/**
 * A blob as base64, without the `data:` prefix.
 * @param {Blob} blob - Recording.
 * @returns {Promise<string>} Base64 text.
 */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Voice input ----------------------------------------------------------------

/**
 * One "Use voice" box: a record button, what was heard and the suggested
 * changes.
 */
export class VoiceInput {
  /**
   * @param {VoiceHooks} hooks - Links to the app.
   */
  constructor(hooks) {
    this.hooks = hooks;
    const { prefix } = hooks;
    /** @type {HTMLDialogElement | null} */
    this.dialog = hooks.dialogId ? byId(hooks.dialogId) : null;
    this.button = /** @type {HTMLButtonElement} */ (byId(prefix));
    this.label = byId(`${prefix}-label`);
    this.cancelButton = /** @type {HTMLButtonElement} */ (byId(`${prefix}-cancel`));
    this.status = byId(`${prefix}-status`);
    this.result = byId(`${prefix}-result`);
    this.text = byId(`${prefix}-text`);
    this.suggestions = byId(`${prefix}-suggestions`);
    this.lines = byId(`${prefix}-lines`);
    this.suggestStatus = byId(`${prefix}-suggest-status`);
    /** @type {HTMLButtonElement | null} */
    this.applyButton = hooks.onApply ? byId(`${prefix}-apply`) : null;
    /** "That's not what I meant", under the result. */
    this.feedback = new VoiceFeedback(byId(`${prefix}-feedback`), hooks.t);
    // With every change unticked there is nothing to apply.
    this.lines.addEventListener("change", () => {
      if (this.applyButton) {
        this.applyButton.disabled = !this.checkboxes().some((checkbox) => checkbox.checked);
      }
    });
    /** The changes the "Apply" button can make. @type {VoiceLine[]} */
    this.pending = [];
    /** @type {MediaRecorder | null} */
    this.recorder = null;
    /** @type {number | undefined} */
    this.timer = undefined;
    /** Recordings to throw away instead of sending (dialog closed). */
    this.discarded = new WeakSet();
    // Bumped on every request and when the dialog closes, so a late answer
    // never shows in a dialog opened again.
    this.requestNumber = 0;
    /** Waiting for the microphone (a second tap must not ask again). */
    this.starting = false;
  }

  /**
   * Wire the buttons; the dialog's close, if any, resets the box.
   * @returns {void}
   */
  start() {
    this.reset();
    this.button.addEventListener("click", () => {
      if (this.recorder) {
        this.stopRecorder(true);
      } else if (!this.starting) {
        void this.record();
      }
    });
    this.cancelButton.addEventListener("click", () => {
      this.stopRecorder(false);
      this.status.textContent = this.hooks.t("voice.cancelled");
      this.button.focus();
    });
    this.applyButton?.addEventListener("click", () => void this.apply());
    this.dialog?.addEventListener("close", () => this.reset());
  }

  /**
   * Back to the start: stop recording, hide the last text.
   * @param {{ keepFeedback?: boolean }} [options] - `keepFeedback` leaves
   *   "That's not what I meant" on screen, with anything typed in it.
   * @returns {void}
   */
  reset({ keepFeedback = false } = {}) {
    if (!keepFeedback) this.feedback.hide();
    this.requestNumber += 1;
    this.stopRecorder(false);
    this.button.disabled = false;
    this.result.hidden = true;
    this.text.textContent = "";
    this.status.textContent = "";
    this.suggestions.hidden = true;
    this.lines.replaceChildren();
    this.suggestStatus.textContent = "";
    this.pending = [];
    if (this.applyButton) {
      this.applyButton.hidden = true;
      this.applyButton.disabled = false;
    }
    this.label.textContent = this.hooks.t(this.hooks.labelKey);
  }

  /**
   * Record until the person taps again or the time limit passes; the
   * recorder's "stop" event then sends the audio.
   * @returns {Promise<void>}
   */
  async record() {
    const { t } = this.hooks;
    if (!canRecord()) {
      this.status.textContent = t("voice.noMicrophone");
      return;
    }
    // Ask for the microphone before any `await`: Safari on iPhone only
    // shows its permission prompt while the tap is still being handled,
    // and silently refuses once the code has waited for anything else.
    const streamRequest = navigator.mediaDevices.getUserMedia({ audio: true });
    this.starting = true;
    // Say a prompt is coming, as it can be easy to miss; the permission
    // check runs alongside, never before, the request above.
    void microphonePermission().then((permission) => {
      if (this.starting && permission !== "granted") {
        this.status.textContent = t("voice.askingPermission");
      }
    });
    let stream;
    try {
      stream = await streamRequest;
    } catch (error) {
      this.starting = false;
      const name = error instanceof DOMException ? error.name : String(error);
      console.warn("[llistacompra] Microphone not opened", error);
      const permission = await microphonePermission();
      const browser = describeBrowser(navigator.userAgent, navigator.maxTouchPoints);
      // A second line with what the browser said, so the person can pass
      // it on when the message alone does not explain it.
      const inAppleApp = isInstalledOnApple(navigator);
      const homeScreen = inAppleApp ? " · home screen" : "";
      const details = `${name} · ${permission} · ${browser.label}${homeScreen}`;
      this.status.textContent = `${t(microphoneErrorKey(name, permission, browser, inAppleApp), { app: browser.app })}\n${t("voice.details", { details })}`;
      return;
    }
    this.starting = false;
    if (this.dialog && !this.dialog.open) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const mimeType = RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    /** @type {MediaRecorder} */
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: RECORDING_BITS_PER_SECOND });
    } catch (error) {
      // Some browsers refuse a format or bit rate they listed; say so
      // instead of doing nothing.
      console.warn("[llistacompra] Recorder not started", error);
      stream.getTracks().forEach((track) => track.stop());
      this.status.textContent = t("voice.micFailed");
      return;
    }
    /** @type {Blob[]} */
    const chunks = [];
    recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
    recorder.addEventListener("stop", () => {
      stream.getTracks().forEach((track) => track.stop());
      if (!this.discarded.has(recorder)) {
        void this.send(new Blob(chunks, { type: recorder.mimeType }));
      }
    });
    this.recorder = recorder;
    this.feedback.hide();
    this.result.hidden = true;
    this.suggestions.hidden = true;
    this.suggestStatus.textContent = "";
    this.pending = [];
    if (this.applyButton) this.applyButton.hidden = true;
    recorder.start();
    this.button.setAttribute("aria-pressed", "true");
    this.cancelButton.hidden = false;
    this.label.textContent = t("voice.stop");
    const startedAt = Date.now();
    const tick = () => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      if (seconds >= MAX_RECORDING_SECONDS) {
        this.stopRecorder(true);
        return;
      }
      this.status.textContent = t("voice.listening", { seconds: MAX_RECORDING_SECONDS - seconds });
    };
    tick();
    this.timer = window.setInterval(tick, 500);
  }

  /**
   * Stop recording.
   * @param {boolean} send - Send what was recorded (false throws it away).
   * @returns {void}
   */
  stopRecorder(send) {
    window.clearInterval(this.timer);
    this.button.setAttribute("aria-pressed", "false");
    this.cancelButton.hidden = true;
    this.label.textContent = this.hooks.t(this.hooks.labelKey);
    const recorder = this.recorder;
    this.recorder = null;
    if (!recorder) {
      return;
    }
    if (!send) {
      this.discarded.add(recorder);
    }
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
  }

  /**
   * Send a recording to Whisper and show the text.
   * @param {Blob} blob - Recording.
   * @returns {Promise<void>}
   */
  async send(blob) {
    const { t, getLanguage } = this.hooks;
    if (blob.size > MAX_AUDIO_BYTES) {
      this.status.textContent = t("voice.tooLong");
      return;
    }
    if (blob.size === 0) {
      this.status.textContent = t("voice.errors.voice_nothing_heard");
      return;
    }
    const number = ++this.requestNumber;
    this.button.disabled = true;
    this.status.textContent = t("voice.working");
    try {
      const audio = await blobToBase64(blob);
      const { body } = await apiRequest("POST", "voice/transcribe", { audio, language: getLanguage() });
      if (number !== this.requestNumber) return;
      this.text.textContent = body.text;
      this.result.hidden = false;
      this.status.textContent = "";
      const suggestionId = await this.suggest(body.text, number);
      if (number !== this.requestNumber) return;
      // Without suggestions (Claude failed), what was heard can still be
      // wrong: report the transcription.
      this.feedback.offer(suggestionId ?? body.requestId ?? null);
    } catch (error) {
      if (number !== this.requestNumber) return;
      const code = error instanceof ApiError ? error.code : "";
      this.status.textContent = KNOWN_ERRORS.has(code) ? t(`voice.errors.${code}`) : t("errors.generic");
    } finally {
      if (number === this.requestNumber) this.button.disabled = false;
    }
  }

  /**
   * Ask Claude what the text wants changed and show the suggestions. A
   * failure here keeps the text on screen, with its own message.
   * @param {string} text - What was said.
   * @param {number} number - Request number, to drop late answers.
   * @returns {Promise<string | null>} Id of the logged request, for a
   *   report, or null when it failed.
   */
  async suggest(text, number) {
    const { t, getLanguage } = this.hooks;
    const language = getLanguage();
    this.suggestStatus.textContent = t("voice.suggesting");
    try {
      const { body } = await apiRequest("POST", "voice/interpret", { text, language });
      const requestId = body.requestId ?? null;
      if (number !== this.requestNumber) return requestId;
      renderVoiceLines(this.lines, body.lines, language, t, this.applyButton !== null);
      this.suggestions.hidden = false;
      if (!this.applyButton) {
        this.suggestStatus.textContent = t("voice.notApplied");
        return requestId;
      }
      this.pending = body.lines.filter(isActionLine);
      this.applyButton.hidden = this.pending.length === 0;
      this.applyButton.disabled = false;
      this.suggestStatus.textContent = this.pending.length > 0 ? t("voice.checkThenApply") : "";
      return requestId;
    } catch (error) {
      if (number !== this.requestNumber) return null;
      const code = error instanceof ApiError ? error.code : "";
      this.suggestStatus.textContent = KNOWN_ERRORS.has(code) ? t(`voice.errors.${code}`) : t("errors.generic");
      return null;
    }
  }

  /**
   * The checkbox of each pending change, in the same order.
   * @returns {HTMLInputElement[]} Checkboxes.
   */
  checkboxes() {
    return /** @type {HTMLInputElement[]} */ ([...this.lines.querySelectorAll(".voice-check")]);
  }

  /**
   * Make the changes left ticked (the "Apply" button), then clear the box
   * and say how many were made.
   * @returns {Promise<void>}
   */
  async apply() {
    const { t, onApply } = this.hooks;
    if (!onApply || !this.applyButton || this.pending.length === 0) {
      return;
    }
    const chosen = this.pending.filter((_line, index) => this.checkboxes()[index]?.checked);
    const number = this.requestNumber;
    this.applyButton.disabled = true;
    this.button.disabled = true;
    this.checkboxes().forEach((checkbox) => { checkbox.disabled = true; });
    try {
      const count = await onApply(chosen);
      if (number !== this.requestNumber) return;
      // A mistake is often only seen once it is on the list.
      this.reset({ keepFeedback: true });
      this.status.textContent = t("voice.applied", { count });
    } catch {
      if (number !== this.requestNumber) return;
      this.applyButton.disabled = false;
      this.button.disabled = false;
      this.checkboxes().forEach((checkbox) => { checkbox.disabled = false; });
      this.suggestStatus.textContent = t("voice.applyFailed");
    }
  }
}
