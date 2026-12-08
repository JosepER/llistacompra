/**
 * Secret check for the GitHub Actions workflow (.github/workflows/alpha.yml).
 *
 *   node server/scripts/ci-secrets.js MONGODB_URI CLOUDFLARE_API_TOKEN ...
 *
 * Fails with a readable message when a repository secret is missing, and
 * hides the parts of the MongoDB connection string from the logs. GitHub
 * already hides each whole secret, but an error message could show only a
 * piece of it (such as the cluster's host name), and the repository's logs
 * are public.
 * @module server/scripts/ci-secrets
 */

import { pathToFileURL } from "node:url";

// Masking --------------------------------------------------------------------

/**
 * The pieces of a MongoDB connection string worth hiding on their own: user
 * name, password (raw and decoded), host names and the cluster name.
 * @param {string} uri - Connection string, e.g.
 *   `mongodb+srv://user:pass@cluster0.abcde.mongodb.net/?appName=x`.
 * @returns {string[]} Distinct pieces, longest first, at least 4 characters
 *   long (shorter ones would hide ordinary words all over the log).
 */
export function connectionStringParts(uri) {
  const match = /^[a-z+]+:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^/?]+)/i.exec(uri.trim());
  if (!match) {
    return [];
  }
  const [, user = "", password = "", hostList] = match;
  const hosts = hostList.split(",").map((host) => host.replace(/:\d+$/, ""));
  // "cluster0.abcde.mongodb.net" -> also "cluster0.abcde", which Atlas
  // error messages sometimes show without the domain.
  const clusters = hosts.map((host) => host.replace(/\.mongodb\.net$/i, ""));
  const pieces = [user, password, safeDecode(password), ...hosts, ...clusters];
  return [...new Set(pieces)]
    .filter((piece) => piece.length >= 4)
    .sort((a, b) => b.length - a.length);
}

/**
 * Decode a URL-encoded value, keeping it as it is when it is not valid.
 * @param {string} value - Possibly percent-encoded text.
 * @returns {string} Decoded text.
 */
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Main -----------------------------------------------------------------------

/**
 * Check the named variables and print the mask commands.
 * @param {string[]} names - Environment variable names that must be set.
 * @param {Record<string, string | undefined>} env - Environment.
 * @returns {number} Exit code: 0 when all are set, 1 otherwise.
 */
function main(names, env) {
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    console.error(
      `Missing repository secret(s): ${missing.join(", ")}. Add them in Settings → Secrets and variables → Actions (see server/README.md).`,
    );
    return 1;
  }
  if (env.MONGODB_URI) {
    for (const piece of connectionStringParts(env.MONGODB_URI)) {
      // A workflow command: GitHub hides this text in every later line of
      // the job, and does not show the command itself.
      console.log(`::add-mask::${piece}`);
    }
  }
  console.log(`Secrets present: ${names.join(", ")}.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2), process.env);
}
