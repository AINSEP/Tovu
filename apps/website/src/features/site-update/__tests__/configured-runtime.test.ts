import assert from "node:assert/strict";
import test from "node:test";
import { createConfiguredReleaseFeed } from "../configured-runtime.js";

/** @file The update runtime exists only when a feed URL is configured; the feed is read through the injected client. */

const FEED = "https://api.github.com/repos/example-org/example-repo/releases/latest";
test("with a configured feed URL the runtime's feed reads that URL through the injected client", async () => {
  const urls: string[] = [];
  const runtime = createConfiguredReleaseFeed({ config: { feedUrl: FEED }, getJson: async ({ url }) => { urls.push(url); return { tag_name: "v1.3.0", body: "notes" }; } });
  assert.ok(runtime, "a runtime is built");
  assert.deepEqual(await runtime.latestRelease({}), { version: "1.3.0", notes: "notes" });
  assert.deepEqual(urls, [FEED]);
});

test("without a feed URL there is no runtime and no default URL is tried", () => {
  let called = false;
  const getJson = async () => { called = true; return {}; };
  for (const feedUrl of [undefined, "", "   "]) assert.equal(createConfiguredReleaseFeed({ config: { feedUrl }, getJson }), null);
  assert.equal(called, false);
});
