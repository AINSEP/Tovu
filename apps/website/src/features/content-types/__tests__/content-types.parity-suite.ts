import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sql } from "kysely";
import {
  ContentTypeAlreadyExistsError, ForbiddenError, VersionConflictError, updateContentTypeFields,
  type ContentTypeRevisionInput,
} from "@jini-ai/cms/content-types";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { contentTypeRepoFor } from "../content-type-repo.js";
import { registerContentType } from "../write-service.js";
import {
  auditPayloads, definition, fixtureOn, populateDefinitions, readAudit, resetDefinitions,
  revision, serviceDeps, snapshot, type DefinitionFixture,
} from "./content-types.parity.fixture.js";
import { assertDefinitionPlan } from "./content-types.plans.fixture.js";

type Current = () => DefinitionFixture;
const UNIQUE_REFUSAL = /UNIQUE constraint failed|duplicate key value violates unique constraint/i;

/** One literal acceptance contract, using the host binding and shipped migrations on every engine. */
export function registerContentTypeParity(
  { name, open, dispose }: { name: string; open: () => ContentKernel; dispose?: () => void }, _optional = {},
): void {
  describe(`populated content-type parity [${name}]`, { concurrency: false }, () => {
    let kernel: ContentKernel | undefined;
    let fixture: DefinitionFixture;
    before(async () => { kernel = open(); fixture = await fixtureOn({ kernel }); });
    after(async () => { try { await kernel?.close(); } finally { dispose?.(); } });
    beforeEach(async () => { await resetDefinitions({ kernel: fixture.kernel }); });
    const current = () => fixture;
    registerReadCase({ current });
    registerReplacementCase({ current });
    registerAuditCase({ current });
    registerServiceCase({ current });
    registerRefusalCase({ current });
    registerConstraintCase({ current });
    registerRetentionCase({ current });
    registerRollbackCase({ current });
    test("content-type key lookup uses its workspace-key index amid populated noise", async t => {
      await assertDefinitionPlan({ ...current(), diagnostic: message => t.diagnostic(message) });
    });
  });
}

function registerReadCase({ current }: { current: Current }, _optional = {}): void {
  test("complete content-type definitions and declared owners survive scoped reads", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    const repo = contentTypeRepoFor({ store: fixture.kernel });
    for (const workspaceId of ["ws-a", "ws-b"]) {
      const expected = [definition({ workspaceId }), definition({ workspaceId, key: "widget", owner: "widget" }),
        definition({ workspaceId, key: "widget_area", owner: "widgets" })];
      const rows = await repo.listByWorkspace({ workspaceId });
      assert.deepEqual(rows.sort((a, b) => a.key.localeCompare(b.key)), expected);
      for (const row of expected) assert.deepEqual(await repo.findByKey({ workspaceId, key: row.key }), row);
      assert.equal(await repo.findByKey({ workspaceId, key: "absent" }), null);
    }
    assert.deepEqual(await repo.listByWorkspace({ workspaceId: "missing" }), []);
    assert.equal(await repo.findByKey({ workspaceId: "missing", key: "recipe" }), null);
    await repo.appendRevision(revision({}));
    const before = await snapshot(fixture);
    await assert.rejects(repo.save(definition({ owner: "unregistered" })), /content type 'recipe' declares owner 'unregistered'/);
    assert.deepEqual(await snapshot(fixture), before, "an unstorable owner must not damage either candidate table");
  });
}

