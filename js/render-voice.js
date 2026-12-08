/**
 * DOM rendering of the voice confirmation sheet (docs/NEXT_STAGES_PLAN.md,
 * 3.1). It only draws, with `createElement` and `textContent` (the lines
 * hold words people said); events live in voice-panel.js.
 * @module render-voice
 */

import { describeVoiceLine, isActionLine } from "./voice.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./render.js").TranslateFn} TranslateFn */
/** @typedef {import("./voice.js").VoiceLine} VoiceLine */

// Element builder ------------------------------------------------------------

/**
 * Create an element with attributes and children (same helper as
 * render.js, kept private to each module).
 * @param {string} tagName - Tag name.
 * @param {Record<string, string | boolean>} [attributes] - Attributes;
 *   `true` sets an empty attribute, `false` leaves it out.
 * @param {(Node | string)[]} [children] - Children.
 * @returns {HTMLElement} The element.
 */
function createElement(tagName, attributes = {}, children = []) {
  const element = document.createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === true) {
      element.setAttribute(name, "");
    } else if (value !== false) {
      element.setAttribute(name, value);
    }
  }
  element.append(...children);
  return element;
}

// Sheet ----------------------------------------------------------------------

/**
 * Draw the lines of the confirmation sheet. Changes get a checkbox,
 * ticked by default, so the person can leave one out; information lines
 * ("already on the list", "not sure") have none.
 * @param {HTMLElement} list - The `<ul>`.
 * @param {VoiceLine[]} lines - Checked lines from the server.
 * @param {Language} language - Interface language.
 * @param {TranslateFn} t - Interface text lookup.
 * @returns {void}
 */
export function renderVoiceLines(list, lines, language, t) {
  if (lines.length === 0) {
    list.replaceChildren(createElement("li", { class: "voice-line info" }, [t("voice.nothing")]));
    return;
  }
  list.replaceChildren(
    ...lines.map((line, index) => {
      const { icon, text, note } = describeVoiceLine(line, language, t);
      const id = `voice-line-${index}`;
      const body = createElement("span", { class: "voice-line-body" }, [
        isActionLine(line) ? createElement("label", { for: id }, [text]) : createElement("span", {}, [text]),
      ]);
      if (note) {
        body.append(createElement("span", { class: "voice-line-note" }, [note]));
      }
      const children = [createElement("span", { class: `voice-icon ${line.kind}`, "aria-hidden": "true" }, [icon]), body];
      if (isActionLine(line)) {
        children.unshift(
          createElement("input", { type: "checkbox", id, checked: true, "data-line": String(index) }),
        );
      }
      return createElement("li", { class: `voice-line ${isActionLine(line) ? "action" : "info"}` }, children);
    }),
  );
}
