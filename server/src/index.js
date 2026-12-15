/**
 * Cloudflare Worker of the llistacompra alpha (docs/ALPHA_BACKEND_PLAN.md):
 * serves the app's static files and the JSON API under `/api/v1/` from the
 * same address, so the login cookie is first-party.
 * @module server/index
 */

import { API_PREFIX, handleApi } from "./app.js";
import { openMongo } from "./db/mongo.js";
import { errorResponse, HttpError } from "./http.js";
import { recordError } from "./log.js";

export default {
  /**
   * @param {Request} request - Incoming request.
   * @param {Record<string, any>} env - Secrets and bindings (wrangler.jsonc).
   * @param {{ waitUntil: (promise: Promise<unknown>) => void }} ctx - Worker
   *   execution context.
   * @returns {Promise<Response>} The response.
   */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(API_PREFIX)) {
      // Static files (index.html, css, js...) come from the assets binding.
      return env.ASSETS.fetch(request);
    }
    let connection;
    try {
      connection = await openMongo(env);
    } catch (error) {
      // No database to store it in: Workers Logs only.
      await recordError(null, new Date(), { source: "server", message: `Database connection failed: ${error}`, where: "openMongo" });
      return errorResponse(new HttpError(503, "db_unavailable", "The database is not reachable"));
    }
    try {
      return await handleApi(request, { db: connection.db, env });
    } finally {
      // Close after the response is sent; a Worker cannot reuse it anyway.
      ctx.waitUntil(connection.close());
    }
  },
};
