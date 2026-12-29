import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryVaultRepo } from "@jini-ai/platform/secrets/credential-sets";
import { attachedOnlyVault } from "@jini-ai/user-management/project-keys/attached-vault";
import { fakeAttachments, vaultRow } from "./helpers.js";
import { attachedVaultPolicy } from "#src/features/project-keys/vault-policy";

const query = { workspaceId: "project", kind: "vendor" as const, ownerKey: "tovu", principalId: null, provider: "host" };
test("attached inventory includes nondefaults while the vault default remains the stored default", async () => {
  const vault = new InMemoryVaultRepo({}); const attachments = fakeAttachments();
  await vault.put({ record: vaultRow(), expectedRevision: null });
  await vault.put({ record: { ...vaultRow({ id: "key-b" }), label: "B", isDefault: false }, expectedRevision: null });
  await attachments.attach({ siteId: "site-a", siteName: "A", keyId: "key-b" });
  const view = attachedOnlyVault({ vault, attachments, siteId: "site-a", policy: attachedVaultPolicy });
  assert.deepEqual((await view.list(query)).map(row => row.id), ['key-b']);
  assert.equal((await view.findDefault!(query))?.id, "key-b");
  assert.equal((await vault.findDefault(query))?.id, "key-a", "selection never mutates project defaults");
  await vault.put({ record: { ...vaultRow({ id: "key-c" }), label: "C", isDefault: false }, expectedRevision: null });
  await attachments.attach({ siteId: "site-a", siteName: "A", keyId: "key-c" });
  assert.deepEqual((await view.list(query)).map(row => row.id), ['key-b', 'key-c']);
  assert.equal(await view.findDefault!(query), null);
  await attachments.attach({ siteId: "site-a", siteName: "A", keyId: "key-a" });
  assert.equal((await view.findDefault!(query))?.id, "key-a");
});
test("unattached writes stay hidden; attachment, isolation and detach apply to every read immediately", async () => {
  const vault = new InMemoryVaultRepo({});
  const attachments = fakeAttachments();
  const a = attachedOnlyVault({ vault, siteId: "site-a", attachments, policy: attachedVaultPolicy });
  const b = attachedOnlyVault({ vault, siteId: "site-b", attachments, policy: attachedVaultPolicy });
  await assert.rejects(a.put({ record: vaultRow(), expectedRevision: null }));
  const record = await vault.put({ record: vaultRow(), expectedRevision: null });
  assert.equal(record.id, "key-a");
  const key = { workspaceId: "project", id: record.id };
  assert.equal(await a.find(key), null);
  assert.deepEqual(await a.list(query), []);
  assert.equal(await a.findDefault!(query), null);
  assert.equal(await a.findOne!({ ...query }), null);
  await attachments.attach({ siteId: "site-a", keyId: record.id, siteName: "A" });
  assert.equal((await a.find(key))?.id, record.id);
  assert.equal((await a.findDefault!(query))?.id, record.id);
  assert.equal((await a.findOne!(query))?.id, record.id);
  assert.deepEqual((await a.list(query)).map(row => row.id), [record.id]);
  assert.equal(await b.find(key), null);
  await attachments.detach({ siteId: "site-a", keyId: record.id });
  assert.equal(await a.find(key), null);
  assert.equal(await a.findDefault!(query), null);
  assert.equal(await a.findOne!(query), null);
  assert.deepEqual(await a.list(query), []);
  const missing = attachedOnlyVault({ vault, siteId: "", attachments, policy: attachedVaultPolicy });
  assert.equal(await missing.find(key), null);
});

test("failed shared-key reads keep class and code while withholding secret messages", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { logs.push(args); });
  const failure = () => { throw Object.assign(new Error("boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"), { code: "EIO" }); };
  const attachments = { ...fakeAttachments(), isAttached: async () => failure(), keyForLabel: async () => failure() };
  const view = attachedOnlyVault({ vault: new InMemoryVaultRepo({}), siteId: "site-a", attachments, policy: attachedVaultPolicy });
  // A failed read is an error, not "no such key": answering null would look like a detached key.
  const unreadable = { name: "Error", message: "Could not read the attached key." };
  await assert.rejects(view.find({ workspaceId: "project", id: "key-a" }), unreadable);
  assert.ok(view.findByLabel);
  await assert.rejects(view.findByLabel({ workspaceId: "project", label: "name" }), unreadable);
  assert.equal(logs.length, 2);
  assert.match(logs[0]?.join(" ") ?? "", /P25_SHARED_READ_FAILED/);
  assert.match(logs[1]?.join(" ") ?? "", /P25_SHARED_LABEL_READ_FAILED/);
  for (const args of logs) {
    const line = args.join(" ");
    assert.match(line, /Error/);
    assert.match(line, /EIO/);
    assert.doesNotMatch(line, /boom|SECRETSECRETSECRETSECRET/);
  }
});

test("a failed grant inventory hides existing keys and reports only the fixed recovery diagnostic", async (t) => {
  const vault = new InMemoryVaultRepo({});
  const attachments = fakeAttachments();
  await vault.put({ record: vaultRow(), expectedRevision: null });
  await attachments.attach({ siteId: "site-a", siteName: "A", keyId: "key-a" });
  const view = attachedOnlyVault({ vault, siteId: "site-a", attachments, policy: attachedVaultPolicy });
  assert.deepEqual((await view.list(query)).map(row => row.id), ["key-a"]);
  const warnings: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
  const requestedSites: string[] = [];
  t.mock.method(attachments, "keysFor", async ({ siteId }: { siteId: string }) => {
    requestedSites.push(siteId);
    throw new Error("private credential attachment detail");
  });

  assert.deepEqual(await view.list(query), []);
  assert.deepEqual(requestedSites, ["site-a"]);
  assert.deepEqual(warnings, [[
    "[shared-keys] Grants could not be read. Retry Shared Keys. Details: P25_GRANTS_READ_FAILED; secret values omitted.",
  ]]);
});
