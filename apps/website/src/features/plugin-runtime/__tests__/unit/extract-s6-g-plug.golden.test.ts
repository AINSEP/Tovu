import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { describeError, observeAdminDto, observeCapabilityTools, observeDeclarativeEnable, observePluginsTools, settle } from "../fixtures/extract-s6-g-plug-observe.js";

/**
 * @file EXTRACT-S6 G-plug golden: the plugin tool, capability tool, declarative enable and admin DTO
 * behavior of the pinned tree, recorded ONCE before any L1 seam or move and frozen. A later seam is
 * correct only if these observers still reproduce the committed fixture byte for byte.
 *
 * The fixture is pinned by SHA-256 below, so an unreviewed fixture edit fails here
 * even if the observed behavior was changed to match it. Coverage map:
 * `cloud/reports/extract-s6/g-plug-inventory.md`.
 */

const FIXTURE = new URL("./extract-s6-g-plug.golden.json", import.meta.url);
// Re-pinned for the reviewed edits since the recording: a6a49c29 (plugins_set_enabled copy drops the ADR
// reference) and capabilityTools only, for c5127235 (Jini 0.7.33 adds inputExample and usageNotes to
// capability descriptors) and bd06693b (Jini 0.7.44 keeps the evaluator's diagnostic out of a refusal).
// Also re-pinned for the enable results only: turning a plugin on never asks, so the confirm/cancel card
// records became one no-card enable record.
// The published catalog now carries structured tool guidance and direct enable approval.
// The host tool adapter intentionally reports an enabled uninstall as PLUGIN_ENABLED (ToolInputError).
// The package documents maturity on both plugin rows, adds a disable-comments search phrase,
// and makes required marks and partial outcomes readable on light cards. Word Count's own
// advertised field describes the count only; Content Analyzer owns estimated reading time.
// Jini 0.7.62 says a first install starts enabled unless the host turns that off; this host does, and
// plugins_install's description now says so.
const FIXTURE_SHA256 = "3979c97c17cf542ab7d780d288b2e7b3e7c3b610ce1423a6b5ec0a915e271b54";
const frozenBytes = readFileSync(FIXTURE, "utf8");
const frozen = JSON.parse(frozenBytes) as Record<string, unknown>;

