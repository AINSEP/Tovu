import assert from "node:assert/strict";
import test from "node:test";
import type { JsonValue } from "@jini-ai/core/primitives";
import { isObject } from "@jini-ai/cms/public-http/http/site/render/value-readers";
import {
  parseOptionalString, parseOptionalStringArray, parseThemeBuildInfo, parseTier,
} from "../theme-manifest-fields.js";

test("manifest object guards reject arrays and primitive values while accepting records", () => {
  for (const value of [undefined, null, [], 0, NaN, Infinity, "", "  ", true]) {
    assert.equal(isObject(value), false, String(value));
  }
  assert.equal(isObject({}), true);
  assert.equal(isObject({ source: "compiled" }), true);
});

test("optional manifest strings retain empty strings and omit values of other JSON types", () => {
  assert.equal(parseOptionalString({ value: "Aurora" }), "Aurora");
  assert.equal(parseOptionalString({ value: "" }), "");
  for (const value of [undefined, null, [], {}, 0, false]) {
    assert.equal(parseOptionalString({ value }), undefined, String(value));
  }
});

test("optional manifest arrays stringify each entry in order without changing the input", () => {
  const value: JsonValue[] = ["header", 0, false, null, ["footer"], { id: "nav" }];
  assert.deepEqual(parseOptionalStringArray({ value }), ["header", "0", "false", "null", "footer", "[object Object]"]);
  assert.deepEqual(value, ["header", 0, false, null, ["footer"], { id: "nav" }]);
  assert.deepEqual(parseOptionalStringArray({ value: [] }), []);
  for (const value of [undefined, null, {}, 0, false, "header"]) {
    assert.equal(parseOptionalStringArray({ value }), undefined, String(value));
  }
});

test("tier parsing accepts every supported renderer and rejects present non-string tiers", () => {
  for (const value of ["declarative", "templated", "handlebars", "static", "code"] as const) {
    assert.equal(parseTier({ value }), value);
  }
  for (const value of [null, [], {}, 0, true, "STATIC", "future-tier"]) {
    assert.throws(() => parseTier({ value }), {
      name: "Error", message: `unrecognized theme tier '${String(value)}'`,
    });
  }
});

test("build parsing omits non-object declarations and malformed optional fields", () => {
  for (const value of [undefined, null, [], 0, true, "compiled"]) {
    assert.equal(parseThemeBuildInfo({ value }), undefined, String(value));
  }
  for (const sourceDir of ["", 0, false, null, []]) {
    assert.deepEqual(parseThemeBuildInfo({ value: {
      source: "future-source", framework: "svelte", sourceDir,
      builderVersion: false, lockfileHash: 12, artifactHashes: [],
    } }), { source: "authored" });
  }
});

test("build parsing retains each recognized framework and filters only non-string artifact hashes", () => {
  for (const framework of ["react", "vue", "angular"] as const) {
    assert.deepEqual(parseThemeBuildInfo({ value: {
      source: "compiled", framework, sourceDir: "client/src", builderVersion: "builder@9",
      lockfileHash: "lock-sha", artifactHashes: { "css/theme.css": "css-sha", broken: 3, "pages/index.html": "page-sha", absent: null },
    } }), {
      source: "compiled", framework, sourceDir: "client/src", builderVersion: "builder@9",
      lockfileHash: "lock-sha", artifactHashes: { "css/theme.css": "css-sha", "pages/index.html": "page-sha" },
    });
  }
});

test("build parsing preserves an empty hash map for cross-field validation but omits empty provenance strings", () => {
  assert.deepEqual(parseThemeBuildInfo({ value: {
    source: "compiled", builderVersion: "", lockfileHash: "", artifactHashes: { bad: false },
  } }), { source: "compiled", artifactHashes: {} });
});
