import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type ToolExecutionOptions } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { projectKeyPermission, projectKeyToolHost } from "../host-bindings.js";
import { vaultRow } from "./helpers.js";

test("saved key authority follows the owning credential domain, with unknown kinds refused", () => {
  for (const [row, permission] of [
    [vaultRow({ kind: "api-connection", id: "plugin-state:posthog:provider.config" }), "admin.plugins.enable"],
    [{ ...vaultRow({ kind: "api-connection" }), meta: { credentialFormat: "oauth-token-set" } }, "admin.plugins.enable"],
    [vaultRow({ kind: "custom" }), "custom-credentials.write"],
    [vaultRow({ kind: "vendor" }), "custom-credentials.write"],
    [{ ...vaultRow({ kind: "vendor" }), meta: {} }, "deployments.credentials.write"],
    [vaultRow({ kind: "source-control" }), "source-control.credentials.write"],
  ] as const) {
    assert.equal(projectKeyPermission({ row }), permission, `${row.kind}/${row.id}`);
  }
  assert.throws(() => projectKeyPermission({ row: vaultRow({ kind: "api-connection" }) }), (error: unknown) =>
    error instanceof ToolInputError
      && error.message === "Choose an API key, provider-settings key or saved OAuth connection in Shared Keys. Details: P25_KEY_KIND_NOT_SUPPORTED.");
});

test("the project-key approval adapter forwards execution options to the confirmed domain action", async () => {
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: { nowMs: () => 0 },
    idGenerator: { newId: () => "project-key-approval" }, defaultChannel: "mcp-ui",
  });
  type RunInput = Parameters<Parameters<typeof projectKeyToolHost.approvalToolHandler>[0]["run"]>[0];
  const calls: RunInput[] = [];
  const handler = projectKeyToolHost.approvalToolHandler({
    surfaces: { surfaceExchanges },
    prepare: async () => ({ restart: null }),
    describe: () => ({ toolId: "site_restart", errorCode: "SITE_RESTART", title: "Restart this site?",
      warning: "Unsaved work will be lost.", details: [], confirmLabel: "Restart" }),
    run: async input => { calls.push(input); return { restartRequested: true }; },
  }, { ask: () => true, declined: ({ reason }) => ({ restarted: false, reason }) });
  const ctx = { executionId: "restart", principal: { id: "owner" }, run: { id: "run" },
    signal: new AbortController().signal, input: {} };
  let emitted = 0;
  const options: ToolExecutionOptions = { emitSurface: async emission => {
    assert.equal(emission.channel, "mcp-ui");
    emitted++;
    surfaceExchanges.deliver({ exchangeId: "project-key-approval", principalId: "owner",
      params: { decision: "confirm" } }, { toolId: "site_restart" });
  } };
  assert.deepEqual(await handler(ctx, options), { restartRequested: true });
  assert.equal(emitted, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.ctx, ctx);
  assert.deepEqual(calls[0]!.prepared, { restart: null });
  assert.equal(calls[0]!.executionOptions, options);
});
