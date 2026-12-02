import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { unifyVaultCredentials } from "../0013_unify_vault_credentials.js";
import { vaultFixture, vaultStep, insertFixture } from "./secrets-vault.fixture.js";

const step = unifyVaultCredentials({ checksum: "b".repeat(64) });
type Row = Record<string, unknown>;
const meta = (row: Row) => typeof row.meta === "string" ? JSON.parse(row.meta) : row.meta;
for (const dialect of ["sqlite", "pglite"] as const) {
  test(`${dialect}: normalized custom credentials pin old vault AAD and nest prior provenance without overriding identity`, async () => {
    const { kernel } = await vaultFixture(dialect);
    try {
      await kernel.transaction(() => vaultStep.up(kernel, { note: () => {} }));
      const previous = { table: "older_import", id: "wrong-id", mappedId: "wrong-map", workspaceId: "wrong-workspace" };
      await kernel.execute(sql`UPDATE secrets_vault SET meta=${JSON.stringify({ category: "general", migration: previous })}
        WHERE workspace_id='ws' AND id='custom'`);
      const before = await kernel.query<Row>(sql`SELECT * FROM secrets_vault WHERE workspace_id='ws' AND id='custom'`);
      await kernel.transaction(() => step.up(kernel, { note: () => {} }));
      const after = await kernel.query<Row>(sql`SELECT * FROM secrets_vault WHERE workspace_id='ws' AND id='custom'`);
      const legacy = { table: "secrets_vault_custom_v1", workspaceId: "ws", id: "custom",
        principalId: null, provider: null, serverId: null, aadVersion: 1 };
      assert.deepEqual(after, [{ ...before[0], kind: "vendor", revision: Number(before[0]!.revision) + 1,
        meta: after[0]!.meta }]);
      assert.deepEqual(meta(after[0]!), { category: "general", credentialType: "custom", worksFor: [],
        legacyAad: legacy, migration: { ...legacy, mappedId: "custom", mappedLabel: "Custom", previous } });
      await kernel.transaction(() => step.up(kernel, { note: () => {} }));
      assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault WHERE workspace_id='ws' AND id='custom'`), after);
    } finally { await kernel.close(); }
  });

  test(`${dialect}: a vendor without a provider gains no inferred binding from its label`, async () => {
    const { kernel } = await vaultFixture(dialect);
    try {
      await kernel.transaction(() => vaultStep.up(kernel, { note: () => {} }));
      await kernel.execute(sql`UPDATE secrets_vault SET provider=NULL,label='Vercel',meta='{}'
        WHERE workspace_id='ws' AND id='collision'`);
      await kernel.transaction(() => step.up(kernel, { note: () => {} }));
      const rows = await kernel.query<Row>(sql`SELECT kind,provider,label,revision,meta FROM secrets_vault
        WHERE workspace_id='ws' AND id='collision'`);
      assert.equal(rows.length, 1);
      assert.deepEqual({ ...rows[0], meta: meta(rows[0]!) }, { kind: "vendor", provider: null,
        label: "Vercel", revision: 2, meta: { credentialType: "vendor", worksFor: [] } });
    } finally { await kernel.close(); }
  });

  test(`${dialect}: data-only credential conversion preserves envelopes and identities and is idempotent`, async () => {
    const { kernel } = await vaultFixture(dialect);
    try {
      await kernel.transaction(() => vaultStep.up(kernel, { note: () => {} }));
      const [custom] = await kernel.query<Row>(sql`SELECT * FROM secrets_vault WHERE kind='custom'`);
      for (const [id, label] of [["case", "Vercel"], ["vendor", "github"], ["host", "github-pages"],
        ["dns", "name.com"], ["fly", "fly.io"], ["spaces", " Vercel"], ["nonexact", "Vercel production"], ["ambiguous", "github / vercel"]]) {
        await insertFixture(kernel, "secrets_vault", { ...custom, id, label, meta: JSON.stringify({ category: "general", baseUrl: "https://example.test", additionalHosts: [], username: null }) } as Parameters<typeof insertFixture>[2]);
      }
      const before = await kernel.query<Row>(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`);
      await kernel.transaction(() => step.up(kernel, { note: () => {} }));
      const after = await kernel.query<Row>(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`);
      assert.equal(after.length, before.length);
      for (const old of before) {
        const row = after.find(row => row.workspace_id === old.workspace_id && row.id === old.id)!;
        const { kind: _k, meta: _m, revision: _r, ...stable } = old;
        const { kind: _nk, meta: _nm, revision: _nr, ...actualStable } = row;
        assert.deepEqual(actualStable, stable);
        if (old.kind !== "custom" && old.kind !== "vendor") { assert.deepEqual(row, old); continue; }
        assert.equal(row.kind, "vendor");
        assert.equal(row.revision, Number(old.revision) + 1);
        assert.equal(meta(row).credentialType, old.kind);
        if (old.kind === "vendor") assert.deepEqual(meta(row).worksFor, [old.provider]);
      }
      for (const [id, expected] of [["case", ["vercel"]], ["vendor", ["github"]], ["host", ["github-pages"]],
        ["dns", []], ["fly", []], ["spaces", []], ["nonexact", []], ["ambiguous", []]] as const) {
        const row = after.find(row => row.id === id)!;
        assert.deepEqual(meta(row).worksFor, expected);
        assert.equal(meta(row).legacyAad.table, "secrets_vault_custom_v1");
        assert.equal(meta(row).migration.mappedId, id);
      }
      assert.equal(meta(after.find(row => row.id === "custom")!).legacyAad.table, "custom_credential_sets", "older AAD lineage survives");
      await kernel.transaction(() => step.up(kernel, { note: () => {} }));
      assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`), after);
    } finally { await kernel.close(); }
  });
  test(`${dialect}: runner transaction can roll back conversion`, async () => {
    const { kernel } = await vaultFixture(dialect);
    try {
      await kernel.transaction(() => vaultStep.up(kernel, { note: () => {} }));
      const before = await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`);
      await assert.rejects(kernel.transaction(async () => { await step.up(kernel, { note: () => {} }); throw new Error("rollback"); }), /rollback/);
      assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`), before);
    } finally { await kernel.close(); }
  });
}

