import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { createDesktopAgentService, siteScopeKey } from "./desktop-agent-service.ts";

const siteDir = "/sites/story";
const scopeKey = siteScopeKey({ siteDir });
const siteId = "workspace-local";
const launch = { repoRoot: "/repo", registryPath: "/instance/daemon" };

test("a withdrawal starting in the demand continuation must finish before the next registration", async t => {
  const operations: string[] = [];
  const daemon = Object.assign(new EventEmitter(), {
    connected: true, pid: 500, stdout: new PassThrough(), stderr: new PassThrough(),
    send({ id, payload }: { id: string; payload: { operation: string } }, done: (error: null) => void) {
      operations.push(payload.operation);
      const reply = () => daemon.emit("message", { jiniIpc: 1, kind: "reply", id, ok: true, payload: endpoint });
      if (payload.operation === "withdraw") daemon.once("drained", reply);
      else queueMicrotask(reply);
      done(null);
      return true;
    },
  });
  const endpoint = { pid: 500, url: "http://127.0.0.1:7700", port: 7700, host: "127.0.0.1", startedAt: "2026-12-15" };
  const service = createDesktopAgentService(launch, {
    registry: { readLive: async () => endpoint, write: async () => {}, removeIfCurrent: async () => {} },
    spawn: () => daemon as unknown as ChildProcess, terminate: async () => {},
  });
  t.after(() => service.shutdown({}));
  const old = Object.assign(new EventEmitter(), { connected: true, exitCode: null as number | null });
  const server = old as unknown as ChildProcess;
  service.bindServer({ child: server, siteDir });
  const config = { siteId, scopeKey, env: { TOVU_SITE_DIR: siteDir } };
  await service.demand({ ...config, token: "old" }, { server });
  const next = service.demand({ ...config, token: "replacement" });
  queueMicrotask(() => { old.exitCode = 0; old.emit("exit", 0, null); });
  await new Promise(resolve => setImmediate(resolve));
  const beforeDrain = [...operations];
  daemon.emit("drained");
  await next;
  assert.deepEqual(beforeDrain, ["ready", "register", "withdraw"]);
  assert.deepEqual(operations, [...beforeDrain, "register"]);
});

test("private control failures log the redacted cause and only return the incident reference", async t => {
  const errorId = "ERR-0000-0000-0000-0042";
  const { reporter, entries } = createRecordingReporter({ ids: [errorId], iso: "2026-12-15T00:00:00Z" });
  const service = createDesktopAgentService(launch, { reporter,
    localAccess: { read: () => "locked", set: async mode => mode },
    getMcpConnection: async () => { throw new Error("Listener closed at /Users/private-owner/data with Bearer abcdefghijklmnop"); },
  });
  t.after(() => service.shutdown({}));
  const child = Object.assign(new EventEmitter(), { connected: true,
    send(reply: unknown, done: (error: null) => void) { child.emit("sent", reply); done(null); return true; },
  });
  service.bindServer({ child: child as unknown as ChildProcess, siteDir }).setIdentity({ siteId });
  const sent = once(child, "sent");
  child.emit("message", { jiniIpc: 1, kind: "request", id: "control", payload: { operation: "localAccess.connection" } });
  const [reply] = await sent;
  assert.equal(reply.ok, false);
  assert.equal(reply.errorId, errorId);
  assert.match(JSON.stringify(entries), /Listener closed/);
  assert.doesNotMatch(JSON.stringify(entries), /private-owner|abcdefghijklmnop/);
  assert.doesNotMatch(JSON.stringify(reply), /Listener closed|private-owner|abcdefghijklmnop/);
});
