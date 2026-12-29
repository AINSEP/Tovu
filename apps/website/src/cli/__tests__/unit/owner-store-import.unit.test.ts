import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError } from "@jini-ai/core";
import { VaultError } from "@jini-ai/core/contracts/vault";
import type { LegacyOwnerSnapshot } from "@jini-ai/platform/secrets/legacy-owner";
import type { VaultArchiveEntry, SecretsVaultService } from "@jini-ai/platform/secrets/credential-sets";
import type { VaultSummary } from "@jini-ai/core/contracts/vault";
import { EMPTY_IMPORT, importLegacyKeys } from "../../commands/owner-store-import.js";

/** The import plan against a fake project vault: every outcome is decided before any write, and
 * only `apply` writes, inside the one project transaction. The real vault/CHECK path is covered by
 * the CLI integration test; this file pins each refusal and conflict by name.
 */
const legacy = (overrides: Partial<VaultArchiveEntry> = {}): VaultArchiveEntry => ({
  id: "deploy", kind: "vendor", ownerKey: "tovu", binding: null, provider: "vercel", label: "Deployment key", isDefault: true,
  meta: { credentialType: "vendor", worksFor: ["vercel"] }, payload: { vendorId: "vercel", token: "legacy-secret" }, ...overrides,
});
const row = (entry: VaultArchiveEntry, overrides: Partial<VaultSummary> = {}) => ({ id: entry.id, kind: entry.kind, ownerKey: "tovu",
  binding: entry.binding, provider: entry.provider, label: entry.label, meta: entry.meta, revision: 1, configured: true, isDefault: false,
  ...overrides }) as unknown as VaultSummary;
const snapshot = (entries: VaultArchiveEntry[], destinations: Partial<Omit<LegacyOwnerSnapshot, "entries">> = {}): LegacyOwnerSnapshot =>
  ({ entries, grants: [], revocations: [], ...destinations });

function target({ rows = [], stored = {}, failPut, refusedPut }: { rows?: VaultSummary[]; stored?: Record<string, unknown>; failPut?: string; refusedPut?: string } = {}) {
  const events: string[] = [];
  const puts: Record<string, unknown>[] = [];
  const gets: Record<string, unknown>[] = [];
  let inside = false;
  const vault = {
    put: async (input: Record<string, unknown>) => {
      assert.equal(inside, true, "every write runs inside the project transaction");
      if (input.id === failPut) throw new Error("refused");
      if (input.id === refusedPut) throw new VaultError({ code: "invalid-meta" });
      puts.push(input);
      return {};
    },
    get: async (input: Record<string, unknown>) => { gets.push(input); return Object.hasOwn(stored, String(input.id)) ? { payload: stored[String(input.id)] } : null; },
  } as unknown as SecretsVaultService;
  const transaction = async <T>({ run }: { run: () => Promise<T> }) => {
    events.push("begin"); inside = true;
    try { return await run(); } finally { inside = false; events.push("end"); }
  };
  return { target: { vault, workspaceId: "project", transaction, rows }, events, puts, gets };
}

const item = (entry: VaultArchiveEntry, status: string, reason?: string) =>
  ({ id: entry.id, label: entry.label, kind: entry.kind, provider: entry.provider, status, ...(reason ? { reason } : {}) });

test("a dry run plans every entry and writes nothing, not even a transaction", async () => {
  const entries = [legacy(), legacy({ id: "mail", label: "Mail key", provider: "resend" })];
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot(entries), target: f.target });
  assert.deepEqual(report, { applied: false, items: entries.map(entry => item(entry, "new")), pending: [] });
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.puts, []);
});

test("apply writes only the new entries, non-default and project-owned, in one transaction", async () => {
  const fresh = legacy();
  const plugin = legacy({ id: "plugin", label: "Plugin key", ownerKey: "plugin" });
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot([fresh, plugin]), target: f.target }, { apply: true });
  assert.deepEqual(report.items, [item(fresh, "imported"), item(plugin, "unsupported", "owner")]);
  assert.equal(report.applied, true);
  assert.deepEqual(f.events, ["begin", "end"]);
  assert.deepEqual(f.puts, [{ id: "deploy", kind: "vendor", ownerKey: "tovu", binding: null, provider: "vercel", label: "Deployment key",
    meta: fresh.meta, payload: fresh.payload, isDefault: false, expectedRevision: null, workspaceId: "project", principalId: null, hintToken: (fresh.payload as { token: string }).token }],
  "the legacy default flag is not carried over: no project default moves");
});

test("a vault refusal mid-apply rejects the whole import; the transaction owns the rollback", async () => {
  const f = target({ failPut: "mail" });
  await assert.rejects(importLegacyKeys({ snapshot: snapshot([legacy(), legacy({ id: "mail", label: "Mail key", provider: "resend" })]), target: f.target }, { apply: true }),
    { message: "refused" });
  assert.deepEqual(f.events, ["begin", "end"]);
});

