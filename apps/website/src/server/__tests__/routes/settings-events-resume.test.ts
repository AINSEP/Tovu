import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { Express, Request, Response } from "express";
import type { SettingRevisionRecord } from "#src/features/settings/index";
import { registerAdminSettingsEventsRoute } from "#src/server/runtime/composition/modules/settings";
import type { SettingsRouteDeps } from "../../inbound/admin-http/routes/settings/deps.js";
import type { AsyncRouteRequestHandler } from "../../../platform/express/async-route.js";

const CONNECTED = ": connected\n\n";
const RESUMED = 'event: settings-resume\ndata: {"replayed":true}\n\n';

/** sseshare: query resume uses the existing authorized ledger feed, no sockets, DB or timers. */
async function feed({ query = {}, header, allowed = true, previewAllowed = false, workspaceId = "ws", authorize }: {
  query?: Record<string, unknown>; header?: string; allowed?: boolean; previewAllowed?: boolean; workspaceId?: string;
  authorize?: SettingsRouteDeps["authorize"];
}) {
  let handler!: (req: Request, res: Response) => Promise<void>;
  const ticks = new Map<number, () => void>();
  const reads: number[] = [];
  const writes: string[] = [];
  let status = 200;
  let ended = false;
  // `asyncRoute` returns before its handler finishes; the original async body is `.handler` (shared/async-route.ts).
  const app = { get: (_path: string, work: AsyncRouteRequestHandler) => {
    handler = async (req, res) => { await work.handler(req, res, () => { throw new Error("the route forwarded an error to next()"); }); };
  } } as unknown as Express;
  const revision = { seq: 7, settingId: "setting", entityKind: "value", scope: "workspace", workspaceId: "ws", principalId: null } as SettingRevisionRecord;
  const settingsRepo = {
    maxRevisionSeq: async () => 8,
    listRevisionsSince: async ({ sinceSeq }: { sinceSeq: number }) => {
      reads.push(sinceSeq); return sinceSeq < 7 ? [revision] : [];
    },
    findDefinitionBySettingId: async (_input: { settingId: string }): Promise<{ namespace: string } | null> => ({ namespace: "site.hidden-write" }),
  };
  registerAdminSettingsEventsRoute({ app, deps: {
    workspaceId: "ws", settingsReady: Promise.resolve(), settingsRepo,
    authorize: authorize ?? (async ({ permission }: { permission: string }) => {
      const granted = permission === "theme.set" ? previewAllowed : allowed;
      return { allowed: granted, reason: granted ? "granted" : "revoked" };
    }),
    feedTimers: {
      scheduleInterval: ((work: () => void, ms: number) => { ticks.set(ms, work); return ms; }) as unknown as typeof setInterval,
      clearScheduledInterval: ((ms: number) => { ticks.delete(ms); }) as unknown as typeof clearInterval,
    },
  } as unknown as SettingsRouteDeps });
  const req = Object.assign(new EventEmitter(), {
    params: { workspaceId }, query, httpVersionMajor: 1,
    headers: header === undefined ? {} : { "last-event-id": header },
  }) as unknown as Request;
  const res = Object.assign(new EventEmitter(), {
    locals: { principal: { id: "owner" } },
    writeHead: () => {}, write: (frame: string) => { writes.push(frame); }, end: () => { ended = true; },
    status: (value: number) => { status = value; return res; }, json: () => {},
  }) as unknown as Response;
  await handler(req, res);
  return { reads, writes, status, settingsRepo, revision, ticks, get ended() { return ended; }, async reauthorize() {
    ticks.get(30_000)?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }, async tick() {
    ticks.get(1_000)?.();
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }, close() { req.emit("close"); } };
}

test("settings events close when settings is revoked and theme reauthorization throws", async (t) => {
  let revoked = false;
  const permissions: string[] = [];
  const h = await feed({ query: { themePreview: "1", afterRevision: "6" }, authorize: async ({ permission }) => {
    permissions.push(permission);
    if (revoked && permission === "theme.set") throw new Error("authorizer unavailable");
    return { allowed: !revoked, reason: revoked ? "revoked" : "granted" };
  } });
  t.after(() => h.close());
  t.mock.method(console, "error", () => {});
  await h.tick();
  assert.ok(h.writes.includes('data: {"namespaces":["site.hidden-write"]}\n\n'));
  const beforeRevocation = [...h.writes];
  const queuedPoll = h.ticks.get(1_000)!;
  h.settingsRepo.maxRevisionSeq = async () => 9;
  h.settingsRepo.listRevisionsSince = async () => [{ ...h.revision, seq: 9 }];

  revoked = true;
  await h.reauthorize();
  assert.deepEqual(permissions.slice(-2), ["settings.read", "theme.set"]);
  assert.equal(h.ended, true);
  assert.equal(h.ticks.size, 0);
  queuedPoll();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(h.writes, beforeRevocation);
});

