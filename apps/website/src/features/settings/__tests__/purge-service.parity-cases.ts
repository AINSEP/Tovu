import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import { ForbiddenError, getEffective, purgeTenantSettings } from "@jini-ai/core/settings";

import type { SettingsFixture } from "./repo.parity.fixture.js";
import {
  assertPurgeHistory, assertPurgeSurvivors, installPurgeFailure, seedPurge,
  serviceFixture, settingsSnapshot,
} from "./services.parity.fixture.js";

type Current = () => SettingsFixture;
const input = { workspaceId: "ws-a", callerPrincipalId: "actor" };

export function registerSettingsPurgeParity({ current }: { current: Current }, _optional = {}): void {
  test("principal purge removes set and cleared rows only for that subject and leaves redacted attributed history", async () => {
    const f = serviceFixture(current());
    const seeded = await seedPurge(f);
    const read = () => getEffective({ deps: f.deps, namespace: "core.t19", key: "layout",
      scopeContext: { workspaceId: "ws-a", principalId: "reader" } });
    assert.deepEqual(await read(), { value: seeded.user.valueJson, sourceLayer: "user", defVersion: 1 });
    assert.deepEqual(await purgeTenantSettings({ deps: f.deps, input: { ...input, principalId: "reader" } }), { purgedCount: 2 });
    assert.deepEqual(await f.repo.listUserValues({ workspaceId: "ws-a", principalId: "reader" }), []);
    assert.deepEqual(await f.repo.listWorkspaceValues({ workspaceId: "ws-a" }), [seeded.workspace]);
    assert.deepEqual(await f.repo.listUserValues({ workspaceId: "ws-a", principalId: "other" }), [seeded.other]);
    await assertPurgeSurvivors({ ...f, seeded });
    await assertPurgeHistory({ ...f, before: seeded.history, values: [seeded.user, seeded.cleared] });
    assert.deepEqual(await read(), { value: seeded.workspace.valueJson, sourceLayer: "workspace", defVersion: 1 });
    const beforeRetry = await settingsSnapshot(f);
    assert.deepEqual(await purgeTenantSettings({ deps: f.deps, input: { ...input, principalId: "reader" } }), { purgedCount: 0 });
    assert.deepEqual(await settingsSnapshot(f), beforeRetry);
    assert.deepEqual(f.authCalls, Array.from({ length: 2 }, () => ({ principalId: "actor", permission: "settings.definitions.manage",
      workspaceId: "ws-a", entityType: "setting-workspace", entityId: "ws-a" })));
  });
  registerTenantPurge({ current });
  registerPurgeRefusals({ current });
}

function registerTenantPurge({ current }: { current: Current }, _optional = {}): void {
  test("tenant purge clears every principal, releases the workspace FK and preserves definitions and earlier history", async () => {
    const f = serviceFixture(current());
    const seeded = await seedPurge(f);
    const remove = () => f.kernel.execute(sql`DELETE FROM workspaces WHERE id = 'ws-a'`);
    await assert.rejects(remove(), /FOREIGN KEY constraint failed|violates (?:RESTRICT setting of )?foreign key constraint/);
    assert.deepEqual(await purgeTenantSettings({ deps: f.deps, input }), { purgedCount: 4 });
    assert.deepEqual(await f.repo.listWorkspaceValues({ workspaceId: "ws-a" }), []);
    assert.deepEqual(await f.repo.listUserValuesByWorkspace({ workspaceId: "ws-a" }), []);
    await assertPurgeSurvivors({ ...f, seeded });
    await assertPurgeHistory({ ...f, before: seeded.history, values: [seeded.workspace, seeded.user, seeded.cleared, seeded.other] });
    const beforeRetry = await settingsSnapshot(f);
    assert.deepEqual(await purgeTenantSettings({ deps: f.deps, input }), { purgedCount: 0 });
    assert.deepEqual(await settingsSnapshot(f), beforeRetry);
    await remove();
    assert.deepEqual(await f.kernel.query(sql`SELECT id FROM workspaces WHERE id = 'ws-a'`), []);
    assert.deepEqual(await f.kernel.query(sql`SELECT id FROM workspaces WHERE id = 'ws-b'`), [{ id: "ws-b" }]);
    await assertPurgeSurvivors({ ...f, seeded });
    await assertPurgeHistory({ ...f, before: seeded.history, values: [seeded.workspace, seeded.user, seeded.cleared, seeded.other] });
    assert.deepEqual(f.authCalls, Array.from({ length: 2 }, () => ({ principalId: "actor", permission: "settings.definitions.manage",
      workspaceId: "ws-a", entityType: "setting-workspace", entityId: "ws-a" })));
  });
}

function registerPurgeRefusals({ current }: { current: Current }, _optional = {}): void {
  test("denied principal and tenant purges preserve all five populated tables", async () => {
    const f = serviceFixture(current());
    await seedPurge(f);
    f.policy.allowed = false;
    const before = await settingsSnapshot(f);
    for (const target of [input, { ...input, principalId: "reader" }]) {
      await assert.rejects(purgeTenantSettings({ deps: f.deps, input: target }), ForbiddenError);
      assert.deepEqual(await settingsSnapshot(f), before);
    }
    assert.deepEqual(f.authCalls, Array.from({ length: 2 }, () => ({ principalId: "actor", permission: "settings.definitions.manage",
      workspaceId: "ws-a", entityType: "setting-workspace", entityId: "ws-a" })));
  });

  test("a database refusal during user purge restores earlier workspace deletions and every revision before retry", async () => {
    const f = serviceFixture(current());
    const seeded = await seedPurge(f);
    const before = await settingsSnapshot(f);
    const cleanup = await installPurgeFailure(f);
    try {
      await assert.rejects(purgeTenantSettings({ deps: f.deps, input }), /T19 deliberate user purge refusal/);
      assert.deepEqual(await settingsSnapshot(f), before);
    } finally {
      await cleanup();
    }
    assert.deepEqual(await purgeTenantSettings({ deps: f.deps, input }), { purgedCount: 4 });
    assert.deepEqual(await f.repo.listWorkspaceValues({ workspaceId: "ws-a" }), []);
    assert.deepEqual(await f.repo.listUserValuesByWorkspace({ workspaceId: "ws-a" }), []);
    await assertPurgeSurvivors({ ...f, seeded });
    await assertPurgeHistory({ ...f, before: seeded.history, values: [seeded.workspace, seeded.user, seeded.cleared, seeded.other] });
  });
}
