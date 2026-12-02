import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { VaultRecord } from "@jini-ai/core/contracts/vault";
import { credentialViewFields, credentialWriteFields } from "../credential-store-fields.js";

// A real persisted record supplies envelope/revision types without duplicating the vault schema.
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { assistantVaultContext, createAssistantVault } from "../assistant-vault.js";

async function savedCredential(_required: Record<string, never>, _options = {}): Promise<VaultRecord> {
  const repo = new InMemoryVaultRepo({});
  const context = assistantVaultContext({ workspaceId: "fields-workspace", kind: "personal-execution", principalId: "fields-owner" });
  const keyring = new InMemoryKeyring();
  const vault = createAssistantVault({ repo, context, keyring, sealer: new AesGcmSecretSealer({ keyring }),
    clock: { nowMs: () => Date.parse("2026-08-04T00:00:00.000Z"), nowIso: () => "2026-08-04T00:00:00.000Z" } });
  await vault.put({ ...context, expectedRevision: null, provider: "google", label: "", meta: {}, payload: { apiKey: "private-key-4321" } });
  const record = await repo.findOne(context);
  assert.ok(record);
  return record;
}

test("credential views distinguish absent settings, a sealed key without a readable hint, and a readable hint", async () => {
  assert.deepEqual(credentialViewFields({ record: null }), { isSet: false, masked: null, tokenHint: null, updatedAt: null });
  const record = await savedCredential({});
  const hint = { last4: "4321", length: 16 };
  assert.deepEqual(credentialViewFields({ record }), {
    isSet: true, masked: null, tokenHint: null, updatedAt: "2026-08-04T00:00:00.000Z",
  });
  assert.deepEqual(credentialViewFields({ record, tokenHint: hint }), {
    isSet: true, masked: "••••4321", tokenHint: hint, updatedAt: "2026-08-04T00:00:00.000Z",
  });
  assert.deepEqual(credentialViewFields({ record: { ...record, sealed: null } }), {
    isSet: false, masked: null, tokenHint: null, updatedAt: "2026-08-04T00:00:00.000Z",
  });
});

test("an omitted key creates a keyless singleton but preserves an existing envelope and CAS identity", async () => {
  assert.deepEqual(credentialWriteFields({ existing: null, apiKey: undefined }), {
    expectedRevision: null, label: "", payload: null,
  });
  const stored = await savedCredential({});
  const existing = { ...stored, label: "Retained label", revision: 7 };
  const before = structuredClone(existing);
  assert.deepEqual(credentialWriteFields({ existing, apiKey: undefined }), {
    id: 'vault:["personal-execution","fields-owner"]', expectedRevision: 7, label: "Retained label", payload: undefined,
  });
  assert.deepEqual(existing, before);
});

test("replacement keys carry the new payload and hint while preserving an existing CAS revision", async () => {
  const existing = { ...await savedCredential({}), revision: 7 };
  const before = structuredClone(existing);
  assert.deepEqual(credentialWriteFields({ existing, apiKey: "replacement-9876" }), {
    id: 'vault:["personal-execution","fields-owner"]', expectedRevision: 7, label: "",
    payload: { apiKey: "replacement-9876" }, hintToken: "replacement-9876",
  });
  assert.deepEqual(credentialWriteFields({ existing: null, apiKey: "first-1234" }), {
    expectedRevision: null, label: "", payload: { apiKey: "first-1234" }, hintToken: "first-1234",
  });
  assert.deepEqual(existing, before);
});