function serialized(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

test("G-plug fixture: the frozen file is the recorded one (never regenerated)", () => {
  assert.equal(createHash("sha256").update(frozenBytes).digest("hex"), FIXTURE_SHA256);
});

test("G-plug 1: plugins_* catalog, descriptors, approval copy, results and refusals are unchanged", async () => {
  const observed = await observePluginsTools();
  assert.deepStrictEqual(observed, frozen["pluginsTools"]);
  assert.equal(serialized(observed), serialized(frozen["pluginsTools"]));
});

test("G-plug 2: capability tool ids, descriptions, schema, gate and call results are unchanged", async () => {
  const observed = await observeCapabilityTools();
  assert.deepStrictEqual(observed, frozen["capabilityTools"]);
  assert.equal(serialized(observed), serialized(frozen["capabilityTools"]));
});

test("G-plug 3: declarative enable create/keep/conflict/tombstone and lost-race winners are unchanged", async () => {
  const observed = await observeDeclarativeEnable();
  assert.deepStrictEqual(observed, frozen["declarativeEnable"]);
  assert.equal(serialized(observed), serialized(frozen["declarativeEnable"]));
});

test("G-plug 5: the admin plugin DTO envelope is unchanged", () => {
  const observed = observeAdminDto();
  assert.deepStrictEqual(observed, frozen["adminDto"]);
  assert.equal(serialized(observed), serialized(frozen["adminDto"]));
});

test("G-plug fixture: the whole file is exactly the serialization of every observer", async () => {
  const all = { pluginsTools: await observePluginsTools(), capabilityTools: await observeCapabilityTools(), declarativeEnable: await observeDeclarativeEnable(), adminDto: observeAdminDto() };
  assert.equal(`${serialized(all)}\n`, frozenBytes);
});

// The recorder is part of the oracle: losing a refusal here can hide a real plugin regression.
test("G-plug recorder stringifies non-Errors without inventing Error metadata", () => {
  const cases: ReadonlyArray<{ thrown: unknown; text: string }> = [
    { thrown: "worker refused", text: "worker refused" },
    { thrown: null, text: "null" },
    { thrown: undefined, text: "undefined" },
    { thrown: 0, text: "0" },
    { thrown: false, text: "false" },
    { thrown: { name: "Error", message: "lookalike", code: "FALSE_IDENTITY" }, text: "[object Object]" },
  ];
  for (const { thrown, text } of cases) assert.deepEqual(describeError(thrown), { thrown: text });
});

test("G-plug recorder omits an absent or explicitly undefined error code", () => {
  for (const error of [new Error("offline"), Object.assign(new Error("offline"), { code: undefined })]) {
    assert.deepEqual(describeError(error), { class: "Error", name: "Error", message: "offline" });
  }
});

test("G-plug recorder preserves error class separately from name and code", () => {
  const error = Object.assign(new TypeError("manifest has no id"), { name: "ManifestFailure", code: "MANIFEST_INVALID" });
  assert.deepEqual(describeError(error), {
    class: "TypeError", name: "ManifestFailure", message: "manifest has no id", code: "MANIFEST_INVALID",
  });
});

test("G-plug recorder preserves present falsy error codes", () => {
  for (const code of [null, 0, "", false]) {
    assert.deepEqual(describeError(Object.assign(new RangeError("outside range"), { code })), {
      class: "RangeError", name: "RangeError", message: "outside range", code,
    });
  }
});

test("G-plug settle invokes synchronous work once and preserves its returned value", async () => {
  const payload = { pluginId: "recorder-plugin", enabled: false };
  let calls = 0;
  const result = await settle(() => { calls++; return payload; });
  assert.deepEqual(result, { value: { pluginId: "recorder-plugin", enabled: false } });
  assert.equal((result as { value: unknown }).value, payload);
  assert.equal(calls, 1);
});

test("G-plug settle awaits promised work and records its fulfilled value", async () => {
  let calls = 0;
  const result = await settle(async () => { calls++; return { pluginId: "async-plugin", enabled: true }; });
  assert.deepEqual(result, { value: { pluginId: "async-plugin", enabled: true } });
  assert.equal(calls, 1);
});

test("G-plug settle keeps falsy and undefined successes in a value envelope", async () => {
  for (const value of [undefined, null, false, 0, ""]) {
    assert.deepEqual(await settle(() => value), { value });
  }
});

test("G-plug settle records a synchronous coded refusal without retrying", async () => {
  let calls = 0;
  const result = await settle(() => {
    calls++;
    throw Object.assign(new TypeError("bad manifest"), { code: "MANIFEST_INVALID" });
  });
  assert.deepEqual(result, { error: { class: "TypeError", name: "TypeError", message: "bad manifest", code: "MANIFEST_INVALID" } });
  assert.equal(calls, 1);
});

test("G-plug settle records an asynchronous refusal without retrying", async () => {
  let calls = 0;
  const result = await settle(async () => { calls++; throw new RangeError("worker budget exceeded"); });
  assert.deepEqual(result, { error: { class: "RangeError", name: "RangeError", message: "worker budget exceeded" } });
  assert.equal(calls, 1);
});

test("G-plug settle records non-Error throws and rejections as failures", async () => {
  const cases: ReadonlyArray<{ thrown: unknown; text: string }> = [
    { thrown: "source offline", text: "source offline" },
    { thrown: null, text: "null" },
    { thrown: undefined, text: "undefined" },
    { thrown: false, text: "false" },
  ];
  for (const { thrown, text } of cases) {
    assert.deepEqual(await settle(() => { throw thrown; }), { error: { thrown: text } });
    assert.deepEqual(await settle(async () => { throw thrown; }), { error: { thrown: text } });
  }
});
