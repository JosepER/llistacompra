/**
 * Tests of the workflow's secret check: the pieces of the connection string
 * that it hides from the public Actions logs.
 * @module server/test/ci-secrets
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { connectionStringParts } from "../scripts/ci-secrets.js";

test("an Atlas connection string: user, password, host and cluster", () => {
  const parts = connectionStringParts("mongodb+srv://worker:p%40ss-word@cluster0.abcde.mongodb.net/?appName=Cluster0");
  assert.deepEqual(
    [...parts].sort(),
    ["cluster0.abcde", "cluster0.abcde.mongodb.net", "p%40ss-word", "p@ss-word", "worker"].sort(),
  );
  assert.ok(parts[0].length >= parts[parts.length - 1].length, "longest first");
});

test("several hosts with ports, and short pieces left out", () => {
  const parts = connectionStringParts("mongodb://ab:cd@host-one.example:27017,host-two.example:27018/db");
  assert.deepEqual([...parts].sort(), ["host-one.example", "host-two.example"]);
});

test("not a connection string: nothing to hide", () => {
  assert.deepEqual(connectionStringParts("not a uri"), []);
});
