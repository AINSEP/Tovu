import assert from "node:assert/strict";
import test from "node:test";

import { renderHandlebarsInSandbox } from "../handlebars-sandbox.js";
import { renderLiquidInSandbox } from "../liquid-sandbox.js";
import type { SiteRenderContext } from "@jini-ai/cms/public-http/http/site/render-context";
import { resolveDefaultTimeoutMs } from "../worker-sandbox.js";

/** Strict timeout parsing stays with its owner; each engine must use that live policy. */
test("both launch paths use the live shared timeout", async t => {
  const previous = process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
    else process.env.TOVU_THEME_RENDER_TIMEOUT_MS = previous;
  });
  process.env.TOVU_THEME_RENDER_TIMEOUT_MS = "37";
  const ctx = {
    siteTitle: "Timeout probe", route: "home", posts: [], products: [], themeName: "test",
    widgetRegions: {}, widgetInlineResolved: new Map(),
    mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [],
  } satisfies SiteRenderContext;
  // An idle worker port isolates timeout policy from either template engine's execution speed.
  const workerFactory = { spawn: () => ({ once() {}, terminate: async () => 0 }) };
  for (const [label, render] of [["Liquid", renderLiquidInSandbox], ["Handlebars", renderHandlebarsInSandbox]] as const) {
    await assert.rejects(render({ source: "", ctx }, { workerFactory }), {
      message: `${label} render exceeded 37ms timeout`,
    });
  }
});

const CASES: ReadonlyArray<readonly [string | undefined, number, string]> = [
  [undefined, 5000, "unset falls back to the product default"],
  ["", 5000, "empty string falls back rather than parsing to NaN"],
  ["60000", 60000, "a plain integer is honored"],
  ["  60000  ", 60000, "surrounding whitespace is tolerated"],
  ["5e3", 5000, "REGRESSION: parseInt gave 5ms here — every render would fail"],
  ["1e10", 5000, "REGRESSION: parseInt gave 1ms here"],
  ["60000ms", 5000, "REGRESSION: parseInt accepted the malformed prefix and returned 60000"],
  ["abc", 5000, "non-numeric falls back"],
  ["0", 5000, "zero would terminate every render instantly"],
  ["-1", 5000, "negative falls back"],
  ["999999999", 5000, "above the 5-minute ceiling falls back — an absurd budget defeats the guard"],
  ["300000", 300000, "exactly the ceiling is still accepted"],
  ["300001", 5000, "one past the ceiling falls back"],
];

test("TOVU_THEME_RENDER_TIMEOUT_MS is parsed strictly, never by parseInt's prefix rule", (t) => {
  const original = process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
  t.after(() => {
    if (original === undefined) delete process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
    else process.env.TOVU_THEME_RENDER_TIMEOUT_MS = original;
  });

  for (const [raw, expected, why] of CASES) {
    if (raw === undefined) delete process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
    else process.env.TOVU_THEME_RENDER_TIMEOUT_MS = raw;
    assert.equal(resolveDefaultTimeoutMs(), expected, `${JSON.stringify(raw)} -> ${expected}: ${why}`);
  }
});

test("a real render without explicit options uses the live environment timeout", async (t) => {
  const previous = process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_THEME_RENDER_TIMEOUT_MS;
    else process.env.TOVU_THEME_RENDER_TIMEOUT_MS = previous;
  });
  process.env.TOVU_THEME_RENDER_TIMEOUT_MS = "37";
  const ctx = {
    siteTitle: "Timeout probe", route: "home", posts: [], products: [], themeName: "test",
    widgetRegions: {}, widgetInlineResolved: new Map(),
    mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [],
  } satisfies SiteRenderContext;
  await assert.rejects(renderLiquidInSandbox({
    source: "{% for i in (1..10000) %}{% for j in (1..10000) %}{{ i }}{% endfor %}{% endfor %}", ctx,
  }), (err: Error) => {
    assert.equal(err.message, "Liquid render exceeded 37ms timeout");
    return true;
  });
});
