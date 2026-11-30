import type { KyselyKernel } from "@jini-ai/db/kernel";
import type { SettingDefinitionRecord, SettingRevisionRecord, SettingValueRecord } from "@jini-ai/core/settings";
import { sql } from "kysely";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { migrateContentDatabase } from "#src/platform/db/migrations/index";
import { SqliteSettingsRepo } from "../repo.sqlite.js";

const NOW = "2026-11-29T00:00:00.000Z";

export interface SettingsFixture { kernel: ContentKernel; repo: SqliteSettingsRepo }

/** Run the shipped migrations, including real host FKs and JSONB, rather than simplified test DDL. */
export async function fixtureOn({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<SettingsFixture> {
  await migrateContentDatabase({ kernel: kernel as KyselyKernel<unknown> });
  return { kernel, repo: new SqliteSettingsRepo({ store: kernel }) };
}

/** Keep one migrated engine per suite. DELETE preserves sequence semantics, including PG rollback gaps. */
export async function resetSettings({ kernel }: { kernel: ContentKernel }, _optional = {}): Promise<void> {
  for (const table of ["setting_values_user", "setting_values_workspace", "setting_values_global", "setting_revisions", "setting_definitions"]) {
    await kernel.execute(sql`DELETE FROM ${sql.table(table)}`);
  }
  for (const id of ["ws-a", "ws-b"]) {
    await kernel.run(db => db.insertInto("workspaces").values({ id, name: id, slug: id, created_at: NOW })
      .onConflict(oc => oc.doNothing()).execute());
  }
}

export function definition(overrides: Partial<SettingDefinitionRecord>, _optional = {}): SettingDefinitionRecord {
  return {
    settingId: "setting-1", version: 1, workspaceId: null, namespace: "core.t19", key: "layout",
    ownerKind: "core", ownerId: null, schema: { type: "json", nullable: true }, defaultValue: { theme: "default" },
    scopes: 7, secret: false, status: "active", aliasOfNamespace: null, aliasOfKey: null, coercionTag: null,
    createdAt: NOW, updatedAt: NOW, ...overrides,
  };
}

export function value(overrides: Partial<SettingValueRecord>, _optional = {}): SettingValueRecord {
  return {
    settingId: "setting-1", scope: "global", workspaceId: null, principalId: null,
    valueJson: { title: "日本語", flags: [false, null], count: 0 }, state: "set", defVersion: 1, seq: 1,
    updatedBy: "actor", updatedAt: NOW, originPluginId: "layout-plugin", ...overrides,
  };
}

type ScopedOverrides = Partial<Omit<SettingValueRecord, "scope" | "workspaceId" | "principalId">>;

export function scopedValues(overrides: ScopedOverrides, _optional = {}) {
  return {
    global: value({ valueJson: { theme: "global" }, ...overrides }),
    workspace: value({ scope: "workspace", workspaceId: "ws-a", seq: 2, valueJson: { theme: "workspace" }, ...overrides }),
    user: value({ scope: "user", workspaceId: "ws-a", principalId: "reader", seq: 3, valueJson: { theme: "user" }, ...overrides }),
  };
}

export function revision(overrides: Partial<Omit<SettingRevisionRecord, "seq">>, _optional = {}): Omit<SettingRevisionRecord, "seq"> {
  return {
    entityKind: "value", settingId: "setting-1", scope: "workspace", workspaceId: "ws-a", principalId: null,
    op: "set", beforeJson: null, afterJson: { theme: "workspace" }, defVersion: 1, actor: "actor",
    originPluginId: "layout-plugin", changeSetId: "change-1", createdAt: NOW, ...overrides,
  };
}
