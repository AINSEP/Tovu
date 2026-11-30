import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sql } from "kysely";
import { getEffective, type SettingRevisionRecord, type SettingValueRecord } from "@jini-ai/core/settings";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import {
  definition, fixtureOn, resetSettings, revision, scopedValues, value,
  type SettingsFixture,
} from "./repo.parity.fixture.js";
import { assertLookupPlans } from "./repo.plans.fixture.js";
import { registerSettingsWriteParity } from "./write-service.parity-cases.js";
import { registerSettingsPurgeParity } from "./purge-service.parity-cases.js";

type Current = () => SettingsFixture;

/** Shared literal expectations, exercised through Tovu's repository and actual migrated schema. */
export function registerSettingsParity(
  { name, open, dispose }: { name: string; open: () => ContentKernel; dispose?: () => void }, _optional = {},
): void {
  describe(`populated settings parity [${name}]`, () => {
    let kernel: ContentKernel | undefined;
    let fixture: SettingsFixture;
    before(async () => { kernel = open(); fixture = await fixtureOn({ kernel }); });
    after(async () => { try { await kernel?.close(); } finally { dispose?.(); } });
    beforeEach(async () => { await resetSettings({ kernel: fixture.kernel }); });
    const current = () => fixture;
    registerResolutionCases({ current });
    registerStorageCases({ current });
    registerDefinitionCases({ current });
    registerRevisionCases({ current });
    registerAtomicityCases({ current });
    registerConstraintCases({ current });
    test("point lookups use indexes on populated tables through the real repository SQL", async t => {
      await assertLookupPlans({ ...current(), diagnostic: message => t.diagnostic(message) });
    });
    registerSettingsWriteParity({ current });
    registerSettingsPurgeParity({ current });
  });
}

function registerResolutionCases({ current }: { current: Current }, _optional = {}): void {
  test("effective values follow user, workspace, global and default precedence after clears", async () => {
    const { repo } = current();
    await repo.saveDefinition(definition({}));
    const records = scopedValues({});
    await repo.saveGlobalValue(records.global);
    await repo.saveWorkspaceValue(records.workspace);
    await repo.saveUserValue(records.user);
    const read = (scopeContext: { workspaceId?: string; principalId?: string }) => getEffective({
      deps: { repo }, namespace: "core.t19", key: "layout", scopeContext,
    });
    assert.deepEqual(await read({ workspaceId: "ws-a", principalId: "reader" }),
      { value: records.user.valueJson, sourceLayer: "user", defVersion: 1 });
    assert.deepEqual(await read({ workspaceId: "ws-a", principalId: "other" }),
      { value: records.workspace.valueJson, sourceLayer: "workspace", defVersion: 1 });
    assert.deepEqual(await read({ workspaceId: "ws-b", principalId: "reader" }),
      { value: records.global.valueJson, sourceLayer: "global", defVersion: 1 });
    await repo.saveUserValue({ ...records.user, state: "cleared", valueJson: null, seq: 4 });
    assert.deepEqual(await read({ workspaceId: "ws-a", principalId: "reader" }),
      { value: records.workspace.valueJson, sourceLayer: "workspace", defVersion: 1 });
    await repo.saveWorkspaceValue({ ...records.workspace, state: "cleared", valueJson: null, seq: 5 });
    assert.deepEqual(await read({ workspaceId: "ws-a", principalId: "reader" }),
      { value: records.global.valueJson, sourceLayer: "global", defVersion: 1 });
    await repo.saveGlobalValue({ ...records.global, state: "cleared", valueJson: null, seq: 6 });
    assert.deepEqual(await read({ workspaceId: "ws-a", principalId: "reader" }),
      { value: { theme: "default" }, sourceLayer: "default", defVersion: 1 });
  });
}

