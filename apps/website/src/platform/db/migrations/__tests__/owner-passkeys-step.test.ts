import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";

import { eachDialect } from "../../kernel/__tests__/dialect-matrix.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { ownerPasskeys } from "../0041_owner_passkeys.js";
import { runMigrations } from "../runner.js";

for (const adapter of eachDialect({ tables: ["owner_passkeys"], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] 0041 scopes credential uniqueness to a workspace and preserves large counters on rerun`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    await kernel.execute(sql`DROP TABLE owner_passkeys`);
    const step = ownerPasskeys({ checksum: "d".repeat(64) }, {});
    const options = { ledgerTable: "passkeys_test_migrations" };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, ["0041_owner_passkeys"]);
    await kernel.execute(sql`INSERT INTO owner_passkeys VALUES
      ('a', 'owner', 'credential', 'public-a', 4294967295, 'a.example'),
      ('b', 'other', 'credential', 'public-b', 12, 'b.example'),
      ('a', 'owner', 'second', 'public-c', 23, 'a.example')`);
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_passkeys VALUES
      ('a', 'different-owner', 'credential', 'replacement', 0, 'a.example')`), {
      code: adapter.dialect === "sqlite" ? "SQLITE_CONSTRAINT_PRIMARYKEY" : "23505",
      message: adapter.dialect === "sqlite"
        ? "UNIQUE constraint failed: owner_passkeys.workspace_id, owner_passkeys.credential_id"
        : 'duplicate key value violates unique constraint "owner_passkeys_workspace_credential_pk"',
    });
    await assert.rejects(kernel.execute(sql`INSERT INTO owner_passkeys VALUES
      ('a', 'owner', 'missing-public-key', NULL, 0, 'a.example')`), {
      code: adapter.dialect === "sqlite" ? "SQLITE_CONSTRAINT_NOTNULL" : "23502",
      message: /(?:NOT NULL constraint failed: owner_passkeys.public_key|null value in column "public_key")/,
    });
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, []);
    assert.deepEqual(await kernel.query(sql`SELECT workspace_id, principal_id, credential_id, public_key,
      CAST(counter AS text) AS counter, rp_id FROM owner_passkeys ORDER BY workspace_id, credential_id`), [
      { workspace_id: "a", principal_id: "owner", credential_id: "credential", public_key: "public-a", counter: "4294967295", rp_id: "a.example" },
      { workspace_id: "a", principal_id: "owner", credential_id: "second", public_key: "public-c", counter: "23", rp_id: "a.example" },
      { workspace_id: "b", principal_id: "other", credential_id: "credential", public_key: "public-b", counter: "12", rp_id: "b.example" },
    ]);
    assert.deepEqual(await kernel.query(sql`SELECT id, checksum FROM passkeys_test_migrations`),
      [{ id: "0041_owner_passkeys", checksum: "d".repeat(64) }]);
  });
}
