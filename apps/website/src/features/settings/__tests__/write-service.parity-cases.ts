import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DefinitionNotFoundError, ForbiddenError, getEffective, PrincipalNotFoundError,
  SettingsRevisionConflictError, ValueValidationFailedError,
} from "@jini-ai/core/settings";

import { clear, resetNamespace, set } from "../settings-write-policies.js";
import { definition, scopedValues, type SettingsFixture } from "./repo.parity.fixture.js";
import {
  assertServiceWrite, serviceFixture, settingsSnapshot, writeInput,
} from "./services.parity.fixture.js";

type Current = () => SettingsFixture;

/** Exercise the host chokepoint, not only the repository methods used to seed old records. */
export function registerSettingsWriteParity({ current }: { current: Current }, _optional = {}): void {
  for (const scope of ["global", "workspace", "user"] as const) {
    test(`${scope}: host set and clear persist attributed revisions and reject stale sets without residue`, async () => {
      const f = serviceFixture(current());
      await f.repo.saveDefinition(definition({}));
      const input = writeInput({ scope });
      const first = await set({ deps: f.deps, input }, { expectedRevisionSeq: 0 });
      assert.deepEqual(first, { value: input.value, revisionSeq: first.revisionSeq });
      await assertServiceWrite({ ...f, input, seq: first.revisionSeq, op: "set", valueJson: input.value });
      const before = await settingsSnapshot(f);
      await assert.rejects(set({ deps: f.deps, input: { ...input, value: "stale" } }, { expectedRevisionSeq: 0 }), error => {
        assert.ok(error instanceof SettingsRevisionConflictError);
        assert.equal(error.expectedRevisionSeq, 0);
        assert.equal(error.actualRevisionSeq, first.revisionSeq);
        return true;
      });
      assert.deepEqual(await settingsSnapshot(f), before);
      const cleared = await clear({ deps: f.deps, input });
      assert.ok(cleared.revisionSeq > first.revisionSeq);
      await assertServiceWrite({ ...f, input, seq: cleared.revisionSeq, op: "clear", valueJson: null });
      assert.deepEqual(await getEffective({ deps: f.deps, namespace: input.namespace, key: input.key,
        scopeContext: { workspaceId: "ws-a", principalId: "reader" } }),
      { value: { theme: "default" }, sourceLayer: "default", defVersion: 1 });
      const restored = await set({ deps: f.deps, input }, { expectedRevisionSeq: cleared.revisionSeq });
      assert.ok(restored.revisionSeq > cleared.revisionSeq);
      await assertServiceWrite({ ...f, input, seq: restored.revisionSeq, op: "set", valueJson: input.value });
      const history = await f.repo.listRevisions({ settingId: "setting-1" });
      assert.deepEqual(history.map(row => row.seq), [first.revisionSeq, cleared.revisionSeq, restored.revisionSeq]);
      assert.deepEqual(history.map(row => row.op), ["set", "clear", "set"]);
      const permission = { global: "settings.global.write", workspace: "settings.workspace.write", user: "settings.user.write" }[scope];
      assert.deepEqual(f.authCalls, Array.from({ length: 4 }, () => ({ principalId: "actor", permission,
        workspaceId: "ws-a", entityType: "setting-value" })));
    });
  }
  registerWriteRefusals({ current });
  registerWriteRollback({ current });
  registerResetCases({ current });
}

function registerWriteRefusals({ current }: { current: Current }, _optional = {}): void {
  test("host write refusals preserve populated values and history for denial, invalid values and foreign principals", async () => {
    const f = serviceFixture(current());
    await f.repo.saveDefinition(definition({ schema: { type: "enum", values: ["first", "second"] }, defaultValue: "first" }));
    const input = { ...writeInput({ scope: "workspace" }), value: "first" };
    await set({ deps: f.deps, input });
    const before = await settingsSnapshot(f);
    f.policy.allowed = false;
    for (const write of [() => set({ deps: f.deps, input }), () => clear({ deps: f.deps, input }),
      () => resetNamespace({ deps: f.deps, input, keysInNamespace: [input.key] })]) {
      await assert.rejects(write, ForbiddenError);
      assert.deepEqual(await settingsSnapshot(f), before);
    }
    f.policy.allowed = true;
    await assert.rejects(set({ deps: f.deps, input: { ...input, value: "invalid" } }), ValueValidationFailedError);
    await assert.rejects(set({ deps: f.deps, input: { ...input, workspaceId: "ws-b" } }), ForbiddenError);
    for (const write of [set, clear]) {
      await assert.rejects(write({ deps: f.deps, input: { ...input, scope: "user", principalId: "foreign-reader" } }), error => {
        assert.ok(error instanceof PrincipalNotFoundError);
        assert.equal(error.principalId, "foreign-reader");
        assert.equal(error.workspaceId, "ws-a");
        return true;
      });
    }
    assert.deepEqual(await settingsSnapshot(f), before);
  });
}

