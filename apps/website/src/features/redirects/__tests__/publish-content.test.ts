import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import {
  createVerifiedOrigin,
  InMemoryOriginSettingRepo,
  OriginRegistry,
} from "@jini-ai/core/contracts/server/verified-origin";
import { PublishContentApplyRowError } from "@jini-ai/cms/publish/transfer";
import type { PublishContentDeps } from "#src/features/publish-content/type-registry";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";

import { redirectMatcher } from "@jini-ai/cms/redirects";
import type { RedirectDbHandle } from "@jini-ai/cms/redirects/sql";
import { contributeRedirectPublish } from "@jini-ai/cms/redirects/site/publish-content";
import { REDIRECT_TABLES } from "@tovu/contracts/redirect-tables";
import { createRepoPublishHandler } from "@jini-ai/cms/publish/content/repo-handler";
import { createRedirect, tombstoneRedirect, updateRedirect, type RedirectsWriteDeps } from "@jini-ai/cms/redirects";
import { InMemoryRedirectRepo } from "@jini-ai/cms/redirects";
import { isNeverInTrash, removeVia, restoreVia } from "./remove-redirect-double.js";

/**
 * @file S2 (`redirect` publish type) — `@jini-ai/cms/redirects/site/publish-content`. Mirrors
 * `redirects.test.ts`'s own `makeDeps()` fixture exactly (same real `redirectMatcher`, real
 * `OriginRegistry`, `InMemoryOutbox`, `removeVia`) rather than a second, drifting fake write-deps
 * builder, so this file's `precheck()`/`apply()` assertions exercise the SAME validation rules the
 * write chokepoint itself runs.
 */

const WORKSPACE_ID = "workspace-1";
const ACTOR_ID = "user-1";

function makeWriteDeps(opts: { redirectAllowlist?: string[] } = {}): RedirectsWriteDeps {
  const repo = new InMemoryRedirectRepo();
  const originRepo = new InMemoryOriginSettingRepo({ seeds: [
    {
      workspaceId: WORKSPACE_ID,
      origin: createVerifiedOrigin({
        scheme: "https",
        host: "trusted.example",
        verifiedAt: "2026-07-13T00:00:00.000Z",
        source: "workspace-setting",
      }),
      redirectAllowlist: opts.redirectAllowlist ?? [],
    },
  ] });
  let clockTick = 0;
  let idTick = 0;
  return {
    repo,
    remove: removeVia(repo as unknown as Parameters<typeof removeVia>[0]),
    isInTrash: isNeverInTrash,
    restore: restoreVia(repo as unknown as Parameters<typeof removeVia>[0]),
    db: repo as unknown as RedirectDbHandle,
    transaction: async (fn) => fn(),
    reservedSegments: RESERVED_SEGMENTS,
    matcher: redirectMatcher,
    originRegistry: new OriginRegistry({ repo: originRepo }),
    clock: { nowMs: () => Date.parse(`2026-09-24T00:00:${String(clockTick++).padStart(2, "0")}.000Z`) },
    idGen: { newId: () => `redirect-${++idTick}` },
    outbox: new InMemoryOutbox(),
  };
}

function makePublishDeps(redirectsWriteDeps?: RedirectsWriteDeps): PublishContentDeps {
  return {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse("2026-09-24T00:00:00.000Z") },
    idGen: { newId: () => "unused-in-these-tests" },
    ports: redirectsWriteDeps === undefined ? {} : { redirect: redirectsWriteDeps },
  };
}

/** A minimal, otherwise-valid `PackedEntity` — every test overrides only what it cares about. */
function packedEntity(id: string, state: Record<string, unknown>): PackedEntity {
  return { entityType: "redirect", id, schemaVersion: 1, contentHash: "unused-in-these-tests", hashVersion: 1, requiredBlobs: [], state };
}

// ---------------------------------------------------------------------------
// pack()
// ---------------------------------------------------------------------------

test("pack() yields nothing when redirectsWriteDeps is absent", async () => {
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(undefined));
  const entities: PackedEntity[] = [];
  for await (const entity of handler.pack()) entities.push(entity);
  assert.deepEqual(entities, []);
});

