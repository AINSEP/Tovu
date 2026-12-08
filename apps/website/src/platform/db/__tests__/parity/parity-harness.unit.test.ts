import assert from "node:assert/strict";
import test from "node:test";
import { assertPostgresVaultPlanIndexed, CURRENT_SRC, expectedTranscript, loadParityMedia, loadParityModules, outcome, project, unordered,
  type Outcome, type ParityDelta, type Transcript } from "./parity-harness.js";

/** Driver plans have two supported wire shapes: QUERY PLAN can be parsed JSON or a JSON string. */
function postgresPlan({ node }: { node: Record<string, unknown> }, { encoded = false }: { encoded?: boolean } = {}): string {
  const queryPlan = [{ Plan: node }];
  return JSON.stringify([{ "QUERY PLAN": encoded ? JSON.stringify(queryPlan) : queryPlan }]);
}

test("current media parity uses the packaged store with the current workspace argument", async () => {
  const media = await loadParityMedia({ root: CURRENT_SRC });
  const workspaces: string[] = [];
  const repo = { listByWorkspaceId: async ({ workspaceId }: { workspaceId: string }) => {
    workspaces.push(workspaceId);
    return [];
  } };
  assert.deepEqual(await media.getMediaProviderCredentials({ repo }, { workspaceId: "ws-parity" }), {});
  assert.deepEqual(workspaces, ["ws-parity"]);
});

test("the current parity modules load the host external MCP adapter and published user purge", async () => {
  const modules = await loadParityModules(CURRENT_SRC);
  assert.equal(typeof modules.mcpRepo.SqliteExternalMcpServerRepo, "function");
  assert.equal(typeof modules.userPurge.KernelUserPurge, "function");
});

test("projection keeps consumer values and recursively removes sealed bytes, bookkeeping and callbacks", () => {
  const value = {
    when: new Date("2026-10-11T12:34:56.000Z"),
    rows: new Map([["credential", { id: "credential", token: "decrypted-token", revision: 9,
      sealed: { ciphertext: "secret" }, sealedKeyId: "key", sealedCiphertext: "bytes", sealedNonce: "nonce", sealedAlg: "alg",
      ciphertext: "bytes", nonce: "nonce", keyId: "key", alg: "alg", aadVersion: 1, oauthAadVersion: 1,
      oauthSealed: { ciphertext: "oauth" }, oauthSealedKeyId: "key", oauthSealedCiphertext: "bytes",
      oauthSealedNonce: "nonce", oauthSealedAlg: "alg", vault: { private: true }, admissionRevision: "hash",
      absent: undefined, callback: String }]]),
    scalars: [null, false, 0, "", "label"],
  };
  assert.deepEqual(project(value), {
    when: "2026-10-11T12:34:56.000Z", rows: { credential: { id: "credential", token: "decrypted-token" } },
    scalars: [null, false, 0, "", "label"],
  });
  assert.equal(value.rows.get("credential")?.sealedCiphertext, "bytes", "projection must not erase the input record");
  assert.equal(value.when instanceof Date, true);
});

test("outcomes preserve falsy successes and normalize only nullish successes to null", async () => {
  const cases: [unknown, Outcome][] = [
    [undefined, { ok: null }], [null, { ok: null }], [false, { ok: false }], [0, { ok: 0 }], ["", { ok: "" }],
    [{ id: "row", sealedCiphertext: "hidden" }, { ok: { id: "row" } }],
  ];
  for (const [value, expected] of cases) assert.deepEqual(await outcome(async () => value), expected);
});

test("outcomes distinguish Error subclasses, synchronous thrown values and rejected non-Error values", async () => {
  assert.deepEqual(await outcome(async () => { throw new TypeError("invalid credential"); }), { error: "TypeError" });
  assert.deepEqual(await outcome(() => { throw "offline"; }), { error: "string" });
  assert.deepEqual(await outcome(() => Promise.reject(17)), { error: "number" });
});

