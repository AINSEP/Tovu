import { SqlTaxonomyRepo, SqlTermRepo, SqlEntryTermRepo, SqlTaxonomyRevisionRepo } from "@jini-ai/cms/taxonomy/sql";
import { TAXONOMY_TABLES } from "#src/platform/db/content-tables";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import assert from "node:assert/strict";
import test from "node:test";

import { openContentDb } from "#src/platform/db/sqlite/content-db";
import type { TaxonomyPublishPorts } from "@jini-ai/cms/taxonomy/publish-ports";
import { applyReport, makeSite, packAll, plan, registerOnly, roundTrip, WORKSPACE_ID } from "#src/features/publish-content/__tests__/round-trip-harness";
import { InMemoryContentLookup } from "@jini-ai/cms/taxonomy";
import { contributeTaxonomyPublish, contributeTermPublish } from "@jini-ai/cms/taxonomy/site/publish-content";
import { repoPublishBindings } from "#src/server/runtime/composition/publish-content-manifest";
import { buildPublishContentCatalog } from "#src/features/publish-content/type-registry";
function ports(): TaxonomyPublishPorts & { taxonomies: SqlTaxonomyRepo; terms: SqlTermRepo } {
  const db = openContentDb({ filePath: ":memory:" });
  return {
    taxonomies: new SqlTaxonomyRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WORKSPACE_ID }, {}),
    terms: new SqlTermRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WORKSPACE_ID }, {}),
    entryTerms: new SqlEntryTermRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WORKSPACE_ID }, {}),
    revisions: new SqlTaxonomyRevisionRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId: WORKSPACE_ID }, {}),
    stampWatermark: () => {},
    contentLookup: new InMemoryContentLookup({}),
    contentTypeTaxonomyPolicy: { taxonomiesFor: async () => null },
  };
}

const at = "2026-09-01T00:00:00.000Z";

async function sites() {
  registerOnly([contributeTermPublish(repoPublishBindings), contributeTaxonomyPublish(repoPublishBindings)]);
  const src = ports();
  const dst = ports();
  await src.taxonomies.insert({ id: "tx-cat", name: "Category", hierarchical: true, status: "active", updatedAt: at, version: 2 });
  await src.taxonomies.insert({ id: "tx-old", name: "Old", hierarchical: false, status: "trash", updatedAt: at, version: 1 });
  // Child inserted before its parent: pack must still put the parent first.
  await src.terms.insert({ id: "t-child", taxonomyId: "tx-cat", parentId: "t-root", name: "Espresso", status: "active", updatedAt: at, version: 1 });
  await src.terms.insert({ id: "t-root", taxonomyId: "tx-cat", parentId: null, name: "Coffee", status: "active", updatedAt: at, version: 4 });
  return { src, dst, source: makeSite({ taxonomy: src, term: src }, "src"), dest: makeSite({ taxonomy: dst, term: dst }, "dst") };
}

test("taxonomy + term round trip: taxonomy first, parent term before child, ids kept, then unchanged", async () => {
  const { dst, source, dest } = await sites();
  const { first, second, entities, destinationPack } = await roundTrip(source, dest);

  assert.deepEqual(first.applyOrder.slice(0, 2), ["taxonomy", "term"]);
  assert.deepEqual(first.rows.map((r) => [r.entityId, r.outcome]), [["tx-cat", "created"], ["t-root", "created"], ["t-child", "created"]]);
  assert.deepEqual(second.rows.map((r) => r.outcome), ["unchanged", "unchanged", "unchanged"]);
  assert.deepEqual(destinationPack.map((e) => e.contentHash), entities.map((e) => e.contentHash));
  assert.equal((await dst.terms.findByIdFull({ id: "t-child" }))?.parentId, "t-root");
});

test("term: a rename and a reparent on the source update the destination in place (forced)", async () => {
  const { src, source, dest, dst } = await sites();
  await roundTrip(source, dest);
  await src.terms.insert({ id: "t-tea", taxonomyId: "tx-cat", parentId: null, name: "Tea", status: "active", updatedAt: at, version: 1 });
  await src.terms.update({ id: "t-child", taxonomyId: "tx-cat", parentId: "t-tea", name: "Matcha", status: "active", updatedAt: at, version: 2 });

  const entities = await packAll(source);
  const report = await plan(entities, dest, ["term:t-child"]);
  await applyReport(report, entities, dest);

  const moved = await dst.terms.findByIdFull({ id: "t-child" });
  assert.equal(moved?.name, "Matcha");
  assert.equal(moved?.parentId, "t-tea");
  assert.deepEqual((await plan(await packAll(source), dest)).rows.map((r) => r.outcome), ["unchanged", "unchanged", "unchanged", "unchanged"]);
});

test("taxonomy: a trashed destination row and a same-named group under another id both refuse", async () => {
  const { dst, source, dest } = await sites();
  await dst.taxonomies.insert({ id: "tx-cat", name: "Category", hierarchical: true, status: "trash", updatedAt: at, version: 1 });
  const trashed = await plan(await packAll(source), dest);
  assert.equal(trashed.rows[0]?.outcome, "blocked");
  assert.match(trashed.rows[0]?.reason ?? "", /trash/i);

  const again = await sites();
  await again.dst.taxonomies.insert({ id: "tx-dupe", name: "Category", hierarchical: true, status: "active", updatedAt: at, version: 1 });
  const clash = await plan(await packAll(again.source), again.dest);
  assert.equal(clash.rows[0]?.outcome, "blocked");
  assert.match(clash.rows[0]?.reason ?? "", /tx-dupe/);
});

test("taxonomy: the same id created at the destination after the plan is a conflict", async () => {
  const { dst, source, dest } = await sites();
  const entities = await packAll(source);
  const report = await plan(entities, dest);
  await dst.taxonomies.insert({ id: "tx-cat", name: "Category", hierarchical: true, status: "active", updatedAt: at, version: 1 });
  await assert.rejects(applyReport(report, entities, dest), (err: Error & { rowOutcome?: string }) => err.rowOutcome === "conflict");
});

// FIX 19 (P10-H2): the import writer records the trusted actor its channel supplied — on the change
// on the `taxonomy.imported` event (taxonomy records a revision row, not a change set) — not no kind at all.
test("import attribution: the taxonomy.imported event carries the channel's actor kind", async () => {
  const { source, dest } = await sites();
  const actor = { id: "owner", kind: "agent" } as const;
  const entities = await packAll(source);
  const report = await plan(entities, dest);
  // Why not `applyReport`: the harness stands in for the apply ceremony with a fixed `user` actor
  // (as `apply-report.ts` merges the ceremony's actor over the run's deps), so a kind other than that
  // default has to reach the handler the way the ceremony hands it over — on the catalog's deps.
  const { handlerByType } = buildPublishContentCatalog({ ...dest, mutationActor: actor });
  for (const row of report.rows.filter((r) => r.writes)) {
    const entity = entities.find((e) => e.entityType === row.entityType && e.id === row.entityId)!;
    await handlerByType.get(row.entityType)!.apply({ entity, expectedVersion: undefined, principalId: "owner", idempotencyKey: `idem-${row.entityId}` });
  }
  const records = await (dest.outbox as unknown as { claimPending(i: { batchSize: number; nowIso: string }): Promise<{ event: { name: string; actor?: unknown } }[]> }).claimPending({ batchSize: 500, nowIso: "2999-01-01T00:00:00.000Z" });
  const imported = records.map((r) => r.event).filter((e) => e.name === "taxonomy.imported");
  assert.equal(imported.length, 1);
  assert.deepEqual(imported[0]?.actor, actor);
});
