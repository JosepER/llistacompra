/**
 * What was deployed: written again by .github/workflows/alpha.yml just
 * before each Worker deploy (server/scripts/build-info.js). The copy in the
 * repository has no stage, date or commit, which is what GitHub Pages and a
 * local server use; js/version.js then works the stage out from the
 * address.
 * @module build-info
 */

/** @type {import("./version.js").BuildInfo} */
export const BUILD_INFO = Object.freeze({ stage: "", date: "", commit: "" });
