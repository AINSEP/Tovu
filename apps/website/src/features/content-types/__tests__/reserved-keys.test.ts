/** @file Owner request 2026-10-11: collection keys cannot own reserved public routes. */
import assert from "node:assert/strict";
import test from "node:test";
import { registerContentType, buildContentTypesRegistrations } from "../write-service.js";
import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner, ReservedContentTypeKeyError } from "@jini-ai/cms/content-types";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";

const workspaceId = "reserved-content-types";
const clock = { nowMs: () => Date.parse("2026-10-11T00:00:00Z") };

for (const key of ["admin", "api"]) {
  test(`content-type ${key} is refused by direct and assistant writes without persistence`, async () => {
    const repo = new InMemoryContentTypeRepo();
    const indexProvisioner = new NoopContentTypeIndexProvisioner();
    const authorize = async () => ({ allowed: true, reason: "matched" });
    const outbox = new InMemoryOutbox();
    const ids = { newId: () => "reserved-type" };
    const input = { workspaceId, actorId: "owner", key, label: "Reserved", fields: [] };
    const result = await registerContentType({ deps: { repo, clock, ids, authorize, indexProvisioner, outbox }, input });
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("reserved key was accepted");
    assert.ok(result.error instanceof ReservedContentTypeKeyError);
    assert.equal(result.error.message, `key '${key}' is reserved for a host route`);

    const tool = buildContentTypesRegistrations({ workspaceId, clock, idGen: ids, authorize, outbox, contentTypeRepo: repo, contentTypeIndexProvisioner: indexProvisioner })
      .find(tool => tool.descriptor.id === "collections_content_type_define");
    assert.ok(tool);
    await assert.rejects(tool.handler({ executionId: "reserved", principal: { id: "owner" }, run: { id: "run" }, input: { key, label: "Reserved", fields: [] }, signal: new AbortController().signal }), error => {
      assert.ok(error instanceof ReservedContentTypeKeyError);
      assert.equal(error.message, `key '${key}' is reserved for a host route`);
      return true;
    });
    assert.equal(await repo.findByKey({ workspaceId, key }), null);
    assert.deepEqual(repo.listRevisions(), []);
  });
}

test("a content-type key sharing only the reserved prefix remains available", async () => {
  const repo = new InMemoryContentTypeRepo();
  const result = await registerContentType({
    deps: { repo, clock, ids: { newId: () => "type" }, authorize: async () => ({ allowed: true, reason: "matched" }), indexProvisioner: new NoopContentTypeIndexProvisioner(), outbox: new InMemoryOutbox() },
    input: { workspaceId, actorId: "owner", key: "apiary", label: "Apiary", fields: [] },
  });
  assert.equal(result.ok, true);
  assert.equal((await repo.findByKey({ workspaceId, key: "apiary" }))?.key, "apiary");
});

for (const key of ["admin", "api"]) {
  test(`direct callers cannot disable the host route reservation for ${key}`, async () => {
    const repo = new InMemoryContentTypeRepo();
    const reservedKeys = new Set<string>();
    const deps = { repo, clock, reservedKeys, ids: { newId: () => "reserved-type" },
      authorize: async () => ({ allowed: true, reason: "matched" }),
      indexProvisioner: new NoopContentTypeIndexProvisioner(), outbox: new InMemoryOutbox() };
    const result = await registerContentType({ deps,
      input: { workspaceId, actorId: "owner", key, label: "Reserved", fields: [] } });
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.ok(result.error instanceof ReservedContentTypeKeyError);
    assert.equal(result.error.message, `key '${key}' is reserved for a host route`);
    assert.equal(await repo.findByKey({ workspaceId, key }), null);
    assert.deepEqual(repo.listRevisions(), []);
    assert.deepEqual(deps.reservedKeys, new Set(), "binding the host policy does not mutate caller dependencies");
  });

  test(`assistant callers cannot disable the host route reservation for ${key}`, async () => {
    const repo = new InMemoryContentTypeRepo();
    const deps = { workspaceId, clock, reservedContentTypeKeys: new Set<string>(),
      idGen: { newId: () => "reserved-type" }, authorize: async () => ({ allowed: true, reason: "matched" }),
      contentTypeRepo: repo, contentTypeIndexProvisioner: new NoopContentTypeIndexProvisioner(),
      outbox: new InMemoryOutbox() };
    const tool = buildContentTypesRegistrations(deps)
      .find(entry => entry.descriptor.id === "collections_content_type_define");
    assert.ok(tool);
    await assert.rejects(tool.handler({ executionId: "reserved-override", principal: { id: "owner" },
      run: { id: "run" }, input: { key, label: "Reserved", fields: [] },
      signal: new AbortController().signal }), error => {
      assert.ok(error instanceof ReservedContentTypeKeyError);
      assert.equal(error.message, `key '${key}' is reserved for a host route`);
      return true;
    });
    assert.equal(await repo.findByKey({ workspaceId, key }), null);
    assert.deepEqual(repo.listRevisions(), []);
    assert.deepEqual(deps.reservedContentTypeKeys, new Set());
  });
}

test("assistant writes preserve an allowed reserved-prefix key, fields and actor provenance", async t => {
  const repo = new InMemoryContentTypeRepo();
  const indexProvisioner = new NoopContentTypeIndexProvisioner();
  const provision = t.mock.method(indexProvisioner, "provisionIndexesForNewContentType");
  const authorizationCalls: unknown[] = [];
  const fields = [{ name: "title", kind: "text" as const, required: true, queryable: true }];
  const deps: Parameters<typeof buildContentTypesRegistrations>[0] = {
    workspaceId, clock, idGen: { newId: () => "allowed-type" }, outbox: new InMemoryOutbox(),
    contentTypeRepo: repo, contentTypeIndexProvisioner: indexProvisioner,
    authorize: async params => {
      authorizationCalls.push(params);
      return { allowed: params.entityType === "content-type", reason: "matched" };
    },
  };
  const tool = buildContentTypesRegistrations(deps)
    .find(entry => entry.descriptor.id === "collections_content_type_define");
  assert.ok(tool);
  assert.equal(await repo.findByKey({ workspaceId, key: "apiary" }), null);
  const output = await tool.handler({ executionId: "allowed-prefix", principal: { id: "assistant-owner" },
    run: { id: "run" }, input: { key: "apiary", label: "Apiaries", fields },
    signal: new AbortController().signal });
  const row = { workspaceId, key: "apiary", label: "Apiaries", fields,
    status: "active", version: 1, tombstonedAt: null };
  assert.deepEqual(output, { contentType: { key: "apiary", label: "Apiaries", fields, status: "active", version: 1 } });
  assert.deepEqual(await repo.findByKey({ workspaceId, key: "apiary" }), row);
  assert.equal(await repo.findByKey({ workspaceId: "another-workspace", key: "apiary" }), null);
  assert.deepEqual(repo.listRevisions(), [{ contentTypeKey: "apiary", workspaceId, op: "register",
    stateJson: row, actorId: "assistant-owner", principalKind: "agent", delegatedByWorkspaceId: null,
    delegatedById: null, recordedAt: "2026-10-11T00:00:00.000Z" }]);
  assert.deepEqual(authorizationCalls, [{ principalId: "assistant-owner", permission: "admin.collections.manage",
    workspaceId, entityType: "content-type" }]);
  assert.deepEqual(provision.mock.calls.map(call => call.arguments), [[{ workspaceId,
    contentTypeKey: "apiary", fields }]]);
});
