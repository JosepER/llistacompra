/**
 * Unit tests of the version tag (js/version.js) and of the file the
 * workflow writes for it (server/scripts/build-info.js).
 * @module tests/version
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BUILD_INFO } from "../js/build-info.js";
import { buildStage, versionTag } from "../js/version.js";
import { buildInfoSource } from "../server/scripts/build-info.js";

// Stage ----------------------------------------------------------------------

test("the stage comes from the deploy, else from the address", () => {
  const none = { stage: "", date: "", commit: "" };
  assert.equal(buildStage({ ...none, stage: "alpha" }, "llistacompra-alpha.x.workers.dev"), "alpha");
  assert.equal(buildStage({ ...none, stage: "pre-deployment" }, "anything"), "pre-deployment");
  assert.equal(buildStage(none, "joseper.github.io"), "static");
  assert.equal(buildStage(none, "localhost"), "local");
  assert.equal(buildStage({ ...none, stage: "other" }, "localhost"), "local");
});

test("the committed build info is empty, so GitHub Pages shows the stage only", () => {
  assert.deepEqual({ ...BUILD_INFO }, { stage: "", date: "", commit: "" });
  assert.deepEqual(versionTag(BUILD_INFO, "joseper.github.io"), {
    stage: "static",
    labelKey: "version.static",
    version: "",
    commit: "",
  });
});

// Tag ------------------------------------------------------------------------

test("the tag shows a calendar version and a short commit", () => {
  const info = { stage: "pre-deployment", date: "2026-12-12", commit: "39E7746ABCDEF0123456789abcdef0123456789a" };
  assert.deepEqual(versionTag(info, "x"), {
    stage: "pre-deployment",
    labelKey: "version.preDeployment",
    version: "v2026.12.12",
    commit: "39e7746",
  });
});

test("odd values are left out rather than shown", () => {
  const tag = versionTag({ stage: "alpha", date: "12/12/2026", commit: "<b>" }, "x");
  assert.equal(tag.version, "");
  assert.equal(tag.commit, "");
});

test("every stage has its text in every language", () => {
  for (const language of ["en", "ca", "es"]) {
    const strings = JSON.parse(readFileSync(new URL(`../i18n/${language}.json`, import.meta.url), "utf8"));
    for (const stage of ["alpha", "pre-deployment", "static", "local"]) {
      const key = versionTag({ stage, date: "", commit: "" }, stage === "static" ? "a.github.io" : "x").labelKey;
      assert.ok(strings[key], `${language}: ${key}`);
    }
  }
});

// Deploy file ----------------------------------------------------------------

test("the workflow's file is a module the app can import", async () => {
  const source = buildInfoSource({ stage: "alpha", commit: "39e7746abc", date: "2026-12-12" });
  const file = join(mkdtempSync(join(tmpdir(), "build-info-")), "build-info.js");
  writeFileSync(file, source);
  const { BUILD_INFO: written } = await import(pathToFileURL(file).href);
  assert.deepEqual({ ...written }, { stage: "alpha", date: "2026-12-12", commit: "39e7746abc" });
  assert.ok(Object.isFrozen(written));
});

test("the workflow's file refuses values that are not a stage, hash or date", () => {
  const good = { stage: "alpha", commit: "39e7746", date: "2026-12-12" };
  assert.throws(() => buildInfoSource({ ...good, stage: "production" }));
  assert.throws(() => buildInfoSource({ ...good, commit: "main\"; alert(1)" }));
  assert.throws(() => buildInfoSource({ ...good, date: "" }));
});
