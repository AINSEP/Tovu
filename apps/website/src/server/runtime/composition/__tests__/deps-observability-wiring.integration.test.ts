import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { instrumentStorageKernel } from "@jini-ai/diagnostics/observability";
import {
  createNoopObservabilityPort,
  isNoopObservabilityPort,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";
import { createSiteRouteDeps } from "#src/server/runtime/composition/deps";
import type { CreateSiteRouteDepsOverrides } from "#src/server/runtime/composition/site-deps/overrides";
import type { DomainEvent } from "@jini-ai/core/contracts/events";
import type { MediaRecord } from "@jini-ai/cms/media";
import { createUser } from "@jini-ai/user-management/server";
import { identityServiceDepsFrom } from "#src/server/inbound/admin-http/routes/users/deps";
import { readOutboxTraceParent } from "#src/contracts/core/events/outbox-trace-parent";

/**
 * @file The real composition root (`deps.ts`) decorates its storage kernels with the observability
 * port that provider-plugin selection returns (`provider-plugins.ts`). Configured (a fake selection
 * here; no vendor): the content and chat kernels' queries reach that port, and its teardown runs
 * with the store. Nothing configured (the real selection, no provider plugin installed): the port is
 * the no-op one and the content kernel is left undecorated.
 *
 * "Undecorated" is read through `instrumentStorageKernel`'s own contract — a kernel that is already
 * decorated is left alone — by decorating it again with a recording probe port: the probe records
 * queries only when nothing decorated the kernel first.
 */

async function siteDeps(t: TestContext, overrides: Partial<CreateSiteRouteDepsOverrides> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-deps-otel-"));
  const siteBinding = { dir, name: "observability-fixture", dirOverridden: true, switcherCompatible: false };
  let close = async () => {};
  let ready: Promise<unknown> | undefined;
  t.after(async () => {
    try { await ready; }
    finally {
      try { await close(); }
      finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });
  const deps = await createSiteRouteDeps({}, { dbPath: path.join(dir, "content.db"), overrides: {
    ...overrides, siteBinding, onStoreOpened: ({ store }, _optional = {}) => { close = () => store.close(); },
  } });
  ready = deps.pluginRuntimeReady;
  assert.equal(deps.siteBinding.dir, dir, "all boot writes stay inside the disposable site");
  assert.equal(fs.readFileSync(path.join(dir, ".form-files-protected-v1"), "utf8"), "complete\n");
  await deps.identityReady;
  return deps;
}

/** A non-no-op port that only counts DB queries. */
function probePort(): { port: ObservabilityPort; queries: () => number } {
  let count = 0;
  const noop = createNoopObservabilityPort({});
  const port: ObservabilityPort = { ...noop, trackDbQuery: (input) => { count += 1; return noop.trackDbQuery(input); } };
  return { port, queries: () => count };
}

test("a configured provider selection: content and chat kernels are decorated with its port, which RouteDeps carries", async (t) => {
  const tables = new Set<string>();
  const noop = createNoopObservabilityPort({});
  const port: ObservabilityPort = { ...noop, trackDbQuery: (input) => {
    const tracker = noop.trackDbQuery(input);
    return { ...tracker, end: (outcome) => { if (outcome.table) tables.add(outcome.table); tracker.end(outcome); } };
  } };
  let disposed = 0;
  const diagnostics: Error[] = [];
  const deps = await siteDeps(t, { bootProviderPlugins: async () => ({ observability: port, tracker: createTracker({ observability: port }),
    paymentProviders: () => [],
    telemetryStatus: () => [], sendTelemetryTest: async ({ error }) => { diagnostics.push(error); return { providers: [] }; },
    aiTraceSink: undefined, reapply: async () => "now", appliesAt: () => "now", dispose: async () => { disposed += 1; } }) });

  assert.deepEqual(await deps.sendTelemetryTest?.({}), { providers: [] });
  assert.equal(diagnostics[0]?.message, "Tovu test error — safe to ignore");

  assert.equal(deps.observability, port);
  assert.equal(isNoopObservabilityPort(deps.observability), false);
  const probe = probePort();
  const kernel = deps.contentKernel;
  assert.ok(kernel, "site deps carry a content kernel");
  instrumentStorageKernel({ kernel, observability: probe.port });
  await kernel.run((db) => db.selectFrom("posts").select("id").limit(1).execute());
  assert.equal(probe.queries(), 0, "the content kernel was already decorated by the composition root");
  await deps.chatRunLedger.unlessSettled({ run: { conversationId: "conv-otel", messageId: "msg-otel", runId: "run-otel" }, write: async () => undefined });
  assert.ok(tables.has("posts"), `content kernel query tracked: ${[...tables].join(", ")}`);
  assert.ok(tables.has("ai_chat_messages"), `chat kernel query tracked: ${[...tables].join(", ")}`);
  assert.equal(disposed, 0);
});

test("no provider plugin installed: the port is the no-op one and the content kernel is left undecorated", async (t) => {
  const deps = await siteDeps(t);

  assert.equal(isNoopObservabilityPort(deps.observability), true);
  const probe = probePort();
  const kernel = deps.contentKernel;
  assert.ok(kernel, "site deps carry a content kernel");
  instrumentStorageKernel({ kernel, observability: probe.port });
  await kernel.run((db) => db.selectFrom("posts").select("id").limit(1).execute());
  // Only the probe decorated the kernel, so it saw the query (a `run` may issue more than one).
  assert.ok(probe.queries() >= 1, "only the probe decorated the content kernel");
});

const PARENT = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const NEXT_PARENT = "00-11111111111111111111111111111111-2222222222222222-01";

async function tracedSite({ t }: { t: TestContext }, _optional = {}) {
  let parent: string | undefined;
  const port: ObservabilityPort = { ...createNoopObservabilityPort({}), activeTraceparent: () => parent };
  const deps = await siteDeps(t, { bootProviderPlugins: async () => ({ observability: port, tracker: createTracker({ observability: port }),
    paymentProviders: () => [], telemetryStatus: () => [], sendTelemetryTest: async () => ({ providers: [] }), aiTraceSink: undefined,
    reapply: async () => "now", appliesAt: () => "now", dispose: async () => {} }) });
  const kernel = deps.contentKernel;
  assert.ok(kernel);
  const events = async () => (await kernel.run(db => db.selectFrom("outbox_events").select("event_json").execute()))
    .map(row => JSON.parse(row.event_json) as DomainEvent);
  return { deps, kernel, events, setParent: (required: { value?: string }) => { parent = required.value; } };
}

test("composed media writes and Trash marker flips capture their own producer parent", async t => {
  const h = await tracedSite({ t });
  const { deps } = h;
  const workspaceId = deps.workspaceId, at = "2030-01-01T00:00:00.000Z";
  const image: MediaRecord = {
    id: "traced-image", workspaceId, kind: "media", originalFilename: null, title: "Trace image", slug: "trace-image", alt: "", caption: "", credit: "",
    source: { sha256: "a".repeat(64), contentType: "image/jpeg" }, status: "active", createdAt: at, updatedAt: at, version: 1,
    width: null, height: null, cssClass: null, htmlAttributes: null, captions: null,
  };
  h.setParent({ value: PARENT });
  await deps.mediaRepo.insertIfAbsent(image);
  h.setParent({ value: NEXT_PARENT });
  const actor = { principalId: await deps.ownerPrincipalId };
  assert.equal((await deps.trash.trash({ workspaceId, entityType: "media", entityId: image.id, at, actor,
    display: { title: image.title }, expectedVersion: 1 })).ok, true);
  h.setParent({});
  assert.equal(await deps.trash.restore({ workspaceId, entityType: "media", entityId: image.id, at: "2030-01-01T00:00:01.000Z" }, { actor }), "restored");
  const events = (await h.events()).filter(event => event.name === "media.search_changed" && event.aggregateId === image.id);
  assert.equal(events.length, 3);
  assert.deepEqual(events.map(event => readOutboxTraceParent({ event })), [PARENT, NEXT_PARENT, undefined]);
  assert.ok(events.every(event => JSON.stringify(event.payload) === JSON.stringify({ mediaId: image.id })));
});

test("composed user trash, restore and permanent purge capture the parent at each write", async t => {
  const h = await tracedSite({ t });
  const { deps } = h;
  const workspaceId = deps.workspaceId, at = "2030-01-01T00:00:00.000Z";
  const actor = { principalId: await deps.ownerPrincipalId };
  const { principal } = await createUser({ deps: identityServiceDepsFrom(deps), input: {
    workspaceId, callerPrincipalId: actor.principalId, username: "trace-user", password: "correct-horse-battery",
  } });
  h.setParent({ value: PARENT });
  const trash = () => deps.trash.trash({ workspaceId, entityType: "user", entityId: principal.id, at, actor,
    display: { title: "Trace user" }, expectedVersion: null });
  assert.equal((await trash()).ok, true);
  h.setParent({ value: NEXT_PARENT });
  assert.equal(await deps.trash.restore({ workspaceId, entityType: "user", entityId: principal.id, at }, { actor }), "restored");
  h.setParent({});
  assert.equal((await trash()).ok, true);
  const page = await deps.trash.list({ workspaceId, now: at, limit: 50 }, { entityTypes: ["user"] });
  const item = page.items.find(row => row.entityId === principal.id);
  assert.ok(item);
  h.setParent({ value: PARENT });
  await deps.trash.purgeSelected({ workspaceId, ids: [item.id], actor, authorizeItem: async () => true });
  assert.equal(await deps.principalRepo.findById({ workspaceId, id: principal.id }), null);
  const events = (await h.events()).filter(event => event.aggregateId === principal.id && event.name.startsWith("identity.user."));
  assert.deepEqual(events.map(event => [event.name, readOutboxTraceParent({ event })]), [
    ["identity.user.trashed", PARENT], ["identity.user.restored", NEXT_PARENT],
    ["identity.user.trashed", undefined], ["identity.user.deleted", PARENT],
  ]);
});