test("reviewed deltas apply only to matching keys and transcript, in order, without mutating the golden", () => {
  const golden: Transcript = { selected: { ok: { count: 1 } }, untouched: { error: "TypeError" } };
  const calls: Outcome[] = [];
  const deltas: ParityDelta[] = [
    { transcript: "write", keys: /^selected$/, before: "1", after: "99", reason: "other transcript",
      apply: () => ({ ok: { count: 99 } }) },
    { transcript: "read", keys: /^absent$/, before: "1", after: "98", reason: "other key",
      apply: () => ({ ok: { count: 98 } }) },
    { transcript: "read", keys: /^selected$/, before: "1", after: "2", reason: "first change",
      apply: (previous) => { calls.push(previous); return { ok: { count: 2 } }; } },
    { transcript: "read", keys: /^selected$/, before: "2", after: "3", reason: "second change",
      apply: (previous) => { calls.push(previous); return { ok: { count: 3 } }; } },
  ];
  const result = expectedTranscript(golden, "read", deltas);
  assert.deepEqual(result, { selected: { ok: { count: 3 } }, untouched: { error: "TypeError" } });
  assert.deepEqual(calls, [{ ok: { count: 1 } }, { ok: { count: 2 } }]);
  assert.deepEqual(golden, { selected: { ok: { count: 1 } }, untouched: { error: "TypeError" } });
  assert.notEqual(result.untouched, golden.untouched, "even unchanged outcomes belong to the copy");
  assert.deepEqual(expectedTranscript(golden, "read", []), golden);
});

test("custom read deltas restore only the legacy custom login and add compatibility without mutating input rows", () => {
  const golden: Transcript = {
    "custom.list@ws": { ok: [{ id: "other", username: null }, { id: "custom", username: null }] },
    "custom.list@ws2": { ok: [{ id: "custom-ws2", username: "second" }] },
  };
  assert.deepEqual(expectedTranscript(golden, "read"), {
    "custom.list@ws": { ok: [
      { id: "other", username: null, credentialType: "custom", worksFor: [] },
      { id: "custom", username: "login", credentialType: "custom", worksFor: [] },
    ] },
    "custom.list@ws2": { ok: [{ id: "custom-ws2", username: "second", credentialType: "custom", worksFor: [] }] },
  });
  assert.deepEqual(golden["custom.list@ws"], { ok: [{ id: "other", username: null }, { id: "custom", username: null }] });
});

test("vendor compatibility deltas derive host defaults separately for default and nondefault rows", () => {
  assert.deepEqual(expectedTranscript({ "vendor.list@ws": { ok: [
    { id: "a", vendorId: "vendor-a", providerId: "host-a", isDefault: false },
    { id: "b", vendorId: "vendor-b", providerId: "host-b", isDefault: true },
  ] } }, "read"), { "vendor.list@ws": { ok: [
    { id: "a", vendorId: "vendor-a", providerId: "host-a", isDefault: false,
      credentialType: "vendor", worksFor: ["vendor-a"], publishHosts: ["host-a"], defaultFor: [] },
    { id: "b", vendorId: "vendor-b", providerId: "host-b", isDefault: true,
      credentialType: "vendor", worksFor: ["vendor-b"], publishHosts: ["host-b"], defaultFor: ["host-b"] },
  ] } });
});

test("write deltas compose summary hints and compatibility while preserving error outcomes", () => {
  assert.deepEqual(expectedTranscript({
    "custom.3.rename": { ok: { id: "ops", label: "Renamed" } },
    "custom.6.clear-username": { error: "CredentialInputError" },
    "vendor.1.create-default": { ok: { id: "v", vendorId: "vendor", providerId: "host", isDefault: false } },
  }, "write"), {
    "custom.3.rename": { ok: { id: "ops", label: "Renamed", tokenHint: { length: 20, last4: "7890" }, credentialType: "custom", worksFor: [] } },
    "custom.6.clear-username": { error: "CredentialInputError" },
    "vendor.1.create-default": { ok: { id: "v", vendorId: "vendor", providerId: "host", isDefault: false,
      credentialType: "vendor", worksFor: ["vendor"], publishHosts: ["host"], defaultFor: [] } },
  });
});

