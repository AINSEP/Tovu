import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createSystemClock, createRandomUuidGenerator } from '@jini-ai/platform/system';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type ToolExecutionContext } from "@jini-ai/core";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildDatabaseRegistrations, type DatabaseToolDeps } from "../../tool-registrations.js";

/**
 * @file RED->GREEN for the 500-redact defect: `database_query_timeline`/`backup_create_restore_point`
 * both used to reject a non-object `input` with a bare `Error`, which `@jini-ai/daemon`'s
 * `ToolExecutor` tags `errorKind: 'internal'` — redacted by `@jini-ai/http-kit`'s
 * `delegatedToolExecuteRoute` (SEC-005) into a message-stripped 500, instead of a 400 carrying the
 * actionable reason. Both now throw `@jini-ai/core`'s `ToolInputError`, mirroring
 * `features/post/tool-registrations.ts`'s `requirePostKind`/`requirePostStatus` fix. Asserting
 * `instanceof ToolInputError` directly is the exact fact `ToolExecutor.execute` branches on
 * (`tool-executor.ts`: `err instanceof ToolInputError ? 'validation' : 'internal'`), so this proves
 * the classification the wire-level fix depends on without re-driving the whole HTTP route.
 */

/** Match the former default confirmation exchange for direct registration fixtures. */
function fixtureSurfaces(_required = {}, _optional = {}) {
  return { surfaceExchanges: createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui",
  }) };
}

function ctxWithInput(input: unknown): ToolExecutionContext {
  return { executionId: "e1", principal: { id: "p1" }, run: { id: "r1" }, input, signal: new AbortController().signal };
}

function buildTool(id: string) {
  const deps = createRouteDeps() as unknown as DatabaseToolDeps;
  const registration = buildDatabaseRegistrations({ routeDeps: deps, mutationActor: ({ principalId }) => ({ id: principalId, kind: "agent" }) }, { surfaces: fixtureSurfaces({}) }).find((r) => r.descriptor.id === id);
  assert.ok(registration, `expected '${id}' to be wired`);
  return registration;
}

test("database_query_timeline: a non-object input is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const registration = buildTool("database_query_timeline");
  await assert.rejects(
    () => registration.handler(ctxWithInput("not-an-object")),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      assert.match((err as Error).message, /input must be an object/);
      return true;
    },
  );
});

test("backup_create_restore_point: a non-object input is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const registration = buildTool("backup_create_restore_point");
  await assert.rejects(
    () => registration.handler(ctxWithInput("not-an-object")),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      assert.match((err as Error).message, /input must be an object/);
      return true;
    },
  );
});

// REGRESSION (fix-plan C6a): `limit` went straight to the ledger — 0 read an empty page and 300 hit
// getTimeline's cap as a plain Error, redacted to INTERNAL. Through Tovu's own wiring.
test("database_query_timeline: limit 300 is capped to 200 rows, limit 0 is refused before any read", async () => {
  const queriedLimits: number[] = [];
  const base = createRouteDeps() as unknown as DatabaseToolDeps;
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: `row-${i}`, kind: "core.migration", createdAt: "2026-09-24T00:00:00.000Z", restorePointId: null, outcome: "success" }));
  const deps: DatabaseToolDeps = {
    ...base,
    authorize: async () => ({ allowed: true, reason: "test" }),
    databaseLedgerRepo: { ...base.databaseLedgerRepo, query: async (filter) => { queriedLimits.push(filter.limit); return { items: rows.slice(0, filter.limit), nextCursor: null }; } },
  };
  const registration = buildDatabaseRegistrations({ routeDeps: deps, mutationActor: ({ principalId }) => ({ id: principalId, kind: "agent" }) }, { surfaces: fixtureSurfaces({}) }).find((r) => r.descriptor.id === "database_query_timeline")!;

  const page = (await registration.handler(ctxWithInput({ limit: 300 }))) as { items: unknown[] };
  assert.equal(page.items.length, 200);
  await assert.rejects(registration.handler(ctxWithInput({ limit: 0 })), (err: unknown) => {
    assert.ok(err instanceof ToolInputError);
    assert.equal((err as Error).message, "'limit' must be an integer between 1 and 200");
    return true;
  });
  assert.deepEqual(queriedLimits, [200]);
});