test("pack() skips a disabled (tombstoned) row and packs an active one, keyed by natural key", async () => {
  const writeDeps = makeWriteDeps();
  await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/live", toTarget: "/new-live", statusCode: 301, actorId: ACTOR_ID },
  });
  const { record: disabledSeed } = await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/gone", toTarget: "/new-gone", statusCode: 301, actorId: ACTOR_ID },
  });
  await tombstoneRedirect({ deps: writeDeps, input: { workspaceId: WORKSPACE_ID, id: disabledSeed.id, actorId: ACTOR_ID } });

  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));
  const entities: PackedEntity[] = [];
  for await (const entity of handler.pack()) entities.push(entity);

  assert.deepEqual(
    entities.map((e) => e.id),
    ["exact:/live"]
  );
  assert.equal(entities[0].state.fromPattern, "/live");
});

test("pack() packs a plain-English title so the Publish dialog never falls back to a short id", async () => {
  // planner.ts's `entityDisplayLabel` only reads `slug`/`title`/`name`/`filename` off packed state,
  // and no `RedirectRecord` field is named any of those — without a `title` here, the dialog fell
  // back to `entityId.slice(0, 8)`, and a redirect's natural key (`"exact:/old-promo"`) truncated to
  // an unreadable `"exact:/o"` (owner report, 2026-09-25).
  const writeDeps = makeWriteDeps();
  await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/old-promo", toTarget: "/new-promo", statusCode: 301, actorId: ACTOR_ID },
  });
  await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "prefix", fromPattern: "/blog", toTarget: "/posts", statusCode: 301, actorId: ACTOR_ID },
  });

  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));
  const entities: PackedEntity[] = [];
  for await (const entity of handler.pack()) entities.push(entity);
  const titleByFromPattern = new Map(entities.map((e) => [e.state.fromPattern, e.state.title]));

  assert.equal(titleByFromPattern.get("/old-promo"), "/old-promo → /new-promo");
  assert.equal(titleByFromPattern.get("/blog"), "starts with /blog → /posts");
});

// ---------------------------------------------------------------------------
// inspect() — natural-key resolution (S2 design: the packed id is NEVER the per-install row id)
// ---------------------------------------------------------------------------

test("inspect() resolves an existing destination row by natural key, not by the per-install row id", async () => {
  const writeDeps = makeWriteDeps();
  const { record } = await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/old-docs", toTarget: "/new-docs", statusCode: 301, actorId: ACTOR_ID },
  });
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  const naturalKeyId = "exact:/old-docs";
  assert.notEqual(naturalKeyId, record.id, "the natural key must not collide with the minted row id");

  const result = await handler.inspect({ id: naturalKeyId });
  assert.ok(result);
  assert.equal(result?.version, record.version);
});

test("inspect() returns null for a malformed id, a missing row, or an absent redirectsWriteDeps", async () => {
  const writeDeps = makeWriteDeps();
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));
  assert.equal(await handler.inspect({ id: "no-colon-in-this-id" }), null);
  assert.equal(await handler.inspect({ id: "exact:/does-not-exist" }), null);

  const noDepsHandler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(undefined));
  assert.equal(await noDepsHandler.inspect({ id: "exact:/whatever" }), null);
});

// ---------------------------------------------------------------------------
// precheck()
// ---------------------------------------------------------------------------

test("precheck() rejects a loop with the exact chokepoint message text", async () => {
  const writeDeps = makeWriteDeps();
  await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/a", toTarget: "/b", statusCode: 301, actorId: ACTOR_ID },
  });
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  const reason = await handler.precheck({ entity: packedEntity("exact:/b", { matchType: "exact", fromPattern: "/b", toTarget: "/a", statusCode: 301, status: "active", override: false, priority: 0 }) });

  assert.equal(reason, "redirect from '/b' would create a cycle via '/a' (resolves back to '/b')");
});

test("precheck() reports a message rather than throwing when redirectsWriteDeps is absent", async () => {
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(undefined));
  const reason = await handler.precheck({ entity: packedEntity("exact:/x", {}) });
  assert.ok(typeof reason === "string");
  assert.match(reason, /no redirect port wired/);
});

// ---------------------------------------------------------------------------
// apply()
// ---------------------------------------------------------------------------