function registerReplacementCase({ current }: { current: Current }, _optional = {}): void {
  test("definition upserts replace fields and lifecycle markers without changing neighboring records", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    const { repo } = fixture;
    await repo.appendRevision(revision({}));
    await repo.appendRevision(revision({ workspaceId: "ws-b" }));
    const before = await snapshot(fixture);
    for (const status of ["deprecated", "tombstone", "active"] as const) {
      const replacement = definition({ label: "", fields: [], status, version: 7,
        tombstonedAt: status === "tombstone" ? "2026-11-30T01:00:00.000Z" : null });
      await repo.save(replacement);
      assert.deepEqual(await repo.findByKey({ workspaceId: "ws-a", key: "recipe" }), replacement);
    }
    await repo.save(definition({ status: "tombstone", tombstonedAt: "2026-11-30T01:00:00.000Z" }));
    const { tombstonedAt: _omitted, ...legacy } = definition({ version: 8 });
    await repo.save(legacy);
    assert.deepEqual(await repo.findByKey({ workspaceId: "ws-a", key: "recipe" }), definition({ version: 8 }));
    const after = await snapshot(fixture);
    assert.deepEqual(after.definitions.filter(r => r.id !== "ws-a::recipe"), before.definitions.filter(r => r.id !== "ws-a::recipe"));
    assert.deepEqual(after.revisions, before.revisions, "repository upsert alone does not manufacture history");
    assert.equal(after.definitions.length, before.definitions.length);
  });
}

function registerAuditCase({ current }: { current: Current }, _optional = {}): void {
  test("revision storage retains complete typed and unknown audit envelopes in numeric append order", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    const expected: ContentTypeRevisionInput[] = [];
    for (let version = 1; version <= 12; version += 1) {
      for (const [workspaceId, contentTypeKey] of [["ws-b", "recipe"], ["ws-a", "widget"], ["ws-a", "recipe"]] as const) {
        const stateJson = definition({ workspaceId, key: contentTypeKey, version,
          ...(contentTypeKey === "widget" ? { owner: "widget" } : {}) });
        const input = revision({ workspaceId, contentTypeKey, stateJson });
        await fixture.repo.appendRevision(input);
        expected.push(input);
      }
    }
    const all = await readAudit(fixture);
    assert.deepEqual(auditPayloads({ rows: all }), auditPayloads({ inputs: expected }));
    assert.ok(all.every((row, index) => Number.isSafeInteger(row.seq) && row.seq > (all[index - 1]?.seq ?? 0)));
    for (const [workspaceId, key] of [["ws-a", "recipe"], ["ws-a", "widget"], ["ws-b", "recipe"]] as const) {
      const rows = await readAudit({ ...fixture, workspaceId, key });
      assert.deepEqual(auditPayloads({ rows }), auditPayloads({ inputs: expected.filter(r => r.workspaceId === workspaceId && r.contentTypeKey === key) }));
      assert.deepEqual(rows.map(row => row.state_json.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    }
    assert.deepEqual(await readAudit({ ...fixture, workspaceId: "missing", key: "recipe" }), []);
    assert.deepEqual(await readAudit({ ...fixture, workspaceId: "ws-a", key: "missing" }), []);
  });
}

function registerServiceCase({ current }: { current: Current }, _optional = {}): void {
  test("registration and field replacement persist complete definition snapshots with actor attribution", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    const { deps, indexCalls } = serviceDeps(fixture);
    const original = definition({ key: "journey" });
    const input = { workspaceId: "ws-a", key: "journey", label: original.label, fields: original.fields, actorId: "human-日本語" };
    assert.deepEqual(await registerContentType({ deps, input }), { ok: true, value: { contentType: original } });
    const changed = definition({ key: "journey", label: "Changed 🧭", fields: [{ name: "payload", kind: "json", required: false, queryable: false }], version: 2 });
    assert.deepEqual(await updateContentTypeFields({ deps, input: { ...input, fields: changed.fields, label: changed.label,
      expectedVersion: 1, principalKind: "agent", delegatedByWorkspaceId: "delegate-ws", delegatedById: "delegate-日本語" } }),
    { ok: true, value: { contentType: changed } });
    const rebound = contentTypeRepoFor({ store: fixture.kernel });
    assert.deepEqual(await rebound.findByKey({ workspaceId: "ws-a", key: "journey" }), changed);
    const common = { contentTypeKey: "journey", workspaceId: "ws-a", actorId: "human-日本語", recordedAt: "2026-11-30T00:00:00.000Z" };
    assert.deepEqual(auditPayloads({ rows: await readAudit({ ...fixture, workspaceId: "ws-a", key: "journey" }) }), auditPayloads({ inputs: [
      { ...common, op: "register", stateJson: original, principalKind: null, delegatedByWorkspaceId: null, delegatedById: null },
      { ...common, op: "field-change", stateJson: changed, principalKind: "agent", delegatedByWorkspaceId: "delegate-ws", delegatedById: "delegate-日本語" },
    ] }));
    assert.deepEqual(indexCalls, ["provision", "transition"]);
  });
}

