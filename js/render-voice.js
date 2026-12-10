/**
 * DOM rendering of the suggested actions of a voice request
 * (docs/NEXT_STAGES_PLAN.md, 3.1). It only draws, with `createElement` and
 * `textContent` (the lines hold words people said); events live in
 * voice-input.js.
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

// Suggestions ----------------------------------------------------------------

/**
 * Draw the suggested actions, one per line with its symbol (+ add, ✎
 * change, − remove, ✨ new product, ✓ already there, ? not sure). They
 * have no checkboxes yet: nothing can be applied in this step.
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
    ...lines.map((line) => {
      const { icon, text, note } = describeVoiceLine(line, language, t);
      const body = createElement("span", { class: "voice-line-body" }, [createElement("span", {}, [text])]);
      if (note) {
        body.append(createElement("span", { class: "voice-line-note" }, [note]));
      }
      return createElement("li", { class: `voice-line ${isActionLine(line) ? "action" : "info"}` }, [
        createElement("span", { class: `voice-icon ${line.kind}`, "aria-hidden": "true" }, [icon]),
        body,
      ]);
    }),
  );
}
