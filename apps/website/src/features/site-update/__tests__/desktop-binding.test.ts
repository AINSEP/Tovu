import assert from "node:assert/strict";
import test from "node:test";
import { createFakeSiteUpdate } from "@jini-ai/devops/deploy";
import { bindSiteUpdateRuntime } from "#src/server/runtime/composition/site-deps/site-update-binding";
import { buildSiteUpdateRegistrations } from "../tools.js";

/** The shipped desktop boot has no supervisor hand-off and must expose no update tools. */
test("desktop and unknown host modes remain disabled without any feed or version read", () => {
  const ids = createFakeSiteUpdate({ runningVersion: "1.2.0", latest: { version: "1.3.0", notes: "" } }).ports.ids;
  for (const host of ["desktop", "", "unknown"]) {
    const runtime = bindSiteUpdateRuntime({
      env: { TOVU_UPDATE_HOST: host, TOVU_UPDATE_FEED_URL: "https://api.github.com/repos/example/releases/latest", TOVU_VERSION: "1.2.0" },
      ids, getJson: async () => assert.fail("a disabled host must not read the feed"),
    });
    assert.equal(runtime, null);
    assert.deepEqual(buildSiteUpdateRegistrations({ authorize: async () => assert.fail("disabled tools must not authorize"), runtime }, {} as never), []);
  }
});
