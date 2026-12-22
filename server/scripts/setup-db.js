/**
 * One-off database tasks for the owner, run from a computer with the
 * MongoDB connection string (never from the Worker):
 *
 *   npm run setup-indexes             create the indexes
 *   npm run seed                      load data/products.json and tags
 *   npm run add-new-products          add only the products of the file the
 *                                     database lacks; change nothing else
 *   npm run create-admin -- "Josep"   first admin account and its link
 *   npm run new-admin-link            new link for the admin (old one stops)
 *   npm run copy-alpha                replace the pre-deployment's data with
 *                                     the alpha's (MONGODB_DB names the
 *                                     pre-deployment's database)
 *
 * Needs MONGODB_URI, and ALPHA_URL (the Worker address) for links. See
 * server/README.md.
 * @module server/scripts/setup-db
 */

import { readFileSync } from "node:fs";
import { checkCopyTarget, copyDatabase } from "../src/db/copy.js";
import { ensureIndexes } from "../src/db/indexes.js";
import { DEFAULT_DB_NAME, openMongo } from "../src/db/mongo.js";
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

/**
 * @typedef {Awaited<ReturnType<typeof openMongo>>} Connection
 */

/** @type {Record<string, (db: any, args: string[], connection: Connection) => Promise<void>>} */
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
  async "add-new-products"(db) {
    const counts = await seedCatalogue(
      db,
      readJson("../../data/products.json"),
      readJson("../seed/tags.json"),
      new Date(),
      { onlyNew: true },
    );
    console.log(`Added ${counts.products} new products.`);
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
  async "copy-alpha"(db, _args, connection) {
    checkCopyTarget(DEFAULT_DB_NAME, process.env.MONGODB_DB ?? "");
    const counts = await copyDatabase(connection.otherDb(DEFAULT_DB_NAME), db);
    const summary = Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(", ");
    console.log(`Copied the alpha's data: ${summary}.`);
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
  await COMMANDS[command](connection.db, args, connection);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await connection.close();
}