test("settings events suppress an in-flight poll after reauthorization fails", async (t) => {
  let failAuthorization = false;
  const h = await feed({ query: { afterRevision: "6" }, authorize: async () => {
    if (failAuthorization) throw new Error("authorizer unavailable");
    return { allowed: true, reason: "granted" };
  } });
  t.after(() => h.close());
  t.mock.method(console, "error", () => {});
  let release!: (head: number) => void;
  h.settingsRepo.maxRevisionSeq = () => new Promise<number>((resolve) => { release = resolve; });
  await h.tick();
  failAuthorization = true;
  await h.reauthorize();
  release(8);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.ended, true);
  assert.deepEqual(h.writes, [CONNECTED, RESUMED]);
});

test("explicit settings resume replays hidden writes, preserves header precedence, bounds and authorization", async () => {
  const h = await feed({ query: { afterRevision: "6" } });
  await h.tick();
  assert.deepEqual(h.reads, [6]);
  assert.ok(h.writes.includes("id: 7\n"));
  assert.ok(h.writes.includes('data: {"namespaces":["site.hidden-write"]}\n\n'));
  h.close();
  const native = await feed({ query: { afterRevision: "6" }, header: "7" });
  await native.tick();
  assert.deepEqual(native.reads, [7]);
  assert.equal(native.writes.some((frame) => frame.includes("settings-changed")), false);
  native.close();
  for (const afterRevision of ["999", "-1", "NaN", ["6", "7"]]) {
    const h = await feed({ query: { afterRevision } });
    await h.tick();
    assert.deepEqual(h.reads, [4, 7, 8]);
    assert.deepEqual(h.writes, [CONNECTED, 'id: 7\nevent: settings-resume\ndata: {"replayed":false}\n\n']);
    h.close();
  }
  const denied = await feed({ query: { afterRevision: "0" }, allowed: false });
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.reads, []);
  assert.deepEqual(denied.writes, []);
});

test("settings events refuse a different workspace before opening a stream", async () => {
  const h = await feed({ workspaceId: "other", query: { afterRevision: "6" } });
  assert.equal(h.status, 404);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.reads, []);
  h.close();
});

test("theme-only subscribers receive no settings namespaces even when revisions are available", async (t) => {
  const h = await feed({
    query: { themePreview: "1", afterRevision: "6" }, allowed: false, previewAllowed: true,
  });
  t.after(() => h.close());
  assert.equal(h.status, 200);
  await h.tick();
  assert.deepEqual(h.writes, [": connected\n\n"]);
  assert.deepEqual(h.reads, []);
});

test("overlapping settings polls emit each change only once", async (t) => {
  const h = await feed({ query: { afterRevision: "6" } });
  t.after(() => h.close());
  let release!: (head: number) => void;
  const head = new Promise<number>((resolve) => { release = resolve; });
  // Hold the first poll mid-read while the next interval fires with the same cursor.
  h.settingsRepo.maxRevisionSeq = () => head;
  await h.tick();
  await h.tick();
  release(8);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(h.writes, [
    CONNECTED,
    RESUMED,
    "id: 7\n",
    "event: settings-changed\n",
    'data: {"namespaces":["site.hidden-write"]}\n\n',
  ]);
});

test("cached namespaces and missing definitions keep notifications flowing during a definition lookup outage", async (t) => {
  const h = await feed({ query: { afterRevision: "6" } });
  t.after(() => h.close());
  h.settingsRepo.listRevisionsSince = async () => [
    { ...h.revision, settingId: "deleted" }, { ...h.revision, seq: 8 },
  ];
  h.settingsRepo.findDefinitionBySettingId = async ({ settingId }) =>
    settingId === "deleted" ? null : { namespace: "site.hidden-write" };
  await h.tick();
  assert.deepEqual(h.writes, [
    CONNECTED,
    RESUMED,
    "id: 8\n",
    "event: settings-changed\n",
    'data: {"namespaces":["site.hidden-write"]}\n\n',
  ]);

  // Both the resolved namespace and the absent definition belong to this connection's cache.
  // A later repository outage must not suppress changes for settings it already resolved.
  h.settingsRepo.findDefinitionBySettingId = async () => { throw new Error("definition lookup unavailable"); };
  h.settingsRepo.maxRevisionSeq = async () => 10;
  h.settingsRepo.listRevisionsSince = async () => [
    { ...h.revision, seq: 9, settingId: "deleted" }, { ...h.revision, seq: 10 },
  ];
  await h.tick();
  assert.deepEqual(h.writes.slice(5), [
    "id: 10\n",
    "event: settings-changed\n",
    'data: {"namespaces":["site.hidden-write"]}\n\n',
  ]);
});
