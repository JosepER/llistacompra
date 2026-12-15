/**
 * The version tag at the top right of the page: which deployment this is
 * (alpha, pre-deployment, static pre-alpha deployment or a local copy) and
 * which code it runs. Pure functions; the tag is drawn by render.js.
 * @module version
 */

// Types ----------------------------------------------------------------------

/**
 * Facts written at deploy time (js/build-info.js).
 * @typedef {object} BuildInfo
 * @property {string} stage - `"alpha"`, `"pre-deployment"`, or `""` when
 *   nothing was deployed by the workflow (GitHub Pages, local server).
 * @property {string} date - Commit date, `YYYY-MM-DD`, or `""`.
 * @property {string} commit - Full commit hash, or `""`.
 */

/**
 * Where the page runs.
 * @typedef {"alpha" | "pre-deployment" | "static" | "local"} Stage
 */

/**
 * What the tag shows.
 * @typedef {object} VersionTag
 * @property {Stage} stage - Where the page runs.
 * @property {string} labelKey - Interface text key of the stage name.
 * @property {string} version - Calendar version such as `"v2026.12.12"`,
 *   or `""` when unknown.
 * @property {string} commit - Short commit hash (7 characters), or `""`.
 */

// Stage ----------------------------------------------------------------------

/** Interface text key of each stage's name. */
const STAGE_LABEL_KEYS = Object.freeze({
  alpha: "version.alpha",
  "pre-deployment": "version.preDeployment",
  static: "version.static",
  local: "version.local",
});

/**
 * Work out where the page runs.
 * @param {BuildInfo} info - Deploy facts.
 * @param {string} hostname - `location.hostname`.
 * @returns {Stage} The stage.
 */
export function buildStage(info, hostname) {
  if (info.stage === "alpha" || info.stage === "pre-deployment") {
    return info.stage;
  }
  // GitHub Pages serves the repository as committed, with no deploy step
  // to write the stage.
  return hostname.endsWith("github.io") ? "static" : "local";
}

// Tag ------------------------------------------------------------------------

/**
 * Everything the version tag shows.
 * @param {BuildInfo} info - Deploy facts.
 * @param {string} hostname - `location.hostname`.
 * @returns {VersionTag} Stage, version and short commit.
 */
export function versionTag(info, hostname) {
  const stage = buildStage(info, hostname);
  // Calendar versioning (the commit date) needs no one to remember to bump
  // a number; the commit tells two deploys of the same day apart.
  const version = /^\d{4}-\d{2}-\d{2}$/.test(info.date) ? `v${info.date.replaceAll("-", ".")}` : "";
  const commit = /^[0-9a-f]{7,40}$/i.test(info.commit) ? info.commit.slice(0, 7).toLowerCase() : "";
  return { stage, labelKey: STAGE_LABEL_KEYS[stage], version, commit };
}

/**
 * The version as one short text, for error reports: "v2026.12.15 1a2b3c4"
 * on a deploy, the stage otherwise ("local").
 * @param {BuildInfo} info - Deploy facts.
 * @param {string} hostname - `location.hostname`.
 * @returns {string} Version text.
 */
export function versionText(info, hostname) {
  const tag = versionTag(info, hostname);
  return [tag.stage, tag.version, tag.commit].filter(Boolean).join(" ");
}
