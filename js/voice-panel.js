/**
 * The voice dialog of the alpha (docs/NEXT_STAGES_PLAN.md, 3.1): record
 * what the person says (or take what they type), send it to
 * `POST voice/interpret` and show the confirmation sheet.
 *
 * This step stops at the sheet: "Apply" stays disabled and nothing on the
 * list changes. Only accounts with voice switched on see the microphone
 * button; GitHub Pages never does.
 * @module voice-panel
 */

import { ApiError, apiRequest } from "./api.js";
import { renderVoiceLines } from "./render-voice.js";
import { MAX_AUDIO_BYTES, MAX_RECORDING_SECONDS } from "./voice.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./render.js").TranslateFn} TranslateFn */

/**
 * What the panel needs from main.js.
 * @typedef {object} VoiceHooks
 * @property {TranslateFn} t - Interface text lookup.
 * @property {() => Language} getLanguage - Interface language.
 */

// Constants ------------------------------------------------------------------

/** Formats to record in, best first: WebM/Opus (Chrome, Android, Firefox),
 * then MP4/AAC (Safari, iOS). Whisper reads both. */
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

/** Speech needs little: 32 kbit/s keeps 30 seconds near 120 KB. */
const RECORDING_BITS_PER_SECOND = 32_000;

/** Error codes of the API that have their own message. */
const KNOWN_ERRORS = new Set([
  "voice_not_allowed",
  "voice_not_configured",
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

// Panel ----------------------------------------------------------------------

/**
 * The voice button and dialog.
 */
export class VoicePanel {
  /**
   * @param {VoiceHooks} hooks - Links to main.js.
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.button = /** @type {HTMLButtonElement} */ (byId("voice-button"));
    this.dialog = /** @type {HTMLDialogElement} */ (byId("voice-dialog"));
    this.recordButton = /** @type {HTMLButtonElement} */ (byId("voice-record"));
    this.recordLabel = byId("voice-record-label");
    this.status = byId("voice-status");
    this.textInput = /** @type {HTMLInputElement} */ (byId("voice-text"));
    this.sendButton = /** @type {HTMLButtonElement} */ (byId("voice-send"));
    this.result = byId("voice-result");
    this.transcript = byId("voice-transcript");
    this.lines = byId("voice-lines");
    /** @type {MediaRecorder | null} */
    this.recorder = null;
    /** @type {number | undefined} */
    this.timer = undefined;
    // Bumped on every new request and when the dialog closes, so an answer
    // that arrives late never shows over a newer one.
    this.requestNumber = 0;
    /** Recordings to throw away instead of sending (dialog closed). */
    this.discarded = new WeakSet();
  }

  /**
   * Show the microphone button and wire the dialog.
   * @returns {void}
   */
  start() {
    this.button.hidden = false;
    // Set here, not with data-i18n: the page's redraws would otherwise
    // turn "Stop" back into "Speak" while recording.
    this.recordLabel.textContent = this.hooks.t("voice.speak");
    this.button.addEventListener("click", () => this.open());
    this.recordButton.addEventListener("click", () => {
      if (this.recorder) {
        this.stopRecorder(true);
      } else {
        void this.record();
      }
    });
    this.sendButton.addEventListener("click", () => this.sendText());
    this.textInput.addEventListener("keydown", (event) => {
      // Enter would submit the dialog's form and close it.
      if (event.key === "Enter") {
        event.preventDefault();
        this.sendText();
      }
    });
    this.dialog.addEventListener("close", () => this.reset());
  }

  /**
   * Open the dialog and start listening straight away (one tap less), or
   * offer typing when this browser cannot record.
   * @returns {void}
   */
  open() {
    this.reset();
    this.dialog.showModal();
    if (canRecord()) {
      void this.record();
    } else {
      this.recordButton.hidden = true;
      this.showStatus(this.hooks.t("voice.noMicrophone"));
      this.textInput.focus();
    }
  }

  /**
   * Back to the empty dialog: stop recording, forget the last answer.
   * @returns {void}
   */
  reset() {
    this.requestNumber += 1;
    this.stopRecorder(false);
    this.result.hidden = true;
    this.lines.replaceChildren();
    this.textInput.value = "";
    this.setBusy(false);
    this.showStatus("");
  }

  // Recording ----------------------------------------------------------------

  /**
   * Record until the person taps again or the time limit passes, then send.
   * @returns {Promise<void>}
   */
  async record() {
    const { t } = this.hooks;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.showStatus(t("voice.micDenied"));
      return;
    }
    if (!this.dialog.open) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const mimeType = RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: RECORDING_BITS_PER_SECOND });
    /** @type {Blob[]} */
    const chunks = [];
    recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
    recorder.addEventListener("stop", () => {
      stream.getTracks().forEach((track) => track.stop());
      if (!this.discarded.has(recorder)) {
        void this.sendAudio(new Blob(chunks, { type: recorder.mimeType }));
      }
    });
    this.recorder = recorder;
    this.result.hidden = true;
    recorder.start();
    this.recordButton.setAttribute("aria-pressed", "true");
    this.recordLabel.textContent = t("voice.stop");
    const startedAt = Date.now();
    const tick = () => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      if (seconds >= MAX_RECORDING_SECONDS) {
        this.stopRecorder(true);
        return;
      }
      this.showStatus(t("voice.listening", { seconds: MAX_RECORDING_SECONDS - seconds }));
    };
    tick();
    this.timer = window.setInterval(tick, 500);
  }

  /**
   * Stop recording; the recorder's "stop" event then sends the audio.
   * @param {boolean} send - Send what was recorded (false throws it away).
   * @returns {void}
   */
  stopRecorder(send) {
    window.clearInterval(this.timer);
    this.recordButton.setAttribute("aria-pressed", "false");
    this.recordLabel.textContent = this.hooks.t("voice.speak");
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

  // Sending ------------------------------------------------------------------

  /**
   * Send a recording.
   * @param {Blob} blob - Recording.
   * @returns {Promise<void>}
   */
  async sendAudio(blob) {
    if (blob.size > MAX_AUDIO_BYTES) {
      this.showStatus(this.hooks.t("voice.tooLong"));
      return;
    }
    if (blob.size === 0) {
      this.showStatus(this.hooks.t("voice.errors.voice_nothing_heard"));
      return;
    }
    await this.send({ audio: await blobToBase64(blob) });
  }

  /**
   * Send what was typed.
   * @returns {void}
   */
  sendText() {
    const text = this.textInput.value.trim();
    if (!text) {
      this.textInput.focus();
      return;
    }
    this.stopRecorder(false);
    void this.send({ text });
  }

  /**
   * Ask the server what to change and show the sheet.
   * @param {{ text?: string, audio?: string }} body - Typed text or audio.
   * @returns {Promise<void>}
   */
  async send(body) {
    const { t, getLanguage } = this.hooks;
    const language = getLanguage();
    const number = ++this.requestNumber;
    this.setBusy(true);
    this.result.hidden = true;
    this.showStatus(t("voice.working"));
    try {
      const { body: answer } = await apiRequest("POST", "voice/interpret", { ...body, language });
      if (number !== this.requestNumber) return;
      this.transcript.textContent = answer.transcript;
      renderVoiceLines(this.lines, answer.lines, language, t);
      this.result.hidden = false;
      this.showStatus("");
    } catch (error) {
      if (number !== this.requestNumber) return;
      const code = error instanceof ApiError ? error.code : "";
      this.showStatus(KNOWN_ERRORS.has(code) ? t(`voice.errors.${code}`) : t("errors.generic"));
    } finally {
      if (number === this.requestNumber) this.setBusy(false);
    }
  }

  // Display ------------------------------------------------------------------

  /**
   * Disable the inputs while a request runs.
   * @param {boolean} busy - A request is running.
   * @returns {void}
   */
  setBusy(busy) {
    this.recordButton.disabled = busy;
    this.sendButton.disabled = busy;
    this.textInput.disabled = busy;
  }

  /**
   * Show a status message under the microphone ("" hides it).
   * @param {string} message - Message.
   * @returns {void}
   */
  showStatus(message) {
    this.status.textContent = message;
  }
}
