import assert from "node:assert/strict";
import test from "node:test";
import { ToolInputError, type BatchResult, type ToolRegistration } from "@jini-ai/core";
import { createDatabaseReadTools, type DatabaseReadToolPorts } from "@jini-ai/db/tools";
import { InMemoryRestorePointsRepo } from "@jini-ai/db/site/repo.memory";
import { buildMediaRegistrations, InMemoryMediaRepo, type MediaRecord } from "@jini-ai/cms/media";
import { InMemoryNewsletterListRepo } from "@jini-ai/user-management/newsletter/repo.memory";
import type { NewsletterListRow } from "@jini-ai/user-management/newsletter/types";
import { buildNewsletterRegistrations, type NewsletterToolDeps } from "../../features/newsletter/tool-registrations.js";
import { deriveContentReadRegistrations } from "../content-read-tool.js";
import { applyBatchInputs } from "../batch-tool-inputs.js";
import { executeRegisteredTool } from "./fixtures/execute-registered-tool.js";

const WORKSPACE = "list-conformance";
const NOW = "2026-11-30T00:00:00.000Z";

function readCard({ registrations, resource }: { registrations: readonly ToolRegistration[]; resource: string }, _optional = {}) {
  const found = deriveContentReadRegistrations({ sourceRegistrations: registrations })
    .find(tool => tool.descriptor.id === `content_read.${resource}`);
  assert.ok(found);
  return found;
}

function newsletterList({ id, workspaceId = WORKSPACE }: { id: string; workspaceId?: string }, _optional = {}): NewsletterListRow {
  return { id, workspaceId, name: id, slug: `slug-${id}`, status: "active", isDefault: false, createdAt: NOW, updatedAt: NOW };
}

function newsletterFixture(_required = {}, { allow = true }: { allow?: boolean } = {}) {
  const rows = [newsletterList({ id: "one" }), newsletterList({ id: "two" }), newsletterList({ id: "foreign", workspaceId: "other" })];
  const repo = new InMemoryNewsletterListRepo({}, { initialRows: rows });
  const reads: unknown[] = [];
  const permissions: unknown[] = [];
  const list = repo.list.bind(repo);
  repo.list = async required => { reads.push(required); return list(required); };
  // Only these ports are consumed by the real list reader. Any unexpected domain effect fails.
  const deps = { workspaceId: WORKSPACE, newsletterReady: Promise.resolve(), newsletterListRepo: repo,
    authorize: async (request: Parameters<NewsletterToolDeps["authorize"]>[0]) => {
      permissions.push(request);
      return { allowed: allow, reason: allow ? "matched" : "insufficient_permission" };
    },
  } as unknown as NewsletterToolDeps;
  return { rows, reads, permissions, card: readCard({ registrations: buildNewsletterRegistrations(deps), resource: "newsletter_list" }) };
}

test("newsletter list card reads canonical and owned listId selectors without leaking other workspace rows", async () => {
  const fixture = newsletterFixture();
  for (const input of [{ id: "two" }, { listId: "two" }]) {
    const result = await executeRegisteredTool({ registration: fixture.card, input });
    assert.equal(result.status, "completed");
    const { workspaceId: _workspace, createdAt: _created, updatedAt: _updated, ...view } = fixture.rows[1]!;
    assert.deepEqual((result.output as { lists: unknown[] }).lists, [view]);
  }
  assert.deepEqual(fixture.reads, [{ workspaceId: WORKSPACE }, { workspaceId: WORKSPACE }]);
  for (const request of fixture.permissions) assert.deepEqual(request, {
    principalId: "caller", workspaceId: WORKSPACE, permission: "admin.newsletter.read", entityType: "newsletter_list",
  });
  for (const id of ["foreign", "missing", "slug-two"]) {
    const result = await executeRegisteredTool({ registration: fixture.card, input: { id } });
    assert.equal(result.errorKind, "validation");
    assert.match(result.error!, /was not found.*content_read.newsletter_list without id/);
    assert.ok(!result.error!.includes("slug-foreign"));
  }
  const listed = await executeRegisteredTool({ registration: fixture.card, input: {} });
  assert.equal(listed.status, "completed");
  assert.deepEqual((listed.output as { lists: Array<{ id: string }> }).lists.map(row => row.id), ["one", "two"]);
});

test("newsletter list selector admission refuses conflicts and permission denial before any repository read", async () => {
  const fixture = newsletterFixture();
  for (const input of [{ id: "" }, { id: 42 }, { id: "one", listId: "two" }, { listId: "two", id: "one" }, { slug: "slug-two" }]) {
    assert.equal((await executeRegisteredTool({ registration: fixture.card, input })).errorKind, "validation");
  }
  assert.deepEqual(fixture.reads, []);
  const denied = newsletterFixture({}, { allow: false });
  for (const input of [{}, { id: "two" }, { listId: "two" }]) {
    const result = await executeRegisteredTool({ registration: denied.card, input });
    assert.notEqual(result.status, "completed");
    assert.match(result.error!, /not authorized.*admin.newsletter.read/);
  }
  assert.deepEqual(denied.reads, []);
});