function registerRefusalCase({ current }: { current: Current }, _optional = {}): void {
  test("duplicate registration, stale field edits and forbidden writes preserve both candidate tables", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    const { deps, indexCalls } = serviceDeps(fixture);
    const input = { workspaceId: "ws-a", key: "recipe", label: "Must not persist", fields: [], actorId: "editor" };
    await fixture.repo.appendRevision(revision({}));
    await fixture.repo.appendRevision(revision({ workspaceId: "ws-b" }));
    const before = await snapshot(fixture);
    const duplicate = await registerContentType({ deps, input });
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) assert.ok(duplicate.error instanceof ContentTypeAlreadyExistsError);
    const stale = await updateContentTypeFields({ deps, input: { ...input, expectedVersion: 0 } });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.ok(stale.error instanceof VersionConflictError, "stale version wins over empty fields");
    const denied = { ...deps, authorize: async () => ({ allowed: false, reason: "no_grant" }) };
    const forbidden = await updateContentTypeFields({ deps: denied, input: { ...input, expectedVersion: 1 } });
    assert.equal(forbidden.ok, false);
    if (!forbidden.ok) assert.ok(forbidden.error instanceof ForbiddenError);
    const missing = await registerContentType({ deps: denied, input: { ...input, key: "uncreated" } });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.ok(missing.error instanceof ForbiddenError);
    assert.deepEqual(await snapshot(fixture), before);
    assert.deepEqual(indexCalls, []);
  });
}

function registerConstraintCase({ current }: { current: Current }, _optional = {}): void {
  test("real primary-key and workspace-key refusals leave definitions and revisions intact", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    await fixture.repo.appendRevision(revision({}));
    const before = await snapshot(fixture);
    for (const [id, workspaceId, key] of [["ws-a::recipe", "ws-new", "unused"], ["different-id", "ws-a", "recipe"]] as const) {
      await assert.rejects(fixture.kernel.execute(sql`INSERT INTO content_types
        (id, workspace_id, key, label, fields_json, status, version)
        VALUES (${id}, ${workspaceId}, ${key}, 'duplicate', '[]', 'active', 1)`), UNIQUE_REFUSAL);
      assert.deepEqual(await snapshot(fixture), before);
    }
    // PG identities require this clause to reach the duplicate-seq constraint rather than reject explicit ids.
    const override = fixture.kernel.dialect === "sqlite" ? sql`` : sql`OVERRIDING SYSTEM VALUE`;
    await assert.rejects(fixture.kernel.execute(sql`INSERT INTO content_type_revisions
      (seq, content_type_key, workspace_id, op, state_json, actor_id, principal_kind,
        delegated_by_workspace_id, delegated_by_id, recorded_at) ${override}
      SELECT seq, content_type_key, workspace_id, op, state_json, actor_id, principal_kind,
        delegated_by_workspace_id, delegated_by_id, recorded_at FROM content_type_revisions`), UNIQUE_REFUSAL);
    assert.deepEqual(await snapshot(fixture), before);
    await fixture.repo.save(definition({ key: "after-refusal" }));
    assert.deepEqual(await fixture.repo.findByKey({ workspaceId: "ws-a", key: "after-refusal" }), definition({ key: "after-refusal" }));
    await fixture.repo.appendRevision(revision({ stateJson: definition({ version: 2 }) }));
    assert.deepEqual(auditPayloads({ rows: await readAudit(fixture) }), auditPayloads({ inputs: [revision({}), revision({ stateJson: definition({ version: 2 }) })] }));
  });
}