function registerWriteRollback({ current }: { current: Current }, _optional = {}): void {
  test("a host set hitting a real workspace FK rolls back its appended revision and permits a correct retry", async () => {
    const f = serviceFixture(current());
    await f.repo.saveDefinition(definition({}));
    const input = writeInput({ scope: "workspace" });
    const before = await settingsSnapshot(f);
    await assert.rejects(set({ deps: f.deps, input: { ...input, workspaceId: "absent-workspace", authWorkspaceId: "absent-workspace" } }),
      /FOREIGN KEY constraint failed|violates foreign key constraint/);
    assert.deepEqual(await settingsSnapshot(f), before);
    const committed = await set({ deps: f.deps, input }, { expectedRevisionSeq: 0 });
    await assertServiceWrite({ ...f, input, seq: committed.revisionSeq, op: "set", valueJson: input.value });
    assert.equal((await f.repo.listRevisions({ settingId: "setting-1" })).length, 1);
  });
}

function registerResetCases({ current }: { current: Current }, _optional = {}): void {
  test("namespace reset rolls back a cleared prefix on a missing key and returns every committed revision on retry", async () => {
    const f = serviceFixture(current());
    await f.repo.saveDefinition(definition({}));
    await f.repo.saveDefinition(definition({ settingId: "setting-2", key: "density" }));
    const input = writeInput({ scope: "workspace" });
    for (const key of ["layout", "density"]) await set({ deps: f.deps, input: { ...input, key } });
    const others = scopedValues({});
    await f.repo.saveGlobalValue(others.global);
    await f.repo.saveWorkspaceValue({ ...others.workspace, workspaceId: "ws-b" });
    await f.repo.saveUserValue(others.user);
    const definitions = await f.repo.listActiveDefinitions({ workspaceId: null });
    const before = await settingsSnapshot(f);
    const beforeSeq = await f.repo.maxRevisionSeq();
    f.authCalls.length = 0;
    await assert.rejects(resetNamespace({ deps: f.deps, input, keysInNamespace: ["layout", "absent-key"] }), DefinitionNotFoundError);
    assert.deepEqual(await settingsSnapshot(f), before);
    const result = await resetNamespace({ deps: f.deps, input, keysInNamespace: ["layout", "density"] });
    assert.equal(result.clearedCount, 2);
    assert.equal(result.revisionSeqs.length, 2);
    assert.ok(result.revisionSeqs[0]! > beforeSeq && result.revisionSeqs[1]! > result.revisionSeqs[0]!);
    for (const [index, settingId] of ["setting-1", "setting-2"].entries()) {
      await assertServiceWrite({ ...f, input, settingId, seq: result.revisionSeqs[index]!, op: "clear", valueJson: null });
      assert.equal((await f.repo.listRevisions({ settingId })).length, 2);
    }
    assert.deepEqual(await f.repo.getGlobalValue("setting-1"), others.global);
    assert.deepEqual(await f.repo.listWorkspaceValues({ workspaceId: "ws-b" }), [{ ...others.workspace, workspaceId: "ws-b" }]);
    assert.deepEqual(await f.repo.listUserValuesByWorkspace({ workspaceId: "ws-a" }), [others.user]);
    assert.deepEqual(await f.repo.listActiveDefinitions({ workspaceId: null }), definitions);
    assert.deepEqual(f.authCalls, Array.from({ length: 2 }, () => ({ principalId: "actor", permission: "settings.reset.workspace",
      workspaceId: "ws-a", entityType: "setting-namespace" })));
  });
}
