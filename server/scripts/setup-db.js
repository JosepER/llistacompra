/**
 * One-off database tasks for the owner, run from a computer with the
 * MongoDB connection string (never from the Worker):
 *
 *   npm run setup-indexes             create the indexes
 *   npm run seed                      load data/products.json and tags
 *   npm run create-admin -- "Josep"   first admin account and its link
 *   npm run new-admin-link            new link for the admin (old one stops)
 *
 * Needs MONGODB_URI, and ALPHA_URL (the Worker address) for links. See
 * server/README.md.
 * @module server/scripts/setup-db
 */

import { readFileSync } from "node:fs";
import { ensureIndexes } from "../src/db/indexes.js";
import { openMongo } from "../src/db/mongo.js";
import { seedCatalogue } from "../src/seed.js";
import { col, createAccount, renewAccessKey } from "../src/store.js";

// Helpers --------------------------------------------------------------------

/**
 * Read a JSON file relative to this script.
 * @param {string} relativePath - Path from server/scripts/.
 * @returns {any} Parsed JSON.
 */
function readJson(relativePath) {
  return JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8"));
}

/**
 * The alpha address, without a trailing slash.
 * @returns {string} Origin used in personal links.
 */
function alphaOrigin() {
  const url = process.env.ALPHA_URL;
  if (!url) {
    throw new Error("Set ALPHA_URL to the Worker address, e.g. https://llistacompra-alpha.<you>.workers.dev");
  }
  return new URL(url).origin;
}

// Commands -------------------------------------------------------------------

/** @type {Record<string, (db: any, args: string[]) => Promise<void>>} */
const COMMANDS = {
  async indexes(db) {
    await ensureIndexes(db);
    console.log("Indexes are ready.");
  },
  async seed(db) {
    const counts = await seedCatalogue(
      db,
      readJson("../../data/products.json"),
      readJson("../seed/tags.json"),
      new Date(),
    );
    console.log(`Seeded ${counts.categories} categories, ${counts.products} products, ${counts.tags} tags.`);
  },
  async "create-admin"(db, args) {
    const displayName = args.join(" ").trim() || "Admin";
    const origin = alphaOrigin();
    if (await col(db, "users").findOne({ role: "admin" })) {
      throw new Error("An admin already exists; use new-admin-link instead.");
    }
    const account = await createAccount(db, { displayName, role: "admin", householdId: null, origin, now: new Date() });
    console.log(`Admin "${displayName}" created. Personal link (keep it private):\n${account.link}`);
  },
  async "new-admin-link"(db) {
    const admin = await col(db, "users").findOne({ role: "admin" });
    if (!admin) {
      throw new Error("No admin yet; run create-admin first.");
    }
    const link = await renewAccessKey(db, admin._id, alphaOrigin(), new Date());
    console.log(`New link for ${admin.displayName} (the old one no longer works):\n${link}`);
  },
};

// Main -----------------------------------------------------------------------

const [command, ...args] = process.argv.slice(2);
if (!COMMANDS[command]) {
  console.error(`Usage: node scripts/setup-db.js <${Object.keys(COMMANDS).join(" | ")}>`);
  process.exit(1);
}
const connection = await openMongo(process.env);
try {
  await COMMANDS[command](connection.db, args);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await connection.close();
}
