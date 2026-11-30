import assert from "node:assert/strict";
import { sql } from "kysely";
import {
  getEffective, type AuthorizeFn, type SetValueRequired, type SettingRevisionRecord,
  type SettingScope, type SettingValueRecord, type SettingsWriteServiceDeps,
} from "@jini-ai/core/settings";

import { SqliteSettingsRepo } from "../repo.sqlite.js";
import { definition, revision, scopedValues, value, type SettingsFixture } from "./repo.parity.fixture.js";

const NOW = "2026-11-29T00:00:00.000Z";

/** Fresh repo per case avoids retaining read-side definition caches across direct fixture resets. */
export function serviceFixture({ kernel }: Pick<SettingsFixture, "kernel">, _optional = {}) {
  const repo = new SqliteSettingsRepo({ store: kernel });
  const policy = { allowed: true };
  const authCalls: Parameters<AuthorizeFn>[0][] = [];
  const deps: SettingsWriteServiceDeps = {
    repo, clock: { nowMs: () => Date.parse(NOW) },
    ids: { newId: () => assert.fail("T19 value writes and purge must not allocate definition identities") },
    authorize: async request => {
      authCalls.push(request);
      return { allowed: policy.allowed, reason: policy.allowed ? "matched" : "insufficient_permission" };
    },
    principals: { findActiveById: async ({ workspaceId, id }) => workspaceId === "ws-a" && id === "reader" ? { id } : null },
  };
  return { repo, kernel, policy, authCalls, deps };
}

export function writeInput({ scope }: { scope: SettingScope }, _optional = {}): SetValueRequired["input"] {
  return {
    namespace: "core.t19", key: "layout", scope,
    workspaceId: scope === "global" ? undefined : "ws-a",
    principalId: scope === "user" ? "reader" : undefined,
    authWorkspaceId: "ws-a", callerPrincipalId: "actor",
    value: { title: "日本語", flags: [false, null], nested: { count: 0 } },
  };
}

/** Compare raw rows within one engine; this also catches ledger residue outside the addressed setting. */
export async function settingsSnapshot({ kernel }: Pick<SettingsFixture, "kernel">, _optional = {}) {
  const snapshot: Record<string, unknown[]> = {};
  for (const [table, columns] of [
    ["setting_definitions", ["setting_id", "version"]],
    ["setting_values_global", ["setting_id"]],
    ["setting_values_workspace", ["workspace_id", "setting_id"]],
    ["setting_values_user", ["workspace_id", "principal_id", "setting_id"]],
    ["setting_revisions", ["seq"]],
  ] as const) {
    snapshot[table] = await kernel.query(sql`SELECT * FROM ${sql.table(table)} ORDER BY ${sql.join(columns.map(column => sql.ref(column)))}`);
  }
  return snapshot;
}

export async function assertServiceWrite({ repo, input, seq, op, valueJson, settingId = "setting-1" }: Pick<SettingsFixture, "repo"> & {
  input: SetValueRequired["input"]; seq: number; op: "set" | "clear";
  valueJson: SettingValueRecord["valueJson"]; settingId?: string;
}, _optional = {}): Promise<void> {
  assert.ok(Number.isSafeInteger(seq) && seq > 0);
  const workspaceId = input.scope === "global" ? null : input.workspaceId!;
  const principalId = input.scope === "user" ? input.principalId ?? input.callerPrincipalId : null;
  const stored = input.scope === "global" ? await repo.getGlobalValue(settingId)
    : input.scope === "workspace" ? await repo.getWorkspaceValue({ workspaceId: workspaceId!, settingId })
      : await repo.getUserValue({ workspaceId: workspaceId!, principalId: principalId!, settingId });
  assert.deepEqual(stored, { settingId, scope: input.scope, workspaceId, principalId, valueJson,
    state: op === "clear" ? "cleared" : "set", defVersion: 1, seq, updatedBy: "actor", updatedAt: NOW, originPluginId: null });
  const history = await repo.listRevisions({ settingId });
  assert.deepEqual(history.at(-1), { seq, entityKind: "value", settingId, scope: input.scope, workspaceId, principalId,
    op, beforeJson: null, afterJson: valueJson, defVersion: 1, actor: "actor", originPluginId: null, changeSetId: null, createdAt: NOW });
  if (op === "set") {
    assert.deepEqual(await getEffective({ deps: { repo }, namespace: input.namespace, key: input.key,
      scopeContext: { workspaceId: "ws-a", principalId: "reader" } }),
    { value: valueJson, sourceLayer: input.scope, defVersion: 1 });
  }
}

export async function seedPurge({ repo }: Pick<SettingsFixture, "repo">, _optional = {}) {
  const definitions = [definition({}), definition({ settingId: "setting-2", key: "density", version: 2, coercionTag: "identity" })];
  for (const record of definitions) await repo.saveDefinition(record);
  const records = scopedValues({});
  const cleared = value({ scope: "user", workspaceId: "ws-a", principalId: "reader", settingId: "setting-2",
    state: "cleared", valueJson: null, defVersion: 2, seq: 4 });
  const other = { ...records.user, principalId: "other" };
  const workspaceB = { ...records.workspace, workspaceId: "ws-b" };
  const userB = { ...records.user, workspaceId: "ws-b" };
  await repo.saveGlobalValue(records.global);
  for (const record of [records.workspace, workspaceB]) await repo.saveWorkspaceValue(record);
  for (const record of [records.user, cleared, other, userB]) await repo.saveUserValue(record);
  const original = revision({ afterJson: { retained: "original history" }, actor: "original-actor" });
  const history = [{ ...original, seq: await repo.appendRevision(original) }];
  return { ...records, cleared, other, workspaceB, userB, definitions, history };
}

