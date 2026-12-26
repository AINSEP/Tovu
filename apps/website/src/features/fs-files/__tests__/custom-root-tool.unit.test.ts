import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { setCustomFsRoot } from "@jini-ai/cms/fs-files/custom-root-store";
import { buildFsCustomRootRegistrations } from "../custom-root-tool.js";

const WORKSPACE = "ws-custom-root";

test("reports the owner's extra folder without changing it", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "custom-root-tool-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storeOptional = { siteDir: dir };
  const [registration] = buildFsCustomRootRegistrations({
    workspaceId: WORKSPACE, authorize: async () => ({ allowed: true, reason: "matched" }), siteBinding: { dir }, storeOptional,
  });
  const call = () => registration!.handler(
    { executionId: "e1", principal: { id: "owner" }, run: { id: "r1" }, input: {}, signal: new AbortController().signal }, {});

  assert.equal((await call() as { path?: string }).path, undefined);
  setCustomFsRoot({ workspaceId: WORKSPACE, path: dir, optional: storeOptional });
  assert.ok((await call() as { path?: string }).path, "the custom root tool returns the selected path");
});
