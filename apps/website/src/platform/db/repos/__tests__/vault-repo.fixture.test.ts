import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";
import { listTables } from "@jini-ai/db/kernel";

import type { ContentKernel } from "../../content-kernel.js";
import { vaultFixture } from "../../migrations/__tests__/secrets-vault.fixture.js";
import { ensureVaultRepoFixture } from "./vault-repo.fixture.js";

test("vault repo setup migrates a pre-vault database and a second setup preserves saved changes", async t => {
  const fixture = await vaultFixture("sqlite");
  const kernel = fixture.kernel as unknown as ContentKernel;
  t.after(() => kernel.close());
  assert.equal((await listTables({ kernel })).includes("secrets_vault"), false);

  await ensureVaultRepoFixture({ kernel });
  assert.deepEqual(await kernel.query(sql`SELECT workspace_id, id, kind, provider, label
    FROM secrets_vault WHERE workspace_id = 'ws' AND id = 'source'`), [{
    workspace_id: "ws", id: "source", kind: "source-control", provider: "source-test", label: "Source",
  }]);
  await kernel.execute(sql`UPDATE secrets_vault SET label = 'Renamed after setup'
    WHERE workspace_id = 'ws' AND id = 'source'`);
  const before = await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id, id`);
  await ensureVaultRepoFixture({ kernel });
  assert.deepEqual(await kernel.query(sql`SELECT * FROM secrets_vault ORDER BY workspace_id, id`), before);
  assert.deepEqual(await kernel.query(sql`SELECT label FROM secrets_vault
    WHERE workspace_id = 'ws' AND id = 'source'`), [{ label: "Renamed after setup" }]);
});

test("vault repo setup rolls back copied secrets and schema changes if migration refuses a child table", async t => {
  const fixture = await vaultFixture("sqlite");
  const kernel = fixture.kernel as unknown as ContentKernel;
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE unexpected_mcp_child (
    workspace_id text NOT NULL, server_id text NOT NULL,
    FOREIGN KEY (workspace_id, server_id) REFERENCES external_mcp_servers(workspace_id, server_id))`);
  await kernel.execute(sql`INSERT INTO unexpected_mcp_child VALUES ('ws', 'server')`);
  const before = await kernel.query(sql`SELECT * FROM source_control_credential_sets`);

  await assert.rejects(ensureVaultRepoFixture({ kernel }), {
    name: "Error", message: "secrets vault: unsupported MCP child table; preserve before rebuilding",
  });
  assert.equal((await listTables({ kernel })).includes("secrets_vault"), false);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM source_control_credential_sets`), before);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM unexpected_mcp_child`), [{ workspace_id: "ws", server_id: "server" }]);

  await kernel.execute(sql`DROP TABLE unexpected_mcp_child`);
  await ensureVaultRepoFixture({ kernel });
  assert.deepEqual(await kernel.query(sql`SELECT label FROM secrets_vault
    WHERE workspace_id = 'ws' AND id = 'source'`), [{ label: "Source" }]);
});