function registerStorageCases({ current }: { current: Current }, _optional = {}): void {
  test("JSON null and cleared SQL NULL remain distinct on insert and upsert at every scope", async () => {
    const { repo, kernel } = current();
    const records = scopedValues({ valueJson: null });
    for (const [table, save, read, record] of [
      ["setting_values_global", () => repo.saveGlobalValue(records.global), () => repo.getGlobalValue("setting-1"), records.global],
      ["setting_values_workspace", () => repo.saveWorkspaceValue(records.workspace), () => repo.getWorkspaceValue({ workspaceId: "ws-a", settingId: "setting-1" }), records.workspace],
      ["setting_values_user", () => repo.saveUserValue(records.user), () => repo.getUserValue({ workspaceId: "ws-a", principalId: "reader", settingId: "setting-1" }), records.user],
    ] as const) {
      await save();
      assert.deepEqual(await read(), record);
      const stored = () => kernel.query(sql`SELECT state, CASE WHEN value_json IS NULL THEN 'sql-null' ELSE 'json' END AS storage FROM ${sql.table(table)}`);
      assert.deepEqual(await stored(), [{ state: "set", storage: "json" }]);
    }
    const cleared = scopedValues({ state: "cleared", valueJson: null, seq: 7 });
    await repo.saveGlobalValue(cleared.global);
    await repo.saveWorkspaceValue(cleared.workspace);
    await repo.saveUserValue(cleared.user);
    assert.deepEqual(await repo.getGlobalValue("setting-1"), cleared.global);
    assert.deepEqual(await repo.listWorkspaceValues({ workspaceId: "ws-a" }), [cleared.workspace]);
    assert.deepEqual(await repo.listUserValues({ workspaceId: "ws-a", principalId: "reader" }), [cleared.user]);
    for (const table of ["setting_values_global", "setting_values_workspace", "setting_values_user"]) {
      assert.deepEqual(await kernel.query(sql`SELECT state, CASE WHEN value_json IS NULL THEN 'sql-null' ELSE 'json' END AS storage FROM ${sql.table(table)}`),
        [{ state: "cleared", storage: "sql-null" }]);
    }
  });
  registerIsolationCase({ current });
}

function registerIsolationCase({ current }: { current: Current }, _optional = {}): void {
  test("populated scope keys isolate workspaces, principals and settings during reads and deletes", async () => {
    const { repo } = current();
    const records = scopedValues({});
    const others = [value({ scope: "user", workspaceId: "ws-a", principalId: "other" }),
      value({ scope: "user", workspaceId: "ws-b", principalId: "reader" }),
      value({ scope: "user", workspaceId: "ws-a", principalId: "reader", settingId: "setting-2" })];
    await repo.saveGlobalValue(records.global);
    await repo.saveWorkspaceValue(records.workspace);
    await repo.saveWorkspaceValue({ ...records.workspace, workspaceId: "ws-b" });
    for (const record of [records.user, ...others]) await repo.saveUserValue(record);
    assert.deepEqual(await repo.listUserValues({ workspaceId: "ws-b", principalId: "reader" }), [others[1]]);
    assert.deepEqual(orderedValues({ records: await repo.listUserValuesByWorkspace({ workspaceId: "ws-a" }) }),
      orderedValues({ records: [records.user, others[0]!, others[2]!] }));
    assert.equal(await repo.getUserValue({ workspaceId: "ws-b", principalId: "other", settingId: "setting-1" }), null);
    await repo.deleteUserValue({ workspaceId: "ws-a", principalId: "reader", settingId: "setting-1" });
    await repo.deleteWorkspaceValue({ workspaceId: "ws-a", settingId: "setting-1" });
    assert.equal(await repo.getUserValue({ workspaceId: "ws-a", principalId: "reader", settingId: "setting-1" }), null);
    assert.deepEqual(await repo.listWorkspaceValues({ workspaceId: "ws-a" }), []);
    for (const record of others) assert.deepEqual(await repo.getUserValue({
      workspaceId: record.workspaceId!, principalId: record.principalId!, settingId: record.settingId,
    }), record);
    assert.deepEqual(await repo.getGlobalValue("setting-1"), records.global);
    assert.deepEqual(await repo.getWorkspaceValue({ workspaceId: "ws-b", settingId: "setting-1" }),
      { ...records.workspace, workspaceId: "ws-b" });
  });
}

// Value-list order is unspecified; normalize only those lists. Revision and definition order is asserted as returned.
function orderedValues({ records }: { records: SettingValueRecord[] }, _optional = {}): SettingValueRecord[] {
  return [...records].sort((a, b) => `${a.settingId}:${a.principalId}`.localeCompare(`${b.settingId}:${b.principalId}`));
}