for (const statusCode of [301, 302, 307, 308] as const) {
test(`apply() creates a ${statusCode} redirect and carries all transferred fields including override`, async () => {
  const writeDeps = makeWriteDeps();
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  const { changeSetId } = await handler.apply({
    entity: packedEntity("exact:/folded-stub", {
      matchType: "exact",
      fromPattern: "/folded-stub",
      toTarget: "/new-home",
      statusCode,
      status: "active",
      override: true,
      priority: 0,
    }),
    expectedVersion: undefined,
    principalId: "operator-1",
    idempotencyKey: "idem-1",
  });

  assert.ok(changeSetId);
  const landed = await writeDeps.repo.findById({ workspaceId: WORKSPACE_ID, id: changeSetId });
  assert.equal(landed?.fromPattern, "/folded-stub");
  assert.equal(landed?.override, true, "override must carry through so the redirect wins over an existing live page (D3)");
  assert.equal(landed?.source, "import");
  assert.deepEqual({ matchType: landed?.matchType, fromPattern: landed?.fromPattern, toTarget: landed?.toTarget,
    statusCode: landed?.statusCode, status: landed?.status, override: landed?.override, priority: landed?.priority },
    { matchType: "exact", fromPattern: "/folded-stub", toTarget: "/new-home", statusCode, status: "active", override: true, priority: 0 });
});
}

test("apply() updates an existing destination row, re-resolved by natural key", async () => {
  const writeDeps = makeWriteDeps();
  const { record: seed } = await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/old-docs", toTarget: "/new-docs", statusCode: 301, actorId: ACTOR_ID },
  });
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  const { changeSetId } = await handler.apply({
    entity: packedEntity("exact:/old-docs", {
      matchType: "exact",
      fromPattern: "/old-docs",
      toTarget: "/newer-docs",
      statusCode: 301,
      status: "active",
      override: false,
      priority: 5,
    }),
    expectedVersion: seed.version,
    principalId: "operator-1",
    idempotencyKey: "idem-2",
  });

  assert.equal(changeSetId, seed.id);
  const landed = await writeDeps.repo.findById({ workspaceId: WORKSPACE_ID, id: seed.id });
  assert.equal(landed?.toTarget, "/newer-docs");
  assert.equal(landed?.priority, 5);
  assert.equal(landed?.version, seed.version + 1);
});

test("apply() throws loudly (not a row downgrade) when redirectsWriteDeps is absent", async () => {
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(undefined));
  await assert.rejects(
    () =>
      handler.apply({
        entity: packedEntity("exact:/x", {}),
        expectedVersion: undefined,
        principalId: "operator-1",
        idempotencyKey: "idem-3",
      }),
    /requires PublishContentDeps\.ports\.redirect/
  );
});

test("apply() downgrades a refused write (disallowed target) to a blocked row instead of aborting the run", async () => {
  const writeDeps = makeWriteDeps(); // empty allowlist -> an off-site absolute target is refused
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  await assert.rejects(
    () =>
      handler.apply({
        entity: packedEntity("exact:/blocked", {
          matchType: "exact",
          fromPattern: "/blocked",
          toTarget: "https://not-allowed.example/x",
          statusCode: 301,
          status: "active",
          override: false,
          priority: 0,
        }),
        expectedVersion: undefined,
        principalId: "operator-1",
        idempotencyKey: "idem-4",
      }),
    (err: unknown) => err instanceof PublishContentApplyRowError && err.rowOutcome === "blocked"
  );
});

test("apply() accepts an allowlisted external destination and refuses lookalike hosts without writing", async () => {
  const writeDeps = makeWriteDeps({ redirectAllowlist: ["partner.example"] });
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));
  const state = { matchType: "exact", fromPattern: "/partner", toTarget: "https://partner.example/landing",
    statusCode: 307, status: "active", override: true, priority: 19 };
  const request = { entity: packedEntity("exact:/partner", state), expectedVersion: undefined,
    principalId: "operator-1", idempotencyKey: "allowlisted-target" };

  assert.equal(await handler.precheck({ entity: request.entity }), null);
  const { changeSetId } = await handler.apply(request);
  const landed = await writeDeps.repo.findById({ workspaceId: WORKSPACE_ID, id: changeSetId });
  assert.ok(landed);
  assert.deepEqual({ fromPattern: landed.fromPattern, toTarget: landed.toTarget, statusCode: landed.statusCode,
    status: landed.status, override: landed.override, priority: landed.priority, createdByPrincipal: landed.createdByPrincipal },
  { fromPattern: "/partner", toTarget: "https://partner.example/landing", statusCode: 307,
    status: "active", override: true, priority: 19, createdByPrincipal: "operator-1" });

  for (const host of ["evil-partner.example", "partner.example.evil.test"]) {
    const target = `https://${host}/landing`;
    const entity = packedEntity("exact:/lookalike", { ...state, fromPattern: "/lookalike", toTarget: target });
    const message = `toTarget '${target}' is not an allowed redirect destination`;
    assert.equal(await handler.precheck({ entity }), message);
    await assert.rejects(() => handler.apply({ ...request, entity, idempotencyKey: host }), (error: unknown) => {
      assert.ok(error instanceof PublishContentApplyRowError);
      assert.equal(error.rowOutcome, "blocked");
      assert.equal(error.message, message);
      return true;
    });
    assert.deepEqual(await writeDeps.repo.list({ workspaceId: WORKSPACE_ID }), [landed]);
  }
});