test("SQLite: a stale credential revision refuses conversion and rolls back earlier writes before retry", async () => {
  const { kernel } = await vaultFixture("sqlite");
  const query = kernel.query.bind(kernel);
  try {
    await kernel.transaction(() => vaultStep.up(kernel, { note: () => {} }));
    const before = await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`);
    let conflicted = false;
    // Make the second CAS stale after the first conversion, using real database writes.
    kernel.query = async <Result>(statement: import("kysely").RawBuilder<Result>): Promise<Result[]> => {
      const compiled = await kernel.run(db => statement.compile(db));
      if (compiled.sql.startsWith("UPDATE secrets_vault SET kind='vendor',") && compiled.parameters.at(-2) === "custom") {
        assert.deepEqual(compiled.parameters.slice(-3), ["ws", "custom", 1]);
        await kernel.execute(sql`UPDATE secrets_vault SET revision=revision+1 WHERE workspace_id='ws' AND id='custom'`);
        conflicted = true;
      }
      return query(statement);
    };
    await assert.rejects(kernel.transaction(() => step.up(kernel, { note: () => {} })),
      { name: "Error", message: "credential unification revision conflict" });
    assert.equal(conflicted, true);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id,id`), before);
    kernel.query = query;
    await kernel.transaction(() => step.up(kernel, { note: () => {} }));
    assert.deepEqual(await kernel.query(sql`SELECT id,kind,revision FROM secrets_vault WHERE workspace_id='ws' AND id IN ('collision','custom') ORDER BY id`),
      [{ id: "collision", kind: "vendor", revision: 2 }, { id: "custom", kind: "vendor", revision: 2 }]);
  } finally {
    kernel.query = query;
    await kernel.close();
  }
});
