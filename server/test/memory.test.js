/**
 * Tests of the in-memory database: it must behave like MongoDB for the
 * queries the server uses, or the API tests would prove nothing.
 * @module server/test/memory
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryDb, DUPLICATE_KEY } from "../src/db/memory.js";

test("filters: equality, dotted paths, arrays, operators and dates", async () => {
  const items = createMemoryDb().collection("items");
  await items.insertMany([
    { _id: "a", n: 1, tags: ["x"], sub: { at: new Date("2026-01-01") } },
    { _id: "b", n: 2, tags: ["y"], sub: { at: new Date("2026-02-01") } },
  ]);
  const ids = async (/** @type {any} */ filter) => (await items.find(filter).toArray()).map((doc) => doc._id);
  assert.deepEqual(await ids({ tags: "x" }), ["a"]);
  assert.deepEqual(await ids({ n: { $in: [2, 3] } }), ["b"]);
  assert.deepEqual(await ids({ n: { $ne: 1 } }), ["b"]);
  assert.deepEqual(await ids({ "sub.at": { $gt: new Date("2026-01-15") } }), ["b"]);
  assert.deepEqual(await ids({ missing: { $exists: false }, $or: [{ n: 1 }, { n: 2 }] }), ["a", "b"]);
  assert.deepEqual(await ids({ $and: [{ n: { $gte: 1 } }, { n: { $lt: 2 } }] }), ["a"]);
  await assert.rejects(items.findOne({ n: { $regex: "1" } }));
});

test("updates: $set on dotted paths, $inc, $unset, $push, $pull, upsert", async () => {
  const items = createMemoryDb().collection("items");
  await items.insertOne({ _id: "a", list: [1, 2], v: 0 });
  await items.updateOne({ _id: "a" }, { $set: { "items.milk": { q: 1 } }, $inc: { v: 1 }, $pull: { list: 1 } });
  await items.updateOne({ _id: "a" }, { $push: { list: 3 }, $unset: { "items.milk": "" } });
  assert.deepEqual(await items.findOne({ _id: "a" }), { _id: "a", list: [2, 3], v: 1, items: {} });

  const result = await items.updateOne({ key: "k" }, { $setOnInsert: { _id: "k1", v: 5 } }, { upsert: true });
  assert.equal(result.upsertedId, "k1");
  assert.deepEqual(await items.findOne({ key: "k" }), { _id: "k1", key: "k", v: 5 });
});

test("unique indexes refuse duplicates with MongoDB's error code", async () => {
  const items = createMemoryDb().collection("items");
  await items.createIndex({ a: 1, b: 1 }, { unique: true });
  await items.insertOne({ _id: 1, a: 1, b: 1 });
  await items.insertOne({ _id: 2, a: 1, b: 2 });
  await assert.rejects(items.insertOne({ _id: 3, a: 1, b: 1 }), (error) => error.code === DUPLICATE_KEY);
});

test("stored documents are copies", async () => {
  const items = createMemoryDb().collection("items");
  const doc = { _id: 1, nested: { x: 1 } };
  await items.insertOne(doc);
  doc.nested.x = 2;
  const found = await items.findOne({ _id: 1 });
  found.nested.x = 3;
  assert.equal((await items.findOne({ _id: 1 })).nested.x, 1);
});