function registerDefinitionCases({ current }: { current: Current }, _optional = {}): void {
  test("definition versions, aliases and ordered tenant lists retain their full records", async () => {
    const { repo } = current();
    const active = definition({ version: 2, coercionTag: "identity", secret: true });
    const retired = definition({ version: 3, status: "tombstone" });
    const alias = definition({ settingId: "alias", key: "oldLayout", status: "alias", aliasOfNamespace: "core.t19", aliasOfKey: "layout" });
    const tenant = definition({ settingId: "site-setting", namespace: "site.t19", workspaceId: "ws-a", ownerKind: "site", scopes: 6 });
    for (const record of [retired, active, alias, tenant]) await repo.saveDefinition(record);
    assert.deepEqual(await repo.findDefinitionBySettingId({ settingId: "setting-1" }), active);
    assert.deepEqual(await repo.findDefinitionBySettingId({ settingId: "setting-1", version: 3 }), retired);
    assert.equal(await repo.findDefinitionBySettingId({ settingId: "setting-1", version: 4 }), null);
    assert.deepEqual(await repo.listActiveDefinitions({ workspaceId: null }), [alias, active]);
    assert.deepEqual(await repo.listActiveDefinitions({ workspaceId: "ws-a" }), [tenant]);
    assert.deepEqual(await repo.listActiveDefinitions({ workspaceId: "ws-b" }), []);
    assert.deepEqual(await repo.findActiveDefinition({ namespace: "core.t19", key: "oldLayout", workspaceId: null }), alias);
    const changed = { ...active, defaultValue: ["updated", false], updatedAt: "2026-11-29T01:00:00.000Z" };
    await repo.saveDefinition({ ...changed, createdAt: "2099-01-01T00:00:00.000Z" });
    assert.deepEqual(await repo.findDefinitionBySettingId({ settingId: "setting-1", version: 2 }), changed);
  });
}

function registerRevisionCases({ current }: { current: Current }, _optional = {}): void {
  test("revision pages order timestamp ties by seq and filter tenants before applying the limit", async () => {
    const { repo } = current();
    assert.equal(await repo.maxRevisionSeq(), 0);
    const records = [revision({ workspaceId: "ws-b" }), revision({ scope: "global", workspaceId: null }),
      revision({ beforeJson: { old: [false, null] }, afterJson: { title: "日本語", count: 0 } }),
      revision({ workspaceId: "ws-b" }), revision({ op: "clear", afterJson: null })];
    const stored: SettingRevisionRecord[] = [];
    for (const record of records) stored.push({ ...record, seq: await repo.appendRevision(record) });
    assert.deepEqual(await repo.listRevisions({ settingId: "setting-1" }), stored);
    assert.deepEqual(await repo.listRevisionsSince({ workspaceId: "ws-a", sinceSeq: 0, limit: 2 }), [stored[1], stored[2]]);
    assert.deepEqual(await repo.listRevisionsSince({ workspaceId: "ws-a", sinceSeq: stored[2]!.seq, limit: 2 }), [stored[4]]);
    assert.deepEqual(await repo.listRevisionsSince({ workspaceId: "ws-b", sinceSeq: 0, limit: 10 }), [stored[0], stored[1], stored[3]]);
    assert.deepEqual(await repo.listRevisionsSince({ workspaceId: "ws-a", sinceSeq: stored[4]!.seq, limit: 10 }), []);
    assert.equal(await repo.maxRevisionSeq(), stored[4]!.seq);
  });
}

function registerAtomicityCases({ current }: { current: Current }, _optional = {}): void {
  test("a failed composite write restores all three values, definitions and revision history", async () => {
    const { repo } = current();
    const records = scopedValues({});
    const original = definition({});
    await repo.saveDefinition(original);
    await repo.saveGlobalValue(records.global);
    await repo.saveWorkspaceValue(records.workspace);
    await repo.saveUserValue(records.user);
    const first = { ...revision({}), seq: await repo.appendRevision(revision({})) };
    const failure = new Error("T19 deliberate failure after settings values and revision were written");
    await assert.rejects(repo.transaction(async () => {
      await repo.saveDefinition({ ...original, defaultValue: "rolled back" });
      await repo.saveDefinition(definition({ settingId: "new-definition", key: "new" }));
      await repo.saveGlobalValue({ ...records.global, valueJson: "rolled back" });
      await repo.saveWorkspaceValue({ ...records.workspace, valueJson: "rolled back" });
      await repo.deleteUserValue({ workspaceId: "ws-a", principalId: "reader", settingId: "setting-1" });
      await repo.appendRevision(revision({ afterJson: "rolled back" }));
      throw failure;
    }), error => error === failure);
    assert.deepEqual(await repo.getGlobalValue("setting-1"), records.global);
    assert.deepEqual(await repo.listWorkspaceValues({ workspaceId: "ws-a" }), [records.workspace]);
    assert.deepEqual(await repo.listUserValues({ workspaceId: "ws-a", principalId: "reader" }), [records.user]);
    assert.deepEqual(await repo.findDefinitionBySettingId({ settingId: "setting-1" }), original);
    assert.equal(await repo.findDefinitionBySettingId({ settingId: "new-definition" }), null);
    assert.deepEqual(await repo.listRevisions({ settingId: "setting-1" }), [first]);
    assert.equal(await repo.maxRevisionSeq(), first.seq);
    const next = await repo.transaction(async () => {
      const seq = await repo.appendRevision(revision({ afterJson: "committed" }));
      await repo.saveWorkspaceValue({ ...records.workspace, valueJson: "committed", seq });
      return seq;
    });
    // PostgreSQL sequences may consume a rolled-back number; gaplessness is not a cross-engine contract.
    assert.ok(next > first.seq);
    assert.deepEqual(await repo.listRevisions({ settingId: "setting-1" }), [first, { ...revision({ afterJson: "committed" }), seq: next }]);
    assert.deepEqual(await repo.getWorkspaceValue({ workspaceId: "ws-a", settingId: "setting-1" }),
      { ...records.workspace, valueJson: "committed", seq: next });
  });
}

