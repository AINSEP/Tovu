/** Approved round17 B. Baseline RED: import/list tools and their source-union schema absent. */
import assert from "node:assert/strict";
import test from "node:test";
import { parseSiteImportInput, type SiteImportBackend } from "@jini-ai/devops/backup/site/import-backend";
import { buildSiteBackupRegistrations } from "../tool-registrations.js";
import type { TovuSiteBackupDeps as SiteBackupToolDeps } from "#src/features/site-backup/backup-service";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";

test("B source boundary rejects paths, both/neither sources, credentials and password fields", () => {
  for (const [input, message] of [
    [{}, "Provide exactly one source: url or uploadId; optional displayName and requestId only."],
    [{ path: "/tmp/source.zip" }, "Provide exactly one source: url or uploadId; optional displayName and requestId only."],
    [{ url: "https://example.com/site.zip", uploadId: "a" }, "Provide exactly one source: url or uploadId; optional displayName and requestId only."],
    [{ url: "file:///etc/passwd" }, "Import URLs require HTTPS without credentials or fragments."],
    [{ url: "http://example.com" }, "Import URLs require HTTPS without credentials or fragments."],
    [{ url: "https://user:pass@example.com" }, "Import URLs require HTTPS without credentials or fragments."],
    [{ url: "https://example.com", adminPassword: "secret" }, "Provide exactly one source: url or uploadId; optional displayName and requestId only."],
  ] as const) assert.throws(() => parseSiteImportInput({ input }), { constructor: SiteShareRefusal, name: "SiteShareRefusal", code: "INVALID_INPUT", message });
  assert.deepEqual(parseSiteImportInput({ input: { url: "https://example.com/site.tovu.zip", requestId: "retry" } }), { source: { url: "https://example.com/site.tovu.zip" }, requestId: "retry" });
});

test("B import/list authorization happens before any backend effect and binds the principal", async () => {
  let allowed = false;
  const calls: unknown[] = [];
  const backend = {
    importBackup: async (input: unknown) => { calls.push(input); return { state: "needs-owner" }; },
    listPage: async (input: unknown) => { calls.push(input); return { imports: [], nextCursor: "next" }; },
  } as unknown as SiteImportBackend;
  const deps = { workspaceId: "ws", authorize: async () => ({ allowed, reason: "test" }), siteImportBackend: backend } as unknown as SiteBackupToolDeps;
  const registrations = buildSiteBackupRegistrations({ deps, surfaces: {} as never }, {});
  const run = async (id: string, input: unknown) => {
    const tool = registrations.find(row => row.descriptor.id === id)!;
    assert.ok(tool, "tool is registered");
    return tool.handler({ input, principal: { id: "recipient" }, run: { id: "run" }, executionId: "execution", signal: new AbortController().signal } as never);
  };
  await assert.rejects(run("site_import_backup", { url: "https://example.com/site.tovu.zip" }));
  await assert.rejects(run("site_import_list", {}));
  assert.deepEqual(calls, []);
  allowed = true;
  await run("site_import_backup", { url: "https://example.com/site.tovu.zip" });
  await run("site_import_list", {});
  assert.deepEqual(await run("site_import_list", { cursor: "abc" }), { imports: [], nextCursor: "next" });
  assert.deepEqual(calls, [{ principalId: "recipient", source: { url: "https://example.com/site.tovu.zip" } }, { principalId: "recipient" }, { cursor: "abc", principalId: "recipient" }]);
});

test("import adapters reject list fields and preserve coded failures while propagating unexpected errors", async () => {
  const { SiteShareRefusal } = await import("@jini-ai/devops/backup/site/share-refusal");
  let failure: unknown = new SiteShareRefusal({ code: "BUSY", message: "Import still running" });
  let effects = 0;
  const backend = { importBackup: async () => { effects++; throw failure; }, listPage: async () => { effects++; throw failure; } } as unknown as SiteImportBackend;
  const registrations = buildSiteBackupRegistrations({ deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }), siteImportBackend: backend } as unknown as SiteBackupToolDeps, surfaces: {} as never }, {});
  const call = (id: string, input: unknown) => registrations.find(tool => tool.descriptor.id === id)!.handler({ input, principal: { id: "owner" }, run: { id: "run" }, executionId: "exec", signal: new AbortController().signal } as never);
  assert.deepEqual(await call("site_import_list", { extra: true }), { ok: false, code: "INVALID_INPUT", message: "site_import_list accepts only cursor." });
  assert.deepEqual(await call("site_import_list", { cursor: [] }), { ok: false, code: "INVALID_CURSOR", message: "This list of imports changed. Reload it to see the newest imports." });
  assert.equal(effects, 0);
  for (const [id, input] of [["site_import_list", {}], ["site_import_backup", { url: "https://example.com/site.zip" }]] as const) assert.deepEqual(await call(id, input), { ok: false, code: "BUSY", message: "Import still running" });
  failure = new Error("unexpected backend failure");
  await assert.rejects(call("site_import_list", {}), error => error === failure);
  await assert.rejects(call("site_import_backup", { url: "https://example.com/site.zip" }), error => error === failure);
});
