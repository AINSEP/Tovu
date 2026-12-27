import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readPrebuiltJourneyFrontends } from "../support/prebuilt-journey-frontends.mjs";

test("CI journeys use the built admin and require every site assistant entry", t => {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), "journey-frontends-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const adminDist = path.join(repoRoot, "apps/admin/dist");
  const siteChatDist = path.join(repoRoot, "apps/site-chat/dist");
  for (const directory of [adminDist, siteChatDist]) mkdirSync(directory, { recursive: true });
  assert.throws(() => readPrebuiltJourneyFrontends({ repoRoot }), /missing apps[/\\]admin[/\\]dist[/\\]index\.html/);
  writeFileSync(path.join(adminDist, "index.html"), "<main></main>");
  for (const file of ["site-assistant.js", "site-assistant-loader.js"]) {
    writeFileSync(path.join(siteChatDist, file), "");
  }
  assert.throws(() => readPrebuiltJourneyFrontends({ repoRoot }), /missing .*site-assistant-vanilla\.js/);
  writeFileSync(path.join(siteChatDist, "site-assistant-vanilla.js"), "");
  assert.deepEqual(readPrebuiltJourneyFrontends({ repoRoot }), { adminDist, siteChatDist });
});