function registerRetentionCase({ current }: { current: Current }, _optional = {}): void {
  test("the shipped schema retains detached revision history without a parent-delete cascade", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    await fixture.repo.appendRevision(revision({}));
    await fixture.repo.appendRevision(revision({ workspaceId: "ws-b" }));
    const before = await snapshot(fixture);
    // No repository delete port exists. This is a schema characterization, not a lifecycle journey.
    await fixture.kernel.execute(sql`DELETE FROM content_types WHERE workspace_id = 'ws-a' AND key = 'recipe'`);
    const after = await snapshot(fixture);
    assert.deepEqual(after.definitions, before.definitions.filter(r => r.id !== "ws-a::recipe"));
    assert.deepEqual(after.revisions, before.revisions);
    const detached = revision({ contentTypeKey: "never-registered", stateJson: definition({ key: "never-registered" }) });
    await fixture.repo.appendRevision(detached);
    assert.equal(await fixture.repo.findByKey({ workspaceId: "ws-a", key: "never-registered" }), null);
    assert.deepEqual(auditPayloads({ rows: await readAudit({ ...fixture, workspaceId: "ws-a", key: "never-registered" }) }), auditPayloads({ inputs: [detached] }));
  });
}

function registerRollbackCase({ current }: { current: Current }, _optional = {}): void {
  test("a real uniqueness refusal rolls back nested definition and revision writes before a clean retry", async () => {
    const fixture = current();
    await populateDefinitions(fixture);
    await fixture.repo.appendRevision(revision({}));
    await fixture.repo.appendRevision(revision({ workspaceId: "ws-b" }));
    const before = await snapshot(fixture);
    const changed = definition({ label: "Retry 日本語", version: 2 });
    const appended = revision({ stateJson: changed });
    let reachedConstraint = false;
    const write = async () => {
      await fixture.repo.save(changed);
      await fixture.repo.transaction({ fn: async () => {
        await fixture.repo.appendRevision(appended);
        await fixture.repo.save(definition({ key: "new-in-transaction" }));
      } });
    };
    await assert.rejects(fixture.repo.transaction({ fn: async () => {
      await write();
      assert.deepEqual(await fixture.repo.findByKey({ workspaceId: "ws-a", key: "recipe" }), changed);
      assert.equal((await readAudit({ ...fixture, workspaceId: "ws-a", key: "recipe" })).length, 2);
      reachedConstraint = true;
      await fixture.kernel.execute(sql`INSERT INTO content_types
        (id, workspace_id, key, label, fields_json, status, version)
        VALUES ('rollback-conflict', 'ws-a', 'recipe', 'duplicate', '[]', 'active', 1)`);
    } }), UNIQUE_REFUSAL);
    assert.equal(reachedConstraint, true, "the actual uniqueness refusal follows both nested writes");
    assert.deepEqual(await snapshot(fixture), before);
    await fixture.repo.transaction({ fn: write });
    assert.deepEqual(await fixture.repo.findByKey({ workspaceId: "ws-a", key: "recipe" }), changed);
    const after = await snapshot(fixture);
    assert.equal(after.definitions.length, before.definitions.length + 1);
    assert.deepEqual(await fixture.repo.findByKey({ workspaceId: "ws-a", key: "new-in-transaction" }), definition({ key: "new-in-transaction" }));
    assert.equal(after.revisions.length, before.revisions.length + 1);
    assert.deepEqual(auditPayloads({ rows: await readAudit({ ...fixture, workspaceId: "ws-a", key: "recipe" }) }), auditPayloads({ inputs: [revision({}), appended] }));
    assert.deepEqual(after.revisions.filter(r => r.workspace_id === "ws-b"), before.revisions.filter(r => r.workspace_id === "ws-b"));
    assert.deepEqual(after.definitions.filter(r => !["ws-a::recipe", "ws-a::new-in-transaction"].includes(r.id)), before.definitions.filter(r => r.id !== "ws-a::recipe"));
  });
}
