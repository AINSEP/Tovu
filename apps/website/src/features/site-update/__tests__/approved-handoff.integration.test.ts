import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceEmitter, ToolExecutionContext, ToolRegistration } from "@jini-ai/core";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { createFakeSiteUpdate, type FakeSiteUpdateOptions, type SiteRelease } from "@jini-ai/devops/deploy";
import { buildSiteUpdateRegistrations, type SiteUpdateRuntime, type SiteUpdateToolDeps } from "../tools.js";

import type { PreparedSiteUpdate } from "@jini-ai/devops/deploy";
import { handOffApproved } from "../approved-handoff.js";

/** @file The approved hand-off: nothing reaches the update supervisor without the owner's click and an uncancelled preparation. */

const APPLY = "site_update_apply";
const OWNER = "owner-1";

function setup({ abortDuringPreparation }: { abortDuringPreparation?: AbortController } = {}) {
  const fake = createFakeSiteUpdate({ runningVersion: "1.2.0", latest: { version: "1.3.0", notes: "Faster pages." } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const supervisor: string[] = [];
  const lock: string[] = [];
  const readiness = { check: async (...args: Parameters<typeof fake.ports.readiness.check>) => { abortDuringPreparation?.abort(); return fake.ports.readiness.check(...args); } };
  const handoff = {
    submitPrepared: async ({ prepared }: { prepared: PreparedSiteUpdate }) => { supervisor.push(`submit:${prepared.plan.toVersion}`); return { operationId: "op-1" }; },
    readLastAttempt: async () => { supervisor.push("read"); return undefined; },
  };
  const deps: SiteUpdateToolDeps & { runtime: SiteUpdateRuntime } = {
    authorize: async () => {},
    readOwnerId: async () => OWNER,
    runtime: { feed: fake.feed, site: fake.ports.site, backup: fake.ports.backup, readiness, ids: fake.ports.ids, runningVersion: async () => fake.state.liveVersion, handoff,
      lock: { withLock: async ({ run }) => { lock.push("acquire"); try { return await run(); } finally { lock.push("release"); } } } },
  };
  const tool = buildSiteUpdateRegistrations(deps, { surfaceExchanges }).find((r) => r.descriptor.id === APPLY)!;
  return { fake, surfaceExchanges, tool, supervisor, lock };
}

async function approve({ tool, store, decision, controller }: { tool: ToolRegistration; store: ReturnType<typeof setup>["surfaceExchanges"]; decision: "confirm" | "cancel"; controller: AbortController }) {
  const emitted: unknown[] = [];
  const ctx = { executionId: "e", principal: { id: OWNER }, run: { id: "r" }, input: {}, signal: controller.signal } as ToolExecutionContext;
  const pending = tool.handler(ctx, { emitSurface: async (s: unknown) => void emitted.push(s) } as never) as Promise<Record<string, unknown>>;
  pending.catch(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  const ui = (emitted[0] as { payload: { resource: UIResource } }).payload.resource;
  return { pending, answer: () => {
    const plan = JSON.parse(ui.resource.text.match(/var PLAN = (.+);/)![1]!) as Record<string, { params: Record<string, unknown> }>;
    const params = plan[decision]!.params;
    return store.deliver({ exchangeId: params[SURFACE_EXCHANGE_ID_PARAM] as string, principalId: OWNER, params }, { toolId: APPLY });
  } };
}

test("declining the card or cancelling before acceptance leaves the supervisor untouched", async () => {
  const declined = setup();
  const card = await approve({ tool: declined.tool, store: declined.surfaceExchanges, decision: "cancel", controller: new AbortController() });
  await card.answer();
  assert.equal((await card.pending).applied, false);
  assert.deepEqual(declined.supervisor, [], "declining the card never reaches the supervisor");

  const early = setup();
  const controller = new AbortController();
  const earlyCard = await approve({ tool: early.tool, store: early.surfaceExchanges, decision: "confirm", controller });
  controller.abort();
  await earlyCard.answer();
  await earlyCard.pending.catch(() => undefined);
  assert.deepEqual(early.supervisor, [], "cancelled before preparation: no supervisor call");
  assert.deepEqual(early.fake.calls.filter((call) => call.startsWith("backup")), [], "and no backup was taken");

  const late = new AbortController();
  const during = setup({ abortDuringPreparation: late });
  const lateCard = await approve({ tool: during.tool, store: during.surfaceExchanges, decision: "confirm", controller: late });
  await lateCard.answer();
  await lateCard.pending.catch(() => undefined);
  assert.deepEqual(during.supervisor, [], "cancelled during preparation: the lease is released without a submit");
  assert.deepEqual(during.lock, ["acquire", "release"]);

  const accepted = setup();
  const okCard = await approve({ tool: accepted.tool, store: accepted.surfaceExchanges, decision: "confirm", controller: new AbortController() });
  await okCard.answer();
  assert.deepEqual(await okCard.pending, { applied: false, outcome: "updating", operationId: "op-1", message: "Updating to 1.3.0. The site restarts on the new version and is put back on 1.2.0 if it does not work." });
  assert.deepEqual(accepted.supervisor, ["submit:1.3.0"]);
});

test("after submit starts the durable supervisor accepts without inheriting the caller signal", async () => {
  const controller = new AbortController();
  const plan = { fromVersion: "1.2.0", toVersion: "1.3.0", notes: "Release notes." };
  const submissions: unknown[] = [];
  const result = await handOffApproved({
    plan,
    approvedBy: OWNER,
    ports: {
      ids: { newId: () => assert.fail("preparing this update should need no error id") },
      backup: { createBackup: async (required, optional) => {
        assert.deepEqual([required, optional], [{ fromVersion: "1.2.0" }, { signal: controller.signal }]);
        return { backupId: "backup-opaque" };
      } },
      readiness: { check: async (required, optional) => {
        assert.deepEqual([required, optional], [{ toVersion: "1.3.0" }, { signal: controller.signal, backupId: "backup-opaque", fromVersion: "1.2.0" }]);
        return { status: "ok" };
      } },
    },
    handoff: {
      submitPrepared: async ({ prepared }, options) => {
        submissions.push([prepared.plan, prepared.backupId, options]);
        // The caller disconnects during submission. The supervisor has a separate lifetime.
        controller.abort();
        options?.signal?.throwIfAborted();
        return { operationId: "durable-update-1" };
      },
      readLastAttempt: async () => assert.fail("handoff does not read status"),
    },
  }, { signal: controller.signal });
  assert.deepEqual(submissions, [[{ fromVersion: "1.2.0", toVersion: "1.3.0", notes: "Release notes." }, "backup-opaque", undefined]]);
  assert.deepEqual(result, {
    applied: false, outcome: "updating", operationId: "durable-update-1",
    message: "Updating to 1.3.0. The site restarts on the new version and is put back on 1.2.0 if it does not work.",
  });
});

test("an already cancelled handoff returns the cancellation without preparing or submitting", async () => {
  const result = await handOffApproved({
    plan: { fromVersion: "1.2.0", toVersion: "1.3.0", notes: "Release notes." },
    approvedBy: OWNER,
    ports: {
      ids: { newId: () => assert.fail("cancellation needs no error id") },
      backup: { createBackup: async () => assert.fail("cancellation must precede backup") },
      readiness: { check: async () => assert.fail("cancellation must precede readiness") },
    },
    handoff: {
      submitPrepared: async () => assert.fail("a cancelled update must not be submitted"),
      readLastAttempt: async () => assert.fail("handoff must not read status"),
    },
  }, { signal: AbortSignal.abort(new Error("caller disconnected")) });
  assert.deepEqual(result, {
    applied: false, outcome: "cancelled",
    message: "The update was cancelled before it started. Nothing was changed.",
  });
});

test("blocked preparation returns the kept backup and exact reason without an error id or submission", async () => {
  const signal = new AbortController().signal;
  const calls: unknown[] = [];
  const result = await handOffApproved({
    plan: { fromVersion: "1.2.0", toVersion: "1.3.0", notes: "Release notes." },
    approvedBy: OWNER,
    ports: {
      ids: { newId: () => assert.fail("a blocked rehearsal is not an internal error") },
      backup: { createBackup: async (required, optional) => {
        calls.push(["backup", required, optional]);
        return { backupId: "kept-backup-42" };
      } },
      readiness: { check: async (required, optional) => {
        calls.push(["readiness", required, optional]);
        return { status: "blocked", reason: "Database change 0042 needs attention." };
      } },
    },
    handoff: {
      submitPrepared: async () => assert.fail("a blocked update must not be submitted"),
      readLastAttempt: async () => assert.fail("handoff must not read status"),
    },
  }, { signal });
  assert.deepEqual(result, {
    applied: false, outcome: "blocked", backupId: "kept-backup-42",
    message: "Not updated: Database change 0042 needs attention.",
  });
  assert.deepEqual(calls, [
    ["backup", { fromVersion: "1.2.0" }, { signal }],
    ["readiness", { toVersion: "1.3.0" }, { signal, backupId: "kept-backup-42", fromVersion: "1.2.0" }],
  ]);
});

test("failed backup preparation returns its error id without inventing a backup or submitting", async () => {
  const calls: unknown[] = [];
  const result = await handOffApproved({
    plan: { fromVersion: "1.2.0", toVersion: "1.3.0", notes: "Release notes." },
    approvedBy: OWNER,
    ports: {
      ids: { newId: () => { calls.push("error-id"); return "ERR-backup-42"; } },
      backup: { createBackup: async (required, optional) => {
        calls.push(["backup", required, optional]);
        throw new Error("Snapshot device unavailable.");
      } },
      readiness: { check: async () => assert.fail("a failed backup must stop before readiness") },
    },
    handoff: {
      submitPrepared: async () => assert.fail("an update without a backup must not be submitted"),
      readLastAttempt: async () => assert.fail("handoff must not read status"),
    },
  });
  assert.deepEqual(result, {
    applied: false, outcome: "failed", errorId: "ERR-backup-42",
    message: "ERR-backup-42: The backup could not be made, so nothing was changed. Snapshot device unavailable.",
  });
  assert.deepEqual(calls, [["backup", { fromVersion: "1.2.0" }, { signal: undefined }], "error-id"]);
});

test("failed readiness preparation retains both recovery ids and never submits the update", async () => {
  const calls: unknown[] = [];
  const result = await handOffApproved({
    plan: { fromVersion: "1.2.0", toVersion: "1.3.0", notes: "Release notes." },
    approvedBy: OWNER,
    ports: {
      ids: { newId: () => { calls.push("error-id"); return "ERR-rehearsal-42"; } },
      backup: { createBackup: async (required, optional) => {
        calls.push(["backup", required, optional]);
        return { backupId: "kept-backup-42" };
      } },
      readiness: { check: async (required, optional) => {
        calls.push(["readiness", required, optional]);
        throw new Error("Candidate runner unavailable.");
      } },
    },
    handoff: {
      submitPrepared: async () => assert.fail("a failed rehearsal must not be submitted"),
      readLastAttempt: async () => assert.fail("handoff must not read status"),
    },
  });
  assert.deepEqual(result, {
    applied: false, outcome: "failed", backupId: "kept-backup-42", errorId: "ERR-rehearsal-42",
    message: "ERR-rehearsal-42: The readiness check could not run, so nothing was deployed. Candidate runner unavailable.",
  });
  assert.deepEqual(calls, [
    ["backup", { fromVersion: "1.2.0" }, { signal: undefined }],
    ["readiness", { toVersion: "1.3.0" }, { signal: undefined, backupId: "kept-backup-42", fromVersion: "1.2.0" }],
    "error-id",
  ]);
});
