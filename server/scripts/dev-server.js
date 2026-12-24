/**
 * Local alpha without any account or install: serves the app and the API
 * on http://localhost:8787 with the in-memory database, seeded from
 * data/products.json. Data is lost when the server stops.
 *
 *   npm run dev:local            (from server/)
 *
 * It prints personal links for an admin and two members who share a list,
 * so every feature can be tried in two browsers (or one normal and one
 * private window).
 * @module server/scripts/dev-server
 */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API_PREFIX, handleApi } from "../src/app.js";
import { createMemoryDb } from "../src/db/memory.js";
import { ensureIndexes } from "../src/db/indexes.js";
import { seedCatalogue } from "../src/seed.js";
import { createAccount } from "../src/store.js";

// Settings -------------------------------------------------------------------

const PORT = Number(process.env.PORT ?? 8787);
const ORIGIN = `http://localhost:${PORT}`;
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Folders the Worker does not serve either (.assetsignore). */
const HIDDEN_TOP_FOLDERS = new Set(["server", "tests", "docs", "node_modules", ".git"]);

/** @type {Record<string, string>} */
const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

// Static files ---------------------------------------------------------------

/**
 * Serve a file of the app, or 404.
 * @param {string} pathname - URL path.
 * @returns {Promise<Response>} The file.
 */
async function serveStatic(pathname) {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
  const topFolder = relative.split(sep)[0];
  if (relative.startsWith("..") || HIDDEN_TOP_FOLDERS.has(topFolder)) {
    return new Response("Not found", { status: 404 });
  }
  const filePath = join(ROOT, relative === "" ? "index.html" : relative);
  try {
    const body = await readFile(filePath.endsWith(sep) ? join(filePath, "index.html") : filePath);
    return new Response(body, { headers: { "content-type": CONTENT_TYPES[extname(filePath)] ?? "application/octet-stream" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

// Server ---------------------------------------------------------------------

const db = createMemoryDb();
await ensureIndexes(db);
await seedCatalogue(
  db,
  JSON.parse(await readFile(join(ROOT, "data/products.json"), "utf8")),
  JSON.parse(await readFile(join(ROOT, "server/seed/tags.json"), "utf8")),
  new Date(),
);
const now = new Date();
const admin = await createAccount(db, { displayName: "Josep", role: "admin", householdId: null, origin: ORIGIN, now });
const anna = await createAccount(db, { displayName: "Anna", role: "member", householdId: null, origin: ORIGIN, now });
const marc = await createAccount(db, { displayName: "Marc", role: "member", householdId: anna.householdId, origin: ORIGIN, now });

// Voice suggestions and the catalogue agents work locally when
// ANTHROPIC_API_KEY is set in the shell (real Claude calls, real cost).
// Recordings need Workers AI, which only exists on Cloudflare.
const CLAUDE_ENV = {
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  VOICE_MODEL: process.env.VOICE_MODEL,
  CURATION_MODEL: process.env.CURATION_MODEL,
};

const server = createServer(async (incoming, outgoing) => {
  const url = new URL(incoming.url ?? "/", ORIGIN);
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of incoming) {
    chunks.push(chunk);
  }
  const hasBody = !["GET", "HEAD"].includes(incoming.method ?? "GET");
  const request = new Request(url, {
    method: incoming.method,
    headers: /** @type {Record<string, string>} */ (incoming.headers),
    body: hasBody ? Buffer.concat(chunks) : undefined,
  });
  const response = url.pathname.startsWith(API_PREFIX)
    ? await handleApi(request, { db, env: CLAUDE_ENV })
    : await serveStatic(url.pathname);
  /** @type {Record<string, string | string[]>} */
  const headers = Object.fromEntries(
    [...response.headers.entries()].filter(([name]) => name !== "set-cookie"),
  );
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    headers["set-cookie"] = cookies;
  }
  outgoing.writeHead(response.status, headers);
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});

server.listen(PORT, () => {
  console.log(`llistacompra alpha (in-memory) on ${ORIGIN}\n`);
  console.log(`Admin Josep:          ${admin.link}`);
  console.log(`Anna (shares a list): ${anna.link}`);
  console.log(`Marc (shares a list): ${marc.link}`);
  console.log(`\nAdmin page: ${ORIGIN}/admin.html (after opening Josep's link)`);
});