type PurgeSeed = Awaited<ReturnType<typeof seedPurge>>;

export async function assertPurgeSurvivors({ repo, seeded }: Pick<SettingsFixture, "repo"> & { seeded: PurgeSeed }, _optional = {}): Promise<void> {
  assert.deepEqual(await repo.getGlobalValue("setting-1"), seeded.global);
  assert.deepEqual(await repo.listWorkspaceValues({ workspaceId: "ws-b" }), [seeded.workspaceB]);
  assert.deepEqual(await repo.listUserValuesByWorkspace({ workspaceId: "ws-b" }), [seeded.userB]);
  assert.deepEqual(await repo.listActiveDefinitions({ workspaceId: null }), seeded.definitions);
  assert.deepEqual(await repo.listActiveDefinitions({ workspaceId: "ws-a" }), []);
}

/** User-row enumeration order is unspecified. Assert full records by identity and monotonic cursors separately. */
export async function assertPurgeHistory({ repo, kernel, before, values }: Pick<SettingsFixture, "repo" | "kernel"> & {
  before: SettingRevisionRecord[]; values: SettingValueRecord[];
}, _optional = {}): Promise<void> {
  const history = await repo.listRevisionsSince({ workspaceId: "ws-a", sinceSeq: 0, limit: 100 });
  assert.deepEqual(history.slice(0, before.length), before);
  const purges = history.slice(before.length);
  assert.equal(purges.length, values.length);
  let previous = before.at(-1)?.seq ?? 0;
  for (const row of purges) {
    assert.ok(Number.isSafeInteger(row.seq) && row.seq > previous);
    previous = row.seq;
  }
  const expected = values.map(record => ({ entityKind: "value", settingId: record.settingId, scope: record.scope,
    workspaceId: "ws-a", principalId: record.principalId, op: "purge", beforeJson: null, afterJson: null,
    defVersion: record.defVersion, actor: "actor", originPluginId: null, changeSetId: null, createdAt: NOW }));
  const key = (record: { scope: string | null; settingId: string; principalId: string | null }) =>
    `${record.scope}:${record.settingId}:${record.principalId}`;
  assert.deepEqual(purges.map(({ seq: _seq, ...record }) => record).sort((a, b) => key(a).localeCompare(key(b))),
    expected.sort((a, b) => key(a).localeCompare(key(b))));
  assert.deepEqual(await kernel.query(sql`SELECT CAST(seq AS TEXT) AS seq FROM setting_revisions ORDER BY setting_revisions.seq`),
    history.map(row => ({ seq: String(row.seq) })));
  assert.equal(await repo.maxRevisionSeq(), previous);
}

/** The real engine refuses a user DELETE only after a workspace DELETE and both purge revisions ran. */
export async function installPurgeFailure({ kernel }: Pick<SettingsFixture, "kernel">, _optional = {}): Promise<() => Promise<void>> {
  if (kernel.dialect === "sqlite") {
    await kernel.execute(sql`CREATE TRIGGER t19_settings_purge_failure BEFORE DELETE ON setting_values_user
      WHEN OLD.workspace_id = 'ws-a' BEGIN
        SELECT CASE WHEN EXISTS (SELECT 1 FROM setting_values_workspace WHERE workspace_id = 'ws-a')
          OR (SELECT COUNT(*) FROM setting_revisions WHERE workspace_id = 'ws-a' AND op = 'purge') <> 2
        THEN RAISE(ABORT, 'T19 user purge reached before workspace deletion and ledger writes')
        ELSE RAISE(ABORT, 'T19 deliberate user purge refusal') END;
      END`);
    return async () => { await kernel.execute(sql`DROP TRIGGER t19_settings_purge_failure`); };
  }
  await kernel.execute(sql`CREATE FUNCTION t19_settings_purge_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM setting_values_workspace WHERE workspace_id = 'ws-a')
        OR (SELECT COUNT(*) FROM setting_revisions WHERE workspace_id = 'ws-a' AND op = 'purge') <> 2 THEN
        RAISE EXCEPTION 'T19 user purge reached before workspace deletion and ledger writes';
      END IF;
      RAISE EXCEPTION 'T19 deliberate user purge refusal';
    END; $$`);
  try {
    await kernel.execute(sql`CREATE TRIGGER t19_settings_purge_failure BEFORE DELETE ON setting_values_user
      FOR EACH ROW WHEN (OLD.workspace_id = 'ws-a') EXECUTE FUNCTION t19_settings_purge_refuse()`);
  } catch (error) {
    await kernel.execute(sql`DROP FUNCTION t19_settings_purge_refuse()`);
    throw error;
  }
  return async () => {
    await kernel.execute(sql`DROP TRIGGER t19_settings_purge_failure ON setting_values_user`);
    await kernel.execute(sql`DROP FUNCTION t19_settings_purge_refuse()`);
  };
}
