import assert from "node:assert/strict";
import test from "node:test";
import { buildHeldBackRestoreHooks } from "../held-back-gated-hooks.js";

const scope = { workspaceId: "workspace-a", siteDir: "/sites/a", themeId: "static/evening", digest: "checked-version-a" };

test("held-back plans bind every scope field and keep read and restore permissions distinct", async () => {
  const hooks = buildHeldBackRestoreHooks({ scope, restore: () => { throw new Error("planning must not restore"); } });
  assert.equal(hooks.domain, "theme.held-back-restore");
  assert.equal(hooks.scopeId, "workspace-a");
  assert.equal(hooks.readPermission, "theme.set");
  assert.equal(hooks.mutatePermission, "theme.edit");
  const first = await hooks.computePlan({});
  assert.deepEqual(first.details, { domain: "theme.held-back-restore", workspaceId: "workspace-a", siteDir: "/sites/a", themeId: "static/evening", digest: "checked-version-a" });
  assert.match(first.planHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(await hooks.computePlan({}), first);
  for (const changed of [
    { workspaceId: "workspace-b" }, { siteDir: "/sites/b" },
    { themeId: "static/morning" }, { digest: "checked-version-b" },
  ]) {
    const other = buildHeldBackRestoreHooks({ scope: { ...scope, ...changed }, restore: () => null });
    assert.notEqual((await other.computePlan({})).planHash, first.planHash, JSON.stringify(changed));
  }
});

test("executing held-back hooks returns the injected restore result without restoring during planning", async () => {
  let restores = 0;
  const result = { restoredFrom: "static/evening", theme: { id: "evening", status: "valid" } };
  const hooks = buildHeldBackRestoreHooks({ scope, restore: () => { restores++; return result; } });
  const plan = await hooks.computePlan({});
  assert.equal(restores, 0);
  assert.strictEqual(await hooks.executeMutation(plan), result);
  assert.equal(restores, 1);
  assert.equal(await hooks.resolveActorClassIdentity({ principalId: "owner-a", principalKind: "user" }), "owner-a");
});

test("held-back restore failures propagate unchanged to the gateway", async () => {
  const failure = new Error("live folder cannot be claimed");
  const hooks = buildHeldBackRestoreHooks({ scope, restore: () => { throw failure; } });
  const plan = await hooks.computePlan({});
  await assert.rejects(hooks.executeMutation(plan), error => error === failure);
});
