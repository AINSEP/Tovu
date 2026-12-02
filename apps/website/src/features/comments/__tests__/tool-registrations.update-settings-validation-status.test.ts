import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";

import { ToolInputError, type ToolExecutionContext } from "@jini-ai/core";

import { InMemoryPrincipalRepo } from "@jini-ai/user-management/server";
import { InMemorySettingsRepo, createSettingsPrincipalLookup } from "../../settings/index.js";
import { ensureCommentsSettingDefinitions, getCommentsSettings } from "@jini-ai/cms/comments/site/settings";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { buildCommentsRegistrations, contributeCommentsTools, type CommentsToolDeps } from "../tool-registrations.js";
import { commentsDerivedRisk, createCommentHookRegistry } from "@jini-ai/cms/comments";
import { InMemoryCommentRepo } from "@jini-ai/cms/comments";
import { createCommentWriteService } from "@jini-ai/cms/comments";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { commentTrashDoubles } from "./comment-trash-doubles.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file RED->GREEN for the 500-redact defect: `comments_update_settings`'s `requireCommentsSettingsPatch`
 * used to reject an empty patch with a bare `Error`, tagged `errorKind: 'internal'` by
 * `@jini-ai/daemon`'s `ToolExecutor` and redacted to a message-stripped 500 by `@jini-ai/http-kit`'s
 * `delegatedToolExecuteRoute` (SEC-005). Now throws `ToolInputError`, mirroring
 * `features/post/tool-registrations.ts`'s fix shape. Asserting `instanceof ToolInputError` directly
 * is the exact fact `ToolExecutor.execute` branches its classification on.
 */

function ctxWithInput(input: unknown): ToolExecutionContext {
  return { executionId: "e1", principal: { id: "p1" }, run: { id: "r1" }, input, signal: new AbortController().signal };
}

async function makeDeps(): Promise<CommentsToolDeps> {
  const settingsRepo = new InMemorySettingsRepo();
  const principalRepo = new InMemoryPrincipalRepo({}, { initialRows: [] });
  let id = 0;
  const clock = { nowIso: () => "2026-07-16T00:00:00.000Z", nowMs: () => Date.parse("2026-07-16T00:00:00.000Z") };
  const idGen = { newId: () => `settings-test-${++id}` };
  await ensureCommentsSettingDefinitions({ settingsRepo, principals: principalRepo, createPrincipalLookup: createSettingsPrincipalLookup, clock, ids: idGen }, { workspaceId: "ws-settings", systemPrincipalId: "system" });
  const commentRepo = new InMemoryCommentRepo();
  const commentWriteService = createCommentWriteService({
    repo: commentRepo,
    outbox: new InMemoryOutbox(),
    hooks: createCommentHookRegistry({}, {}),
    clock,
    idGen,
    ...commentTrashDoubles(),
  });
  return {
    workspaceId: "ws-settings", settingsRepo, principalRepo, clock, idGen,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    commentsReady: Promise.resolve(),
    commentsSettingsReady: Promise.resolve(),
    commentRepo,
    commentWriteService,
  };
}

test("comments_update_settings: an empty patch is a ToolInputError (400), not a bare Error (redacted 500)", async () => {
  const deps = await makeDeps();
  const registration = buildCommentsRegistrations(deps, { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).find(
    (r) => r.descriptor.id === "comments_update_settings",
  );
  assert.ok(registration, "expected comments_update_settings to be wired");

  await assert.rejects(
    () => registration.handler(ctxWithInput({})),
    (err: unknown) => {
      assert.ok(err instanceof ToolInputError, `expected ToolInputError, got ${(err as Error)?.constructor?.name}`);
      assert.match((err as Error).message, /at least one of/);
      return true;
    },
  );
});

test("comments_update_settings extracts every supported field and persists the patch in the ledger", async () => {
  const deps = await makeDeps();
  const registration = buildCommentsRegistrations(deps).find((r) => r.descriptor.id === "comments_update_settings");
  assert.ok(registration);
  const patch = { enabled: false, requireModeration: false, maxDepth: 2, closeAfterDays: 30, spamAutoRejectScore: 0.8, maxPerIpPerHour: 7 };
  await registration.handler(ctxWithInput({ ...patch, unrelated: "ignored" }));
  assert.deepEqual(await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId }), patch);
});

test("comments_update_settings maps out-of-range domain validation to ToolInputError and writes nothing", async () => {
  const deps = await makeDeps();
  const before = await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId });
  const registration = buildCommentsRegistrations(deps).find((r) => r.descriptor.id === "comments_update_settings");
  assert.ok(registration);
  await assert.rejects(registration.handler(ctxWithInput({ spamAutoRejectScore: 1.5, requireModeration: false })), (error: unknown) => error instanceof ToolInputError && /spamAutoRejectScore/.test(error.message));
  assert.deepEqual(await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId }), before);
});

test("comments_update_settings accepts null to clear a previously configured close-after period", async () => {
  const deps = await makeDeps();
  const registration = buildCommentsRegistrations(deps).find(r => r.descriptor.id === "comments_update_settings");
  assert.ok(registration);
  await registration.handler(ctxWithInput({ closeAfterDays: 14 }));
  assert.equal((await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId })).closeAfterDays, 14);
  const result = await registration.handler(ctxWithInput({ closeAfterDays: null }));
  const persisted = await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId });
  assert.equal(persisted.closeAfterDays, null);
  assert.deepEqual(result, { settings: persisted });
});

