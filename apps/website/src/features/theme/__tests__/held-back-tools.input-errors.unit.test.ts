import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";

import { HeldBackThemeError } from "../held-back-choice.js";
import type { HeldBackOperations } from "../held-back-gated-hooks.js";
import { buildHeldBackRegistrations } from "../tool-registrations.js";

/**
 * @file A held-back theme name the caller got wrong is a refusal it fixes by listing again, not a
 * server fault. Both held-back tools look the theme up first, and that lookup throws the service's
 * own `HeldBackThemeError`; it has to reach the model as a `ToolInputError` carrying the same words.
 */

function tools(check: HeldBackOperations["check"]) {
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) };
  const operations = { check } as unknown as HeldBackOperations;
  const registrations = buildHeldBackRegistrations({ deps: { workspaceId: "ws-held-back-tools", authorize: async () => ({ allowed: true, reason: "matched" }), operations }, surfaces });
  const byId = (id: string) => registrations.find(registration => registration.descriptor.id === id)!;
  return { check: byId("theme_check_held_back"), restore: byId("theme_restore_held_back") };
}

const ctx = (input: unknown) => ({ executionId: "e1", run: { id: "r1" }, principal: { id: "owner" }, input, signal: new AbortController().signal });
const invalidName = () => { throw new HeldBackThemeError({ code: "INVALID_ID", message: "That is not a held-back theme name." }); };

test("theme_check_held_back refuses a name that is not a held-back theme as a tool input error with the same words", async () => {
  await assert.rejects(tools(invalidName).check.handler(ctx({ themeId: "../x" })), (error: unknown) =>
    error instanceof ToolInputError && error.message === "That is not a held-back theme name." && error.cause instanceof HeldBackThemeError);
});

test("theme_restore_held_back refuses an unknown held-back theme before any approval is asked", async () => {
  const gone = () => { throw new HeldBackThemeError({ code: "HELD_BACK_NOT_FOUND", message: "No held-back theme has that name." }); };
  const { restore } = tools(gone);
  await assert.rejects(restore.handler(ctx({ themeId: "static/gone", digest: "a".repeat(64) }), { emitSurface: async () => assert.fail("no approval may be asked for a theme that is not there") }), (error: unknown) =>
    error instanceof ToolInputError && error.message === "No held-back theme has that name.");
});

test("a failure that is not a held-back refusal still propagates as it was", async () => {
  const broken = new Error("disk exploded");
  await assert.rejects(tools(() => { throw broken; }).check.handler(ctx({ themeId: "static/foo" })), error => error === broken);
});
