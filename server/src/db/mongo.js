/**
 * Connection to MongoDB Atlas with the official driver.
 *
 * A Worker cannot reuse a socket opened by another request, so each request
 * opens its own client and closes it when the response is sent (Cloudflare's
 * "Connect to MongoDB Atlas" tutorial). The driver is imported lazily so the
 * tests and the local server never need it installed.
 * @module server/db/mongo
 */

// Connection -----------------------------------------------------------------

/** Database used when MONGODB_DB is not set. */
export const DEFAULT_DB_NAME = "llistacompra";

/**
 * Open a database connection.
 * @param {{ MONGODB_URI?: string, MONGODB_DB?: string }} env - Secrets and
 *   settings (Worker env or process.env).
 * @returns {Promise<{ db: any, close: () => Promise<void> }>} The database
 *   and a function that closes the connection.
 * @throws {Error} When MONGODB_URI is missing or Atlas cannot be reached.
 */
export async function openMongo(env) {
  if (!env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not set (see server/README.md)");
  }
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(env.MONGODB_URI, {
    // One request needs one connection; fail fast if Atlas is unreachable.
    maxPoolSize: 1,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 5000,
  });
  await client.connect();
  return {
    db: client.db(env.MONGODB_DB || DEFAULT_DB_NAME),
    close: () => client.close(),
  };
}
