import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { SCOPE_BIT } from "@jini-ai/core/settings";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { insertFixture, stamp } from "./secrets-vault.fixture.js";

const stepId = "0053_personal_byok_harness";

for (const dialect of ["sqlite", "postgres"] as const) {
  test(`[${dialect}] existing shared harness selections are cleared and personal selections are retained`, async t => {
    const kernel = dialect === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
    t.after(() => kernel.close());
    await runMigrations({ kernel, steps: CONTENT_MIGRATIONS.filter(step => step.id !== stepId) });
    await insertFixture(kernel, "workspaces", { id: "site", name: "Site", slug: "site", created_at: stamp });
    await insertFixture(kernel, "setting_definitions", {
      setting_id: "harness", version: 1, namespace: "core.execution", key: "byok.harness", owner_kind: "core",
      schema_json: JSON.stringify({ type: "enum", values: ["builtin", "opencode"] }), default_json: JSON.stringify("builtin"),
      scopes: SCOPE_BIT.workspace, status: "active", created_at: stamp, updated_at: stamp, secret: 0,
    });
    const oldValue = { setting_id: "harness", value_json: JSON.stringify("opencode"), state: "set",
      def_version: 1, seq: 1, updated_by: "person", updated_at: stamp };
    await insertFixture(kernel, "setting_values_workspace", { ...oldValue, workspace_id: "site" });
    await insertFixture(kernel, "setting_values_user", { ...oldValue, workspace_id: "site", principal_id: "person" });
    assert.deepEqual((await runMigrations({ kernel, steps: CONTENT_MIGRATIONS })).applied, [stepId]);
    assert.deepEqual(await kernel.query(sql`SELECT scopes FROM setting_definitions WHERE setting_id = 'harness'`), [{ scopes: SCOPE_BIT.user }]);
    assert.deepEqual(await kernel.query(sql`SELECT state FROM setting_values_workspace WHERE setting_id = 'harness'`), [{ state: "cleared" }]);
    assert.deepEqual(await kernel.query(sql`SELECT state FROM setting_values_user WHERE setting_id = 'harness'`), [{ state: "set" }]);
  });
}
