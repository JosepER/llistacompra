/**
 * Write js/build-info.js before a Worker deploy, so the app's version tag
 * says which deployment and which commit it is (js/version.js). Run by
 * .github/workflows/alpha.yml:
 *
 *   node server/scripts/build-info.js <alpha | pre-deployment> <commit> <date>
 *
 * On the pre-deployment it also renames the installable app
 * (manifest.webmanifest), so a phone with both can tell them apart. The
 * files are only changed on the workflow's machine, never committed.
 * @module server/scripts/build-info
 */

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Source ---------------------------------------------------------------------

/** Stages the workflow deploys. */
export const DEPLOY_STAGES = Object.freeze(["alpha", "pre-deployment"]);

/**
 * The text of js/build-info.js for one deploy.
 * @param {{ stage: string, commit: string, date: string }} info - Stage,
 *   full commit hash and commit date (`YYYY-MM-DD`).
 * @returns {string} JavaScript module source.
 * @throws {Error} When a value does not look right (it ends up in code).
 */
export function buildInfoSource(info) {
  if (!DEPLOY_STAGES.includes(info.stage)) {
    throw new Error(`Unknown stage "${info.stage}"; use ${DEPLOY_STAGES.join(" or ")}.`);
  }
  if (!/^[0-9a-f]{7,40}$/i.test(info.commit)) {
    throw new Error("The commit must be a hexadecimal hash.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(info.date)) {
    throw new Error("The date must look like 2026-12-12.");
  }
  const values = JSON.stringify({ stage: info.stage, date: info.date, commit: info.commit });
  return [
    "/**",
    " * Written by server/scripts/build-info.js for this deploy; the copy in the",
    " * repository has empty values.",
    " * @module build-info",
    " */",
    "",
    '/** @type {import("./version.js").BuildInfo} */',
    `export const BUILD_INFO = Object.freeze(${values});`,
    "",
  ].join("\n");
}

/**
 * The app manifest for one deploy: the pre-deployment gets its own name.
 * @param {string} source - manifest.webmanifest as committed.
 * @param {string} stage - Stage being deployed.
 * @returns {string} Manifest JSON.
 */
export function manifestSource(source, stage) {
  if (stage !== "pre-deployment") {
    return source;
  }
  // Launchers cut long names, so the short one starts with what differs.
  const manifest = { ...JSON.parse(source), name: "llistacompra (pre-deployment)", short_name: "Test llista" };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// Main -----------------------------------------------------------------------

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [stage = "", commit = "", date = ""] = process.argv.slice(2);
  try {
    writeFileSync(new URL("../../js/build-info.js", import.meta.url), buildInfoSource({ stage, commit, date }));
    const manifestUrl = new URL("../../manifest.webmanifest", import.meta.url);
    writeFileSync(manifestUrl, manifestSource(readFileSync(manifestUrl, "utf8"), stage));
    console.log(`Version tag: ${stage}, ${date}, ${commit.slice(0, 7)}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
