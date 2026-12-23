/**
 * DOM of the Logs section of the admin page (docs/NEXT_STAGES_PLAN.md,
 * stage 6): the activity log as sentences, errors grouped by message, and
 * voice requests with their cost. Everything is built with `textContent`:
 * messages, transcripts and names come from people and phones.
 * @module render-logs
 */

import { localizedName } from "./i18n.js";
import { createElement } from "./render-admin.js";
import { describeVoiceLine } from "./voice.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./render.js").TranslateFn} TranslateFn */

/**
 * Which log is shown.
 * @typedef {"activity" | "errors" | "voice"} LogTab
 */

// Constants ------------------------------------------------------------------

/** Events that have a sentence in the i18n files (`logs.event.<name>`). */
export const KNOWN_EVENTS = Object.freeze([
  "account.create",
  "account.new_link",
  "account.delete",
  "household.join",
  "household.leave",
  "product.suggest",
  "product.edit_suggested",
  "product.publish",
  "product.edit",
  "product.merge",
  "category.create",
  "tag.create",
  "tag.save",
  "catalogue.import",
]);

// Helpers --------------------------------------------------------------------

/**
 * A date and time in the interface language.
 * @param {string} value - ISO date.
 * @param {Language} language - Interface language.
 * @returns {string} E.g. "15 Dec 2026, 18:05".
 */
