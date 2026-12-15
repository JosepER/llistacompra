/**
 * Report the errors the app does not catch to the alpha's error log
 * (`POST logs/client-error`, docs/NEXT_STAGES_PLAN.md, stage 6), so the
 * owner sees on the admin page what broke on someone's phone. Only used
 * with an account: the static pre-alpha deployment has no server to tell.
 * @module error-report
 */

// Types ----------------------------------------------------------------------

/**
 * What the app sends about one error.
 * @typedef {object} ErrorReport
 * @property {string} message - E.g. "TypeError: x is undefined".
 * @property {string} where - File and line, e.g. "sync.js:42".
 * @property {string} appVersion - Version tag text.
 */

// Constants ------------------------------------------------------------------

/** Reports per page load: a loop that throws must not flood the server
 * (it also limits reports per person per day). */
export const MAX_REPORTS_PER_PAGE = 5;

/** Longest message sent; the server cuts at the same length. */
const MAX_MESSAGE_LENGTH = 500;

// Describing -----------------------------------------------------------------

/**
 * The file name and line of a script address, without the site address
 * (the path is the same everywhere and only adds noise).
 * @param {string} source - Script URL.
 * @param {number} [line] - Line number.
 * @returns {string} E.g. "sync.js:42", or "".
 */
export function shortWhere(source, line) {
  const file = source.split(/[?#]/)[0].split("/").pop() ?? "";
  if (!file) {
    return "";
  }
  return line ? `${file}:${line}` : file;
}

/**
 * Turn a thrown value (or a rejection reason) into a report.
 * @param {unknown} error - Error, string or anything else.
 * @param {string} [fallbackWhere] - Place to use when the error has no
 *   stack, e.g. from the `error` event.
 * @returns {{ message: string, where: string }} Message and place.
 */
export function describeError(error, fallbackWhere = "") {
  if (error instanceof Error) {
    const frame = (error.stack ?? "").split("\n").find((line) => /\.js:\d+/.test(line)) ?? "";
    const match = frame.match(/([^/\s(]+\.js):(\d+)/);
    return {
      message: `${error.name}: ${error.message}`.slice(0, MAX_MESSAGE_LENGTH),
      where: match ? `${match[1]}:${match[2]}` : fallbackWhere,
    };
  }
  return { message: String(error).slice(0, MAX_MESSAGE_LENGTH), where: fallbackWhere };
}

// Listening ------------------------------------------------------------------

/**
 * Listen for uncaught errors and unhandled promise rejections and send
 * each different one once, up to `MAX_REPORTS_PER_PAGE`. A failed report
 * is dropped: reporting must never cause errors of its own.
 * @param {(report: ErrorReport) => Promise<unknown>} send - Sends one report.
 * @param {string} appVersion - Version tag text, e.g. "v2026.12.15 1a2b3c4".
 * @returns {void}
 */
export function installErrorReporting(send, appVersion) {
  const sent = new Set();

  /**
   * Send one report unless it was sent already or the page is over its
   * allowance.
   * @param {{ message: string, where: string }} described - The error.
   * @returns {void}
   */
  const report = ({ message, where }) => {
    const key = `${message}|${where}`;
    if (sent.has(key) || sent.size >= MAX_REPORTS_PER_PAGE) {
      return;
    }
    sent.add(key);
    send({ message, where, appVersion }).catch(() => {});
  };

  window.addEventListener("error", (event) => {
    report(describeError(event.error ?? event.message, shortWhere(event.filename ?? "", event.lineno)));
  });
  window.addEventListener("unhandledrejection", (event) => {
    report(describeError(event.reason));
  });
}