test("an invalid source row, a label collision after mapping and an invalid write leave valid keys importable", async () => {
  const good = legacy();
  const invalid = legacy({ id: "invalid", label: "Old key" });
  const collision = legacy({ id: "duplicate", label: "Former label" });
  const unsuccessful = legacy({ id: "refusal", label: "Invalid saved settings" });
  const later = legacy({ id: "later", label: "Later key" });
  const f = target({ refusedPut: unsuccessful.id });
  const input = { snapshot: snapshot([good, invalid, collision, unsuccessful, later]), target: f.target };
  const mapEntry = async (entry: VaultArchiveEntry) => {
    if (entry.id === invalid.id) throw new ToolInputError({ message: "sensitive fixture" });
    return entry.id === collision.id ? { ...entry, label: good.label } : entry;
  };
  const plan = await importLegacyKeys(input, { mapEntry });
  assert.equal(plan.applied, false);
  assert.deepEqual(f.events, []);
  assert.deepEqual(plan.items.map(row => row.reason), [undefined, "source-control-unavailable", "label-taken", undefined, undefined]);

  const result = await importLegacyKeys(input, { apply: true, mapEntry });
  assert.equal(result.applied, true);
  assert.deepEqual(result.items, [
    item(good, "imported"), item(invalid, "rejected", "source-control-unavailable"),
    item({ ...collision, label: good.label }, "conflict", "label-taken"),
    item(unsuccessful, "rejected", "invalid-meta"), item(later, "imported"),
  ]);
  assert.deepEqual(f.puts.map(put => put.id), [good.id, later.id]);
});

test("the same id with the same metadata and decrypted payload is already imported; apply writes nothing", async () => {
  const entry = legacy();
  const f = target({ rows: [row(entry)], stored: { deploy: entry.payload } });
  const report = await importLegacyKeys({ snapshot: snapshot([entry]), target: f.target }, { apply: true });
  assert.deepEqual(report, { applied: false, items: [item(entry, "already-imported")], pending: [] });
  assert.deepEqual(f.gets, [{ id: "deploy", kind: "vendor", ownerKey: "tovu", binding: null, workspaceId: "project", principalId: null }]);
  assert.deepEqual(f.events, []);
});

test("the same id with a different secret, metadata or identity is a conflict and stays untouched", async () => {
  const entry = legacy();
  for (const [rows, stored] of [
    [[row(entry)], { deploy: { vendorId: "vercel", token: "a-different-secret" } }],
    [[row(entry)], {}],
    [[row(entry, { meta: { credentialType: "vendor", worksFor: ["other"] } })], { deploy: entry.payload }],
    [[row(entry, { label: "Renamed" })], { deploy: entry.payload }],
    [[row(entry, { provider: "netlify" })], { deploy: entry.payload }],
  ] as const) {
    const f = target({ rows: [...rows], stored: { ...stored } });
    const report = await importLegacyKeys({ snapshot: snapshot([entry]), target: f.target }, { apply: true });
    assert.deepEqual(report.items, [item(entry, "conflict", "different-secret")]);
    assert.equal(report.applied, false);
    assert.deepEqual(f.puts, []);
  }
});

// Before: "a taken name (same kind and label, or the same media provider) is a conflict; another kind is not"
// refused a vendor label any other vendor row used. The project index is per (kind, provider) group, so an
// equal label under another provider imports; media-provider rows are now refused by kind (see below).
test("a taken name (same kind, provider and label) is a conflict; another provider or kind is not", async () => {
  const vendor = legacy();
  const otherProvider = legacy({ id: "netlify-deploy", provider: "netlify" });
  const repo = legacy({ id: "repo", kind: "source-control", label: "Repo key", provider: "github" });
  const repoOtherProvider = legacy({ id: "repo-gitlab", kind: "source-control", label: "Repo key", provider: "gitlab" });
  const sameLabelOtherKind = legacy({ id: "repo-2", kind: "source-control", label: "Deployment key", provider: "github" });
  const rows = [row(legacy({ id: "other-deploy" })), row(legacy({ id: "other-repo", kind: "source-control", label: "Repo key", provider: "github" }))];
  const f = target({ rows });
  const report = await importLegacyKeys({ snapshot: snapshot([vendor, otherProvider, repo, repoOtherProvider, sameLabelOtherKind]), target: f.target }, { apply: true });
  assert.deepEqual(report.items, [item(vendor, "conflict", "label-taken"), item(otherProvider, "imported"), item(repo, "conflict", "label-taken"),
    item(repoOtherProvider, "imported"), item(sameLabelOtherKind, "imported")]);
  assert.deepEqual(f.puts.map(put => put.id), ["netlify-deploy", "repo-gitlab", "repo-2"]);
});

// bug#1053: two new legacy rows with one (kind, provider, label) both planned "new", the dry run promised both,
// and the write then hit the project's label index and rolled the whole import back.
test("two new entries with one kind, provider and label: the later one is label-taken, in the dry run and the apply", async () => {
  const first = legacy();
  const second = legacy({ id: "deploy-copy" });
  const otherProvider = legacy({ id: "deploy-netlify", provider: "netlify" });
  for (const apply of [false, true]) {
    const f = target();
    const report = await importLegacyKeys({ snapshot: snapshot([first, second, otherProvider]), target: f.target }, { apply });
    assert.deepEqual(report.items, [item(first, apply ? "imported" : "new"), item(second, "conflict", "label-taken"),
      item(otherProvider, apply ? "imported" : "new")]);
    assert.deepEqual(f.puts.map(put => put.id), apply ? ["deploy", "deploy-netlify"] : []);
  }
});