function databaseFixture(_required = {}, { allow = true, workspaceId = WORKSPACE }: { allow?: boolean; workspaceId?: string } = {}) {
  const repo = new InMemoryRestorePointsRepo();
  const reads: string[] = [];
  const permissions: unknown[] = [];
  const list = repo.list.bind(repo);
  repo.list = async () => { reads.push(workspaceId); return list(); };
  const ports: DatabaseReadToolPorts = {
    workspaceId, restorePoints: repo,
    requirePermission: async request => {
      permissions.push(request);
      if (!allow) throw new ToolInputError({ message: "Not authorized for database.read." });
    },
    readers: {
      isRecord: (input): input is Record<string, unknown> => typeof input === "object" && input !== null && !Array.isArray(input),
      noInput: input => { assert.deepEqual(input, {}, "the source must receive no selector"); },
      optionalString: () => undefined, optionalBoolean: () => undefined,
    },
    introspection: { getHealth: async () => assert.fail("unexpected health read"), getSchemaState: async () => assert.fail("unexpected schema read"), listPendingMigrations: async () => assert.fail("unexpected migration read") },
    ledger: { query: async () => assert.fail("unexpected ledger read") },
    dbOps: { getCapabilities: async () => assert.fail("unexpected capabilities read"), captureRestorePoint: async () => assert.fail("unexpected capture") },
    clock: { nowMs: () => Date.parse(NOW) }, idGen: { newId: () => assert.fail("unexpected id allocation") },
  };
  return { repo, reads, permissions, card: readCard({ registrations: createDatabaseReadTools(ports), resource: "database_restore_point" }) };
}

test("database restore-point card selects the site-bound row and retains the database permission owner", async () => {
  const fixture = databaseFixture();
  const otherSite = databaseFixture({}, { workspaceId: "other-site" });
  await otherSite.repo.save({ restorePointId: "other-site-point", idempotencyKey: "foreign", trigger: "manual", createdBy: "operator", createdAt: NOW });
  for (const id of ["one", "two"]) await fixture.repo.save({ restorePointId: id, idempotencyKey: id,
    trigger: "manual", createdBy: "operator", createdAt: NOW });
  const rows = await fixture.repo.list();
  fixture.reads.length = 0;
  for (const input of [{ id: "two" }, { restorePointId: "two" }]) {
    const result = await executeRegisteredTool({ registration: fixture.card, input });
    assert.equal(result.status, "completed");
    assert.deepEqual((result.output as { items: unknown[] }).items, rows.filter(row => row.id === "two"));
  }
  assert.deepEqual(fixture.reads, [WORKSPACE, WORKSPACE]);
  assert.deepEqual(fixture.permissions, Array.from({ length: 2 }, () => ({ principalId: "caller", permission: "database.read", entityType: "restore-point" })));
  const missing = await executeRegisteredTool({ registration: fixture.card, input: { id: "other-site-point" } });
  assert.equal(missing.errorKind, "validation");
  assert.match(missing.error!, /was not found.*content_read.database_restore_point without id/);
  assert.deepEqual(otherSite.reads, [], "the selected site's reader cannot consult another site's store");
  const listed = await executeRegisteredTool({ registration: fixture.card, input: {} });
  assert.equal(listed.status, "completed");
  assert.deepEqual(listed.output, { items: rows });
});

test("database restore-point card denies access and malformed selectors before a site-bound read", async () => {
  const fixture = databaseFixture();
  for (const input of [{ id: "" }, { id: 42 }, { id: "one", restorePointId: "two" }, { restorePointId: "two", id: "one" }]) {
    assert.equal((await executeRegisteredTool({ registration: fixture.card, input })).errorKind, "validation");
  }
  assert.deepEqual(fixture.reads, []);
  const denied = databaseFixture({}, { allow: false });
  for (const input of [{}, { id: "one" }, { restorePointId: "one" }]) {
    const result = await executeRegisteredTool({ registration: denied.card, input });
    assert.equal(result.errorKind, "validation");
    assert.match(result.error!, /Not authorized for database.read/);
  }
  assert.deepEqual(denied.reads, []);
});