test("apply() reports a conflict when the destination row disappeared between plan and apply", async () => {
  const writeDeps = makeWriteDeps();
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  await assert.rejects(
    () =>
      handler.apply({
        entity: packedEntity("exact:/never-existed", {
          matchType: "exact",
          fromPattern: "/never-existed",
          toTarget: "/x",
          statusCode: 301,
          status: "active",
          override: false,
          priority: 0,
        }),
        expectedVersion: 1,
        principalId: "operator-1",
        idempotencyKey: "idem-5",
      }),
    (err: unknown) => err instanceof PublishContentApplyRowError && err.rowOutcome === "conflict"
  );
});

test("apply() preserves a concurrent natural-key redirect edit and rejects a repeated stale request", async () => {
  const writeDeps = makeWriteDeps();
  const { record: seed } = await createRedirect({ deps: writeDeps, input: {
    workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/old-docs", toTarget: "/initial",
    statusCode: 301, actorId: ACTOR_ID,
  } });
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));
  const planned = await handler.inspect({ id: "exact:/old-docs" });
  await updateRedirect({ deps: writeDeps, input: {
    workspaceId: WORKSPACE_ID, id: seed.id,
    toTarget: "/operator-edit", statusCode: 307, actorId: ACTOR_ID,
  } });
  const before = await writeDeps.repo.findById({ workspaceId: WORKSPACE_ID, id: seed.id });
  const request = { entity: packedEntity("exact:/old-docs", { matchType: "exact", fromPattern: "/old-docs",
    toTarget: "/incoming", statusCode: 302, status: "active", override: true, priority: 5 }),
    expectedVersion: planned!.version, principalId: "operator-1", idempotencyKey: "stale-retry",
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(() => handler.apply(request), (error: unknown) => {
      assert.ok(error instanceof PublishContentApplyRowError);
      assert.equal(error.rowOutcome, "conflict");
      assert.match(error.message, /expected version 1, found version 2/);
      return true;
    });
    assert.deepEqual(await writeDeps.repo.findById({ workspaceId: WORKSPACE_ID, id: seed.id }), before);
  }
});

test("precheck() names a malformed natural key instead of validating fields", async () => {
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(makeWriteDeps()));
  const reason = await handler.precheck({ entity: packedEntity("no-colon", { matchType: "exact", fromPattern: "/x", toTarget: "/y", statusCode: 301 }) });
  assert.ok(typeof reason === "string");
  assert.match(reason, /no-colon/);
  assert.ok(typeof reason === "string");
  assert.match(reason, /matchType:fromPattern/);
});

test("apply() refuses a malformed natural key loudly before any write", async () => {
  const writeDeps = makeWriteDeps();
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));
  await assert.rejects(
    () => handler.apply({ entity: packedEntity("no-colon", { matchType: "exact", fromPattern: "/x", toTarget: "/y", statusCode: 301 }),
      expectedVersion: undefined, principalId: "operator-1", idempotencyKey: "idem-bad" }),
    /malformed natural key 'no-colon'/,
  );
  assert.deepEqual(await writeDeps.repo.list({ workspaceId: WORKSPACE_ID }), []);
});

test("apply() updating a row from a bundle with no status keeps the redirect active", async () => {
  const writeDeps = makeWriteDeps();
  const { record: seed } = await createRedirect({
    deps: writeDeps,
    input: { workspaceId: WORKSPACE_ID, matchType: "exact", fromPattern: "/old-faq", toTarget: "/faq", statusCode: 301, actorId: ACTOR_ID },
  });
  const handler = contributeRedirectPublish({ createRepoPublishHandler, redirectsTable: REDIRECT_TABLES.redirects }).build(makePublishDeps(writeDeps));

  await handler.apply({
    entity: packedEntity("exact:/old-faq", { matchType: "exact", fromPattern: "/old-faq", toTarget: "/help", statusCode: 301, override: false, priority: 0 }),
    expectedVersion: seed.version, principalId: "operator-1", idempotencyKey: "idem-nostatus",
  });

  const landed = await writeDeps.repo.findById({ workspaceId: WORKSPACE_ID, id: seed.id });
  assert.equal(landed?.toTarget, "/help");
  assert.equal(landed?.status, "active");
});