function formatTime(value, language) {
  return new Date(value).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Dollars with two decimals, or three below a cent so a single request
 * does not show as $0.00.
 * @param {number} value - Dollars.
 * @returns {string} E.g. "$0.006".
 */
export function formatCost(value) {
  return value > 0 && value < 0.01 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`;
}

/**
 * One row of a log list: a main line and a smaller line under it.
 * @param {string} main - Main text.
 * @param {string} detail - Detail text ("" for none).
 * @param {string} [className] - Extra class.
 * @returns {HTMLElement} The `<li>`.
 */
function logRow(main, detail, className = "") {
  const children = [createElement("span", { class: "log-main" }, [main])];
  if (detail) {
    children.push(createElement("span", { class: "log-detail" }, [detail]));
  }
  return createElement("li", { class: `log-row ${className}`.trim() }, children);
}

// Tabs -----------------------------------------------------------------------

/**
 * Mark the chosen tab and show only the filter that belongs to it.
 * @param {HTMLElement} tabs - The tab list.
 * @param {Partial<Record<LogTab, HTMLElement>>} filters - Filter of each tab
 *   that has one.
 * @param {LogTab} tab - Chosen tab.
 * @returns {void}
 */
export function renderLogTabs(tabs, filters, tab) {
  for (const button of tabs.querySelectorAll("[data-log-tab]")) {
    button.setAttribute("aria-selected", String(button.getAttribute("data-log-tab") === tab));
  }
  for (const [owner, filter] of Object.entries(filters)) {
    filter.hidden = owner !== tab;
  }
}

// Activity -------------------------------------------------------------------

/**
 * The sentence of one activity entry: "Josep published Oat drink".
 * @param {any} entry - Entry from `GET admin/logs/activity`.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {string} The sentence.
 */
export function activitySentence(entry, language, t) {
  const params = {
    user: entry.user ?? t("logs.someone"),
    target: entry.target ?? "",
    product: entry.productName ? localizedName(entry.productName, language) : entry.productId ?? "",
  };
  const sentence = KNOWN_EVENTS.includes(entry.event) ? t(`logs.event.${entry.event}`, params) : `${params.user}: ${entry.event}`;
  return entry.via ? `${sentence} ${t("logs.viaAgent")}` : sentence;
}

/**
 * Draw activity entries; with `append` they go after the ones shown
 * ("Load older").
 * @param {HTMLElement} list - The `<ul>`.
 * @param {any[]} entries - Entries.
 * @param {{ language: Language, t: TranslateFn, append: boolean }} options -
 *   Language, text lookup and whether to keep what is shown.
 * @returns {void}
 */
export function renderActivity(list, entries, { language, t, append }) {
  const rows = entries.map((entry) => logRow(activitySentence(entry, language, t), formatTime(entry.at, language)));
  if (append) {
    list.append(...rows);
  } else {
    list.replaceChildren(...(rows.length ? rows : [logRow(t("logs.empty"), "")]));
  }
}

// Errors ---------------------------------------------------------------------

/**
 * Draw grouped errors: "TypeError: … · sync.js:42", then how often, when
 * last, where it came from and who saw it.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {any[]} groups - Groups from `GET admin/logs/errors`.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderErrors(list, groups, language, t) {
  if (groups.length === 0) {
    list.replaceChildren(logRow(t("logs.noErrors"), ""));
    return;
  }
  list.replaceChildren(
    ...groups.map((group) => {
      const main = group.where ? `${group.message} · ${group.where}` : group.message;
      const detail = [
        t("logs.errorCount", { count: group.count, date: formatTime(group.lastAt, language) }),
        t(group.source === "app" ? "logs.fromApp" : "logs.fromServer"),
        group.appVersion,
        group.browser,
        group.users.join(", "),
      ]
        .filter(Boolean)
        .join(" · ");
      return logRow(main, detail, "log-error");
    }),
  );
}

// Voice ----------------------------------------------------------------------

/**
 * The words of a "That's not what I meant" report.
 * @param {{ reason: string, meant: string }} feedback - The report.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {string} E.g. "Not what they meant · Misheard · “2 pears”".
 */
export function feedbackText({ reason, meant }, t) {
  const why = reason ? t(`logs.reason.${reason}`) : "";
  return [t("logs.notMeant"), why, meant ? `“${meant}”` : ""].filter(Boolean).join(" · ");
}

/**
 * Draw the voice totals and requests.
 * @param {HTMLElement} summary - Line for the totals.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {any} body - Answer of `GET admin/logs/voice`.
 * @param {{ language: Language, t: TranslateFn, append: boolean }} options -
 *   Language, text lookup and whether to keep what is shown.
 * @returns {void}
 */
export function renderVoice(summary, list, body, { language, t, append }) {
  summary.textContent = t("logs.voiceTotals", {
    today: body.today.requests,
    todayCost: formatCost(body.today.costUsd),
    month: body.month.requests,
    monthCost: formatCost(body.month.costUsd),
    failed: body.month.failed,
  });
  if (body.reported > 0) {
    summary.append(` ${t("logs.reported", { count: body.reported })}`);
  }
  const rows = body.entries.map((/** @type {any} */ entry) => {
    const outcome = entry.ok ? t("logs.ok") : `${t("logs.failed")} (${entry.error ?? "?"})`;
    const parts = [entry.user ?? "?", t(`logs.step.${entry.step}`), outcome, `${(entry.ms / 1000).toFixed(1)} s`];
    if (entry.step === "interpret" && entry.ok) {
      parts.push(t("logs.suggestions", { count: entry.lineCount ?? 0 }), formatCost(entry.costUsd));
    }
    const said = entry.transcript ? `“${entry.transcript}”` : "";
    const row = logRow(parts.join(" · "), [formatTime(entry.at, language), said].filter(Boolean).join(" · "), entry.ok ? "" : "log-error");
    // What was suggested, to tell a wrong transcription from a wrong
    // suggestion.
    for (const line of entry.lines ?? []) {
      const { icon, text, note } = describeVoiceLine(line, language, t);
      row.append(createElement("span", { class: "log-detail" }, [`${icon} ${text}${note ? ` (${note})` : ""}`]));
    }
    if (entry.feedback) {
      row.append(createElement("span", { class: "log-feedback" }, [feedbackText(entry.feedback, t)]));
    }
    return row;
  });
  if (append) {
    list.append(...rows);
  } else {
    list.replaceChildren(...(rows.length ? rows : [logRow(t("logs.empty"), "")]));
  }
}