test("new read-one cards batch canonical and owned selectors while isolating missing items", async () => {
  const newsletter = newsletterFixture();
  const database = databaseFixture();
  await database.repo.save({ restorePointId: "one", idempotencyKey: "one", trigger: "manual", createdBy: "operator", createdAt: NOW });
  for (const [fixture, alias, arrayKey] of [[newsletter, "listId", "lists"], [database, "restorePointId", "items"]] as const) {
    const [registration] = applyBatchInputs({ registrations: [fixture.card] });
    assert.ok(registration);
    const input = { items: [{ id: "one" }, { [alias]: "one" }, { id: "missing" }, {}] };
    const original = structuredClone(input);
    const execution = await executeRegisteredTool({ registration, input });
    assert.equal(execution.status, "completed");
    const output = execution.output as BatchResult;
    assert.deepEqual(output.results.map(item => item.ok), [true, true, false, true]);
    for (const index of [0, 1]) {
      const result = output.results[index] as { result: Record<string, Array<{ id: string }>> };
      assert.deepEqual(result.result[arrayKey]!.map(row => row.id), ["one"]);
    }
    assert.equal(fixture.permissions.length, 4, "each dispatched item retains its own domain gate");
    assert.deepEqual(input, original);
  }
  for (const fixture of [newsletterFixture({}, { allow: false }), databaseFixture({}, { allow: false })]) {
    const [registration] = applyBatchInputs({ registrations: [fixture.card] });
    assert.ok(registration);
    const result = await executeRegisteredTool({ registration, input: { items: [{ id: "one" }, {}] } });
    assert.equal(result.status, "completed");
    assert.deepEqual((result.output as BatchResult).results.map(item => item.ok), [false, false]);
    assert.equal(fixture.permissions.length, 2);
    assert.deepEqual(fixture.reads, []);
  }
});

function mediaFixture(_required = {}, _optional = {}) {
  const repo = new InMemoryMediaRepo({});
  const reads: unknown[] = [];
  const list = repo.list.bind(repo);
  repo.list = async required => { reads.push(required); return list(required); };
  const deps = { workspaceId: WORKSPACE, mediaRepo: repo, authorize: async () => ({ allowed: true, reason: "matched" }) } as unknown as Parameters<typeof buildMediaRegistrations>[0];
  return { repo, reads, card: readCard({ registrations: buildMediaRegistrations(deps), resource: "media_asset" }) };
}

function mediaRow({ id }: { id: string }, _optional = {}): MediaRecord {
  return { id, slug: id, workspaceId: WORKSPACE, title: id, alt: "", caption: "", credit: "", source: { sha256: id },
    status: "active", version: 1, createdAt: NOW, updatedAt: NOW, createdBy: "caller", width: null, height: null,
    cssClass: null, htmlAttributes: null };
}

test("media card page misses are inconclusive, including the last page, and explicit cursors find later ids", async () => {
  const { repo, card, reads } = mediaFixture();
  await repo.save(mediaRow({ id: "first" }));
  await repo.save(mediaRow({ id: "last" }));
  const first = await executeRegisteredTool({ registration: card, input: { limit: 1 } });
  assert.equal(first.status, "completed");
  const { nextCursor } = first.output as { nextCursor: string };
  assert.equal(typeof nextCursor, "string");
  const misses = [{ id: "last", limit: 1 }, { id: "first", limit: 1, cursor: nextCursor }];
  for (const input of misses) {
    const result = await executeRegisteredTool({ registration: card, input });
    assert.equal(result.errorKind, "validation");
    assert.match(result.error!, /not found on this page, so it may still exist/);
    assert.match(result.error!, /without id and cursor.*same filters.*nextCursor/);
    assert.ok(!result.error!.includes(nextCursor), "opaque cursors must not be copied into errors");
  }
  const found = await executeRegisteredTool({ registration: card, input: { id: "last", limit: 1, cursor: nextCursor } });
  assert.equal(found.status, "completed");
  assert.deepEqual((found.output as { media: Array<{ id: string }> }).media.map(row => row.id), ["last"]);
  assert.deepEqual(reads, Array.from({ length: 4 }, () => ({ workspaceId: WORKSPACE })), "no call silently traverses additional pages");
});

for (const value of [null, undefined, "private-source-text", 7, false, []]) {
  test(`list lookup rejects a ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value} source result as a contract failure`, async () => {
    const registration: ToolRegistration = { descriptor: { id: "theme_list", inputSchema: { type: "object", properties: {} } },
      policy: { authorize: () => "allow" }, handler: async () => value };
    const card = readCard({ registrations: [registration], resource: "theme" });
    await assert.rejects(card.handler({ executionId: "shape", principal: { id: "caller" }, run: { id: "run" },
      signal: new AbortController().signal, input: { id: "one" } }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!(error instanceof ToolInputError));
      assert.equal(error.message, "content-read-tool.ts: 'theme_list' returned a non-object result");
      return true;
    });
  });
}
