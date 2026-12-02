import assert from "node:assert/strict";
import test from "node:test";
import type { VaultMeta, VaultRecord } from "@jini-ai/core/contracts/vault";
import { legacyContext } from "../vault-boot.js";
import { recoveryAad } from "../site-key-recovery.js";

const lineage = {
  table: "media_provider_credentials", workspaceId: "workspace-lineage", id: "fal",
  principalId: null, provider: "fal", serverId: null, aadVersion: 1,
};

function recordWithMeta({ meta }: { meta: VaultMeta }, _options = {}): VaultRecord {
  return {
    id: "media-fal", workspaceId: "workspace-lineage", kind: "media-provider", ownerKey: "tovu",
    principalId: null, provider: "fal", binding: null, label: "Image provider", isDefault: true,
    revision: 1, meta, sealed: null, last4: null, tokenLength: null,
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
  };
}

test("a current vault record has no legacy context even if it retains migration provenance", () => {
  assert.equal(legacyContext({ record: recordWithMeta({ meta: { migration: { mappedId: "old-id" } } }) }), null);
});

for (const nullable of [
  { principalId: null, provider: null, serverId: null },
  { principalId: "principal-old", provider: "provider-old", serverId: "server-old" },
]) {
  test(`legacy lineage preserves nullable identities: ${JSON.stringify(nullable)}`, () => {
    const value = { ...lineage, ...nullable };
    const record = recordWithMeta({ meta: { legacyAad: value, migration: { ...value, mappedId: "media-fal" } } });
    assert.deepEqual(legacyContext({ record }), {
      table: "media_provider_credentials", workspaceId: "workspace-lineage", id: "fal", aadVersion: 1, ...nullable,
    });
  });
}

for (const field of ["legacyAad", "migration"] as const) {
  for (const value of [null, [], "not-an-object", 17]) {
    test(`boot and recovery refuse non-object ${field}: ${JSON.stringify(value)}`, () => {
      const record = recordWithMeta({ meta: {
        legacyAad: lineage, migration: { ...lineage, mappedId: "media-fal" }, [field]: value,
      } });
      const expected = { name: "Error", message: "vault normalization: invalid-meta" };
      assert.throws(() => legacyContext({ record }), expected);
      assert.throws(() => recoveryAad({ record }), expected);
    });
  }
}

for (const [field, value] of [
  ["table", 7], ["workspaceId", null], ["id", false], ["aadVersion", "1"],
  ["principalId", 42], ["provider", {}], ["serverId", []],
] as const) {
  test(`boot and recovery refuse malformed legacy identity ${field} even when migration agrees`, () => {
    const invalid = { ...lineage, [field]: value };
    const record = recordWithMeta({ meta: { legacyAad: invalid, migration: { ...invalid, mappedId: "media-fal" } } });
    const expected = { name: "Error", message: "vault normalization: invalid-meta" };
    assert.throws(() => legacyContext({ record }), expected);
    assert.throws(() => recoveryAad({ record }), expected);
  });
}

for (const field of ["table", "workspaceId", "id", "principalId", "provider", "serverId", "aadVersion", "mappedId"] as const) {
  test(`boot and recovery refuse a migration mismatch in ${field}`, () => {
    const migration = { ...lineage, mappedId: "media-fal", [field]: field === "aadVersion" ? 2 : "different" };
    const record = recordWithMeta({ meta: { legacyAad: lineage, migration } });
    const expected = { name: "Error", message: "vault normalization: invalid-meta" };
    assert.throws(() => legacyContext({ record }), expected);
    assert.throws(() => recoveryAad({ record }), expected);
  });
}
