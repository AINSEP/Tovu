import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import type { VaultMeta } from "@jini-ai/core/contracts/vault";
import { InMemoryKeyring } from "../../webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { credentialScope, credentialVault } from "../vault-adapter.js";

const NOW = "2026-10-16T00:00:00.000Z";

function serviceFixture() {
  const vault = new InMemoryVaultRepo({});
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const required = { repo: { vault }, keyring, sealer, storageError: () => new Error("credential storage unavailable") };
  const scope = credentialScope({ workspaceId: "ws", kind: "vendor" });
  // New writes declare compatibility explicitly; legacy read defaults do not apply at creation.
  const input = { ...scope, provider: "host", label: "Backup", meta: { credentialType: "vendor", worksFor: ["host"], accountLabel: null }, expectedRevision: null, payload: { token: "private-token" } };
  return { vault, required, scope, input };
}

test("credential vault requires a repository and an injected generated id", async () => {
  const f = serviceFixture();
  assert.throws(() => credentialVault({ ...f.required, repo: {} }), { message: "Secrets vault: invalid-record" });
  await assert.rejects(credentialVault(f.required).put(f.input), { message: "Secrets vault: invalid-record" });
  assert.deepEqual(await f.vault.list(f.scope), []);
});
test("credential vault uses its default epoch clock and seals and opens through the configured ports", async () => {
  const f = serviceFixture();
  const service = credentialVault({ ...f.required, idGen: { newId: () => "generated" } }, {});
  const saved = await service.put(f.input);
  assert.equal(saved.id, "generated");
  assert.equal(saved.createdAt, "1970-01-01T00:00:00.000Z");
  assert.deepEqual((await service.get({ ...f.scope, id: saved.id }))?.payload, { token: "private-token" });
});
test("credential vault rejects new records missing credentialType or worksFor with invalid-meta", async () => {
  const f = serviceFixture();
  const service = credentialVault(f.required);
  const incompleteMetadata: VaultMeta[] = [
    { accountLabel: null },
    { accountLabel: null, worksFor: ["host"] },
    { accountLabel: null, credentialType: "vendor" },
  ];
  for (const meta of incompleteMetadata) {
    await assert.rejects(service.put({ ...f.input, id: "incomplete", meta }), {
      name: "VaultError", message: "Secrets vault: invalid-meta", code: "invalid-meta",
    });
    assert.equal(await f.vault.find({ workspaceId: "ws", id: "incomplete" }), null);
  }
});
test("credential vault accepts source-control ownership and the supplied clock", async () => {
  const f = serviceFixture();
  const scope = credentialScope({ workspaceId: "ws", kind: "source-control" });
  const service = credentialVault({ ...f.required, clock: { nowMs: () => Date.parse(NOW) } });
  // Source-control keeps its own metadata contract rather than inheriting vendor subtype fields.
  const saved = await service.put({ ...f.input, ...scope, id: "source", meta: { accountLabel: null } });
  assert.equal(saved.createdAt, NOW);
  assert.deepEqual((await service.get({ ...scope, id: "source" }))?.payload, { token: "private-token" });
});
// The legacy custom kind is an authorized compatibility scope, so use a store-only kind here.
for (const patch of [{ kind: "media-provider" }, { ownerKey: "foreign" }, { principalId: "foreign" }] as const) {
  test(`credential vault refuses foreign ${Object.keys(patch)[0]}`, async () => {
    const f = serviceFixture();
    await assert.rejects(credentialVault(f.required).get({ ...f.scope, ...patch, id: "missing" }), { message: "Secrets vault: context" });
  });
}
test("credential vault returns null for missing legacy custom records and rejects new custom-kind creation", async () => {
  const f = serviceFixture();
  const scope = credentialScope({ workspaceId: "ws", kind: "custom" });
  const service = credentialVault(f.required);
  assert.equal(await service.get({ ...scope, id: "missing" }), null);
  await assert.rejects(service.put({ ...f.input, ...scope, id: "custom", provider: null,
    meta: { credentialType: "custom", worksFor: [], category: "general" } }), {
    name: "VaultError", message: "Secrets vault: context", code: "context",
  });
  assert.deepEqual(await f.vault.list(scope), []);
});
for (const failure of ["missing-keyring", "active-key", "seal", "open"] as const) {
  test(`credential vault ${failure} errors expose only the feature storage error`, async t => {
    const f = serviceFixture();
    await credentialVault(f.required).put({ ...f.input, id: "existing" });
    const fail = async (): Promise<never> => { throw new Error("sensitive crypto failure"); };
    if (failure === "active-key") t.mock.method(f.required.keyring, "activeKey", fail);
    const required = { ...f.required,
      ...(failure === "missing-keyring" ? { keyring: undefined } : {}),
      sealer: { seal: failure === "seal" ? fail : f.required.sealer.seal.bind(f.required.sealer), open: failure === "open" ? fail : f.required.sealer.open.bind(f.required.sealer) },
    };
    const service = credentialVault(required);
    await assert.rejects(failure === "open" ? service.get({ ...f.scope, id: "existing" }) : service.put({ ...f.input, id: "new" }), { message: "credential storage unavailable" });
    assert.equal(await f.vault.find({ workspaceId: "ws", id: "new" }), null);
  });
}
