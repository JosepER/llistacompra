/**
 * Tests of loading the catalogue file into the database (server/src/seed.js).
 * @module server/test/seed
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAlpha, readJson } from "./helpers.js";
import { seedCatalogue } from "../src/seed.js";

test("onlyNew adds missing products and leaves the admin's edits alone", async () => {
  const { db, clock } = await createAlpha();
  const products = db.collection("products");
  await products.updateOne({ _id: "eggs" }, { $set: { name: { en: "Free-range eggs" } } });
  await products.deleteOne({ _id: "garbage-bags" });

  const seed = () => seedCatalogue(db, readJson("../../data/products.json"), readJson("../seed/tags.json"), clock.now, { onlyNew: true });
  assert.equal((await seed()).products, 1);
  assert.equal((await products.findOne({ _id: "eggs" })).name.en, "Free-range eggs");
  const bags = await products.findOne({ _id: "garbage-bags" });
  assert.equal(bags.status, "public");
  assert.equal(bags.variants.length, 2);
  // Households that exist are told about it.
  assert.deepEqual(bags.publishedAt, clock.now);
  assert.equal((await seed()).products, 0);
});