test("an entry that is refused does not hold its label: a later entry with that label is still new", async () => {
  const refused = legacy({ id: "plugin", ownerKey: "plugin-x" });
  const later = legacy({ id: "deploy-later" });
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot([refused, later]), target: f.target });
  assert.deepEqual(report.items, [item(refused, "unsupported", "owner"), item(later, "new")]);
});

test("an unreadable entry is reported by name and never written, and the readable entries still import", async () => {
  const bad = legacy({ id: "old-git", kind: "source-control", provider: "github", label: "Old GitHub", meta: {} });
  const good = legacy({ id: "mail", label: "Mail key", provider: "resend" });
  const unreadable = new Set([bad.id]);
  const dry = target();
  const dryReport = await importLegacyKeys({ snapshot: snapshot([bad, good]), target: dry.target }, { unreadable });
  assert.deepEqual(dryReport.items, [item(bad, "unsupported", "unreadable"), item(good, "new")]);
  const applied = target();
  const report = await importLegacyKeys({ snapshot: snapshot([bad, good]), target: applied.target }, { apply: true, unreadable });
  assert.deepEqual(report.items, [item(bad, "unsupported", "unreadable"), item(good, "imported")]);
  assert.deepEqual(applied.puts.map(put => put.id), ["mail"], "the unreadable entry is never written");
});

test("an unreadable entry does not hold its label: a later entry with that label is still new", async () => {
  const bad = legacy({ id: "old-git", label: "Shared label" });
  const later = legacy({ id: "later", label: "Shared label" });
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot([bad, later]), target: f.target }, { unreadable: new Set([bad.id]) });
  assert.deepEqual(report.items, [item(bad, "unsupported", "unreadable"), item(later, "new")]);
});

test("an unreadable entry is refused before any stored key is compared, even when its id is already in the project", async () => {
  const bad = legacy({ id: "old-git" });
  const f = target({ rows: [row(bad)], stored: { "old-git": bad.payload } });
  const report = await importLegacyKeys({ snapshot: snapshot([bad]), target: f.target }, { unreadable: new Set([bad.id]) });
  assert.deepEqual(report.items, [item(bad, "unsupported", "unreadable")]);
  assert.deepEqual(f.gets, [], "no stored secret is read for a refused entry");
});

test("media-provider and publish-peer keys are listed as unsupported, not imported: no project reader uses them yet", async () => {
  const entries = [legacy({ id: "photos", kind: "media-provider", label: "Photos", provider: "s3", meta: {} }),
    legacy({ id: "peer", kind: "publish-peer", label: "Staging peer", provider: null, meta: {} })];
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot(entries), target: f.target }, { apply: true });
  assert.deepEqual(report.items, entries.map(entry => item(entry, "unsupported", "kind")));
  assert.equal(report.applied, false);
  assert.deepEqual(f.events, []);
});

test("site-assistant and database-destination kinds are refused by name; plugin-owned rows by owner", async () => {
  const entries = [legacy({ id: "assistant", kind: "site-assistant", label: "Assistant" }),
    legacy({ id: "db", kind: "database-destination", label: "Warehouse" }), legacy({ id: "plugin", ownerKey: "plugin-x" })];
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot(entries), target: f.target }, { apply: true });
  assert.deepEqual(report.items, [item(entries[0]!, "unsupported", "kind"), item(entries[1]!, "unsupported", "kind"), item(entries[2]!, "unsupported", "owner")]);
  assert.equal(report.applied, false);
  assert.deepEqual(f.events, []);
});

test("every recorded site destination is reported pending: grants keep a copy, revocations may still hold one", async () => {
  const entries = [legacy(), legacy({ id: "mail", label: "Mail key", provider: "resend" })];
  const f = target();
  const report = await importLegacyKeys({ snapshot: snapshot(entries, {
    grants: [{ entryId: "deploy", consumerId: "/sites/blog" }, { entryId: "gone", consumerId: "/sites/blog" }],
    revocations: [{ entryId: "mail", consumerId: "/sites/shop" }] }), target: f.target });
  assert.deepEqual(report.pending, [{ entryId: "deploy", site: "/sites/blog", reason: "keeps-copy" }, { entryId: "mail", site: "/sites/shop", reason: "revoked-copy" }]);
});

test("an empty snapshot is the empty report and touches nothing", async () => {
  const f = target();
  assert.deepEqual(await importLegacyKeys({ snapshot: snapshot([]), target: f.target }, { apply: true }), { applied: false, items: [], pending: [] });
  assert.deepEqual(EMPTY_IMPORT, { applied: false, items: [], pending: [] });
  assert.equal(Object.isFrozen(EMPTY_IMPORT), true);
  assert.deepEqual(f.events, []);
});