test("comments_update_settings ignores incorrectly typed optional fields when a valid patch field remains", async () => {
  const deps = await makeDeps();
  const before = await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId });
  const registration = buildCommentsRegistrations(deps).find(r => r.descriptor.id === "comments_update_settings");
  assert.ok(registration);
  const result = await registration.handler(ctxWithInput({ enabled: false, requireModeration: "false", maxDepth: "2", closeAfterDays: "never", spamAutoRejectScore: "0.8", maxPerIpPerHour: "7" }));
  const expected = { ...before, enabled: false };
  assert.deepEqual(result, { settings: expected });
  assert.deepEqual(await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: deps.workspaceId }), expected);
});

test("comments_get_settings returns the workspace's current comments settings after the permission check", async () => {
  const deps = await makeDeps();
  const permissions: string[] = [];
  const registration = buildCommentsRegistrations({ ...deps, authorize: async (input) => { permissions.push(String((input as { permission?: unknown }).permission)); return { allowed: true, reason: "matched" }; } })
    .find((r) => r.descriptor.id === "comments_get_settings");
  assert.ok(registration);
  const result = await registration.handler(ctxWithInput({}));
  assert.deepEqual(result, { settings: await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: "ws-settings" }) });
  assert.ok(permissions.includes("comments.configure"), permissions.join(","));
});

test("comments_update_settings passes a non-validation failure (a denied write) through unchanged", async () => {
  const deps = await makeDeps();
  const registration = buildCommentsRegistrations({ ...deps, authorize: async () => ({ allowed: false, reason: "insufficient_permission" }) })
    .find((r) => r.descriptor.id === "comments_update_settings");
  assert.ok(registration);
  await assert.rejects(() => registration.handler(ctxWithInput({ enabled: false })), {
    message: "COMMENTS_FORBIDDEN: principal 'p1' is not authorized for 'comments.configure' (insufficient_permission)",
  });
  assert.equal((await getCommentsSettings({ settingsRepo: deps.settingsRepo }, { workspaceId: "ws-settings" })).enabled, (await getCommentsSettings({ settingsRepo: (await makeDeps()).settingsRepo }, { workspaceId: "ws-settings" })).enabled, "nothing was written");
});

test("contributeCommentsTools contributes the comments domain builder and its risk table", () => {
  assert.deepEqual(contributeCommentsTools(), { domain: "comments", build: buildCommentsRegistrations, risk: commentsDerivedRisk });
});

test("comments settings tools use a replacement ledger and authorization port after construction", async () => {
  const deps = await makeDeps();
  const originalRepo = deps.settingsRepo;
  const registrations = buildCommentsRegistrations(deps);
  const read = registrations.find(r => r.descriptor.id === "comments_get_settings");
  const update = registrations.find(r => r.descriptor.id === "comments_update_settings");
  assert.ok(read);
  assert.ok(update);
  const defaults = { enabled: true, requireModeration: true, maxDepth: 5, closeAfterDays: null, spamAutoRejectScore: 0.5, maxPerIpPerHour: 20 };
  await update.handler(ctxWithInput({ maxDepth: 2 }));
  assert.deepEqual(await read.handler(ctxWithInput({})), { settings: { ...defaults, maxDepth: 2 } });

  const replacement = await makeDeps();
  deps.settingsRepo = replacement.settingsRepo;
  deps.principalRepo = replacement.principalRepo;
  deps.idGen = replacement.idGen;
  assert.deepEqual(await read.handler(ctxWithInput({})), { settings: defaults });
  assert.deepEqual(await update.handler(ctxWithInput({ maxDepth: 9 })), { settings: { ...defaults, maxDepth: 9 } });
  assert.deepEqual(await read.handler(ctxWithInput({})), { settings: { ...defaults, maxDepth: 9 } });
  assert.deepEqual(await getCommentsSettings({ settingsRepo: originalRepo }, { workspaceId: "ws-settings" }), { ...defaults, maxDepth: 2 });
  assert.deepEqual(await getCommentsSettings({ settingsRepo: replacement.settingsRepo }, { workspaceId: "ws-settings" }), { ...defaults, maxDepth: 9 });

  deps.authorize = async () => ({ allowed: false, reason: "insufficient_permission" });
  await assert.rejects(update.handler(ctxWithInput({ enabled: false })), (error: unknown) => {
    assert.ok(error instanceof ToolInputError);
    assert.equal(error.message, "COMMENTS_FORBIDDEN: principal 'p1' is not authorized for 'comments.configure' (insufficient_permission)");
    return true;
  });
  assert.deepEqual(await getCommentsSettings({ settingsRepo: replacement.settingsRepo }, { workspaceId: "ws-settings" }), { ...defaults, maxDepth: 9 });
  assert.deepEqual(await getCommentsSettings({ settingsRepo: originalRepo }, { workspaceId: "ws-settings" }), { ...defaults, maxDepth: 2 });
});