test("destination hint deltas handle missing settings and remove only the hint from present settings", () => {
  const golden: Transcript = {
    "destination.get@ws": { ok: { host: "db.example", tokenHint: { last4: "host" } } },
    "destination.get@ws-empty": { ok: null },
    "destination.get@ws2": { error: "DecryptError" },
  };
  assert.deepEqual(expectedTranscript(golden, "read"), {
    "destination.get@ws": { ok: { host: "db.example" } },
    "destination.get@ws-empty": { ok: null }, "destination.get@ws2": { error: "DecryptError" },
  });
  assert.deepEqual(golden["destination.get@ws"], { ok: { host: "db.example", tokenHint: { last4: "host" } } });
});

test("unordered comparison canonicalizes every three-row permutation and nested lists without erasing duplicates", () => {
  const a = { id: "a", scopes: ["write", "read"] };
  const b = { id: "b", scopes: ["other"] };
  const c = { id: "c", scopes: [] };
  for (const rows of [[c, b, a], [c, a, b], [b, c, a], [b, a, c], [a, c, b], [a, b, c]]) {
    const input = { ok: { rows, empty: null, enabled: false } };
    const before = structuredClone(input);
    assert.deepEqual(unordered(input), { ok: { rows: [
      { id: "a", scopes: ["read", "write"] }, { id: "b", scopes: ["other"] }, { id: "c", scopes: [] },
    ], empty: null, enabled: false } });
    assert.deepEqual(input, before);
  }
  assert.deepEqual(unordered(["b", "a", "b"]), ["a", "b", "b"]);
});

test("plan guard accepts index, index-only and bitmap paths in both driver wire formats and rejects a missing vault", () => {
  const nodes = [
    { "Node Type": "Index Scan", "Relation Name": "secrets_vault", "Index Name": "secrets_vault_default" },
    { "Node Type": "Index Only Scan", "Relation Name": "secrets_vault", "Index Name": "secrets_vault_scope" },
    { "Node Type": "Bitmap Heap Scan", "Relation Name": "secrets_vault", Plans: [
      { "Node Type": "Bitmap Index Scan", "Index Name": "secrets_vault_scope" },
    ] },
  ];
  for (const node of nodes) {
    for (const encoded of [false, true]) {
      assertPostgresVaultPlanIndexed(postgresPlan({ node }, { encoded }), "valid fixture");
    }
  }
  assert.throws(() => assertPostgresVaultPlanIndexed(postgresPlan({
    node: { "Node Type": "Index Scan", "Relation Name": "other", "Index Name": "other_idx" },
  }), "missing fixture"), { code: "ERR_ASSERTION", message: /^no secrets_vault node in plan\nmissing fixture$/ });
});

test("plan guard rejects a nested vault sequential scan even when another vault read uses an index", () => {
  const plan = postgresPlan({ node: { "Node Type": "Nested Loop", Plans: [
    { "Node Type": "Index Scan", "Relation Name": "secrets_vault", "Index Name": "secrets_vault_scope" },
    { "Node Type": "Seq Scan", "Relation Name": "secrets_vault" },
  ] } }, { encoded: true });
  assert.throws(() => assertPostgresVaultPlanIndexed(plan, "mixed fixture"), {
    code: "ERR_ASSERTION", message: /^Seq Scan on secrets_vault\nmixed fixture$/,
  });
});

test("plan guard permits unrelated sequential scans but refuses a vault heap scan with no index search", () => {
  assertPostgresVaultPlanIndexed(postgresPlan({ node: { "Node Type": "Nested Loop", Plans: [
    { "Node Type": "Seq Scan", "Relation Name": "other" },
    { "Node Type": "Index Scan", "Relation Name": "secrets_vault" },
  ] } }), "unrelated scan fixture");
  assert.throws(() => assertPostgresVaultPlanIndexed(postgresPlan({ node: {
    "Node Type": "Bitmap Heap Scan", "Relation Name": "secrets_vault",
  } }), "heap fixture"), { code: "ERR_ASSERTION", message: /^no index search on secrets_vault\nheap fixture$/ });
});