function registerConstraintCases({ current }: { current: Current }, _optional = {}): void {
  test("persisted value keys reject duplicates rather than accumulating shadow rows", async () => {
    const { kernel, repo } = current();
    const records = scopedValues({});
    await repo.saveGlobalValue(records.global);
    await repo.saveWorkspaceValue(records.workspace);
    await repo.saveUserValue(records.user);
    for (const table of ["setting_values_global", "setting_values_workspace", "setting_values_user"]) {
      await assert.rejects(kernel.execute(sql`INSERT INTO ${sql.table(table)} SELECT * FROM ${sql.table(table)}`),
        /UNIQUE constraint failed|duplicate key value violates unique constraint/);
      assert.equal((await kernel.query(sql`SELECT * FROM ${sql.table(table)}`)).length, 1);
    }
  });
  registerForeignKeyCase({ current });
}

function registerForeignKeyCase({ current }: { current: Current }, _optional = {}): void {
  test("workspace FKs reject orphans and restrict deletion without cascading settings history", async () => {
    const { kernel, repo } = current();
    const records = scopedValues({});
    await assert.rejects(repo.saveWorkspaceValue({ ...records.workspace, workspaceId: "missing" }), /FOREIGN KEY constraint failed|violates (?:RESTRICT setting of )?foreign key constraint/);
    await assert.rejects(repo.saveUserValue({ ...records.user, workspaceId: "missing" }), /FOREIGN KEY constraint failed|violates (?:RESTRICT setting of )?foreign key constraint/);
    assert.deepEqual(await repo.listWorkspaceValues({ workspaceId: "missing" }), []);
    assert.deepEqual(await repo.listUserValuesByWorkspace({ workspaceId: "missing" }), []);
    await repo.saveDefinition(definition({}));
    await repo.saveGlobalValue(records.global);
    await repo.saveWorkspaceValue(records.workspace);
    await repo.saveUserValue(records.user);
    const history = { ...revision({}), seq: await repo.appendRevision(revision({})) };
    const removeWorkspace = () => kernel.execute(sql`DELETE FROM workspaces WHERE id = 'ws-a'`);
    await assert.rejects(removeWorkspace(), /FOREIGN KEY constraint failed|violates (?:RESTRICT setting of )?foreign key constraint/);
    await repo.deleteWorkspaceValue({ workspaceId: "ws-a", settingId: "setting-1" });
    await assert.rejects(removeWorkspace(), /FOREIGN KEY constraint failed|violates (?:RESTRICT setting of )?foreign key constraint/);
    assert.deepEqual(await repo.listUserValuesByWorkspace({ workspaceId: "ws-a" }), [records.user]);
    await repo.deleteUserValue({ workspaceId: "ws-a", principalId: "reader", settingId: "setting-1" });
    await removeWorkspace();
    assert.deepEqual(await kernel.query(sql`SELECT id FROM workspaces WHERE id = 'ws-a'`), []);
    assert.deepEqual(await repo.getGlobalValue("setting-1"), records.global);
    assert.deepEqual(await repo.findDefinitionBySettingId({ settingId: "setting-1" }), definition({}));
    assert.deepEqual(await repo.listRevisions({ settingId: "setting-1" }), [history]);
  });
}
