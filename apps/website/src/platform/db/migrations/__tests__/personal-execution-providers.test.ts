import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import { InMemoryKeyring } from "@jini-ai/platform/secrets/testing";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import type { ContentKernel } from "../../content-kernel.js";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { SqlAdminExecutionCredentialRepo } from "#src/assistant/execution-credential-repo";
import { deleteExecutionCredential, getExecutionCredential, resolveExecutionCredential, setExecutionCredential } from "#src/assistant/execution-credential-store";
import { CONTENT_MIGRATIONS } from "../index.js";
import { runMigrations } from "../runner.js";
import { insertFixture, stamp } from "./secrets-vault.fixture.js";

const scope = { workspaceId: "workspace", principalId: "person" };
const first = { ...scope, providerId: "example-one" };
const second = { ...scope, providerId: "example-two" };
const clock = { nowMs: () => Date.parse(stamp) };
const firstKey = ["fixture", "first", "key"].join("-");
const secondKey = ["fixture", "second", "key"].join("-");
const stepId = "0052_personal_execution_providers";

for (const dialect of ["sqlite", "postgres"] as const) {
  test(`[${dialect}] provider slots preserve the existing sealed credential during upgrade`, async t => {
    const kernel = dialect === "sqlite" ? openMemorySqliteKernel<unknown>() : openPgliteKernel<unknown>();
    t.after(() => kernel.close());
    const previous = CONTENT_MIGRATIONS.filter(step => step.id < stepId);
    await runMigrations({ kernel, steps: previous });
    await insertFixture(kernel, "workspaces", { id: scope.workspaceId, name: "Site", slug: "site", created_at: stamp });
    await insertFixture(kernel, "principals", {
      id: scope.principalId, workspace_id: scope.workspaceId, kind: "user", display_name: "Admin", status: "active", created_at: stamp,
    });
    const repo = new SqlAdminExecutionCredentialRepo(kernel as unknown as ContentKernel);
    const keyring = new InMemoryKeyring({ hkdfSalt: "execution-provider-test" });
    const sealer = new AesGcmSecretSealer({ keyring });
    const deps = { repo, keyring, sealer, clock };
    await setExecutionCredential(deps, { ...first, apiKey: firstKey, model: "one" });
    // The old adapter could persist a row without its default bit set.
    await kernel.execute(sql`UPDATE secrets_vault SET is_default = false WHERE kind = 'personal-execution'`);
    const envelopeBefore = async () => kernel.query(sql`SELECT id, sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg
      FROM secrets_vault WHERE provider = 'example-one' AND kind = 'personal-execution'`);
    const before = await envelopeBefore();
    assert.equal(before.length, 1);

    assert.deepEqual((await runMigrations({ kernel, steps: CONTENT_MIGRATIONS })).applied, [stepId]);
    assert.deepEqual(await envelopeBefore(), before);
    assert.ok((await resolveExecutionCredential({ deps, input: scope }))?.apiKey === firstKey, "The initial active provider resolves to the first saved key");
    await setExecutionCredential(deps, { ...second, apiKey: secondKey, protocol: "openai", model: "two" });
    assert.ok((await resolveExecutionCredential({ deps, input: first }))?.apiKey === firstKey, "The explicitly selected first provider resolves to its own saved key");
    assert.ok((await resolveExecutionCredential({ deps, input: scope }))?.apiKey === secondKey, "Switching the active provider resolves the second saved key");
    assert.deepEqual(await envelopeBefore(), before);

    await deleteExecutionCredential({ deps, ...first });
    assert.equal((await getExecutionCredential(deps, first)).isSet, false);
    assert.ok((await resolveExecutionCredential({ deps, input: second }))?.apiKey === secondKey, "The explicitly selected second provider resolves to its own saved key");
    assert.deepEqual((await runMigrations({ kernel, steps: CONTENT_MIGRATIONS })).applied, []);

    // A full-row settings write must switch providers without replacing the previous row.
    const saved = await repo.findByWorkspaceAndPrincipal(scope);
    assert.ok(saved, "The saved configuration can be read after writing");
    await repo.upsert({ ...saved, providerId: null, model: "custom", sealed: null, masked: null, aadVersion: 0 });
    assert.equal((await getExecutionCredential(deps, scope)).model, "custom");
    assert.ok((await resolveExecutionCredential({ deps, input: second }))?.apiKey === secondKey, "Changing the configuration preserves the second provider key");
    await repo.upsert({ ...saved, model: "revised" });
    assert.equal((await getExecutionCredential(deps, scope)).model, "revised");
    assert.equal((await getExecutionCredential(deps, { ...scope, providerId: null })).model, "custom");
    assert.ok((await resolveExecutionCredential({ deps, input: second }))?.apiKey === secondKey, "The subsequent update still preserves the second provider key");
  });
}
