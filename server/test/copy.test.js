/**
 * Tests of the alpha → pre-deployment copy (server/src/db/copy.js).
 * @module server/test/copy
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCopyTarget, copyDatabase } from "../src/db/copy.js";
import { createMemoryDb } from "../src/db/memory.js";

test("the copy replaces the target's data and leaves logins behind", async () => {
  const alpha = createMemoryDb();
  const pre = createMemoryDb();
  await alpha.collection("users").insertMany([{ _id: "u1", displayName: "Josep" }, { _id: "u2", displayName: "Gema" }]);
  await alpha.collection("products").insertOne({ _id: "milk" });
  await alpha.collection("sessions").insertOne({ _id: "s1", userId: "u1" });
  await pre.collection("users").insertOne({ _id: "old", displayName: "Test" });
  await pre.collection("sessions").insertOne({ _id: "s-old", userId: "old" });

  const counts = await copyDatabase(alpha, pre);

  assert.equal(counts.users, 2);
  assert.equal(counts.products, 1);
  assert.equal("sessions" in counts, false);
  const names = (await pre.collection("users").find({}).toArray()).map((user) => user.displayName);
  assert.deepEqual(names.sort(), ["Gema", "Josep"]);
  assert.equal(await pre.collection("sessions").countDocuments({}), 0);
  // The source is untouched.
  assert.equal(await alpha.collection("sessions").countDocuments({}), 1);
});

test("the copy never overwrites the alpha's database", () => {
  assert.throws(() => checkCopyTarget("llistacompra", "llistacompra"));
  assert.throws(() => checkCopyTarget("llistacompra", ""));
  assert.doesNotThrow(() => checkCopyTarget("llistacompra", "llistacompra-pre-deployment"));
});
