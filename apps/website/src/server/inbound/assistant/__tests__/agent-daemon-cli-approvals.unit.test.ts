import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";

import { createAgentExecutor, createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { createAgentRuntimeBindings, createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import type { AgentRuntimePort } from "@jini-ai/daemon/ports/agent-runtime";
import { createSpawnPort } from "@jini-ai/node-adapters/process";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";

import { createDaemonRuntimePorts } from "../daemon-runtime-ports.js";
import { createSiteCliApprovals } from "../agent-daemon-cli-approvals.js";

/**
 * @file The site chat's approval cards for a CLI run with full access: the executor starts the run
 * because the ports exist, a native delete waits for the run owner's click, and every other ending
 * (cancel, abort, no principal) refuses.
 */

const PRINCIPAL = "owner";
const PROPOSAL = { mode: "targets" as const, targets: [{ kind: "file" as const, requestedPath: "pages/old.html",
  realPath: "/site/pages/old.html", exists: true, source: { kind: "native" as const, tool: "Bash" } }] };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// `null` for no principal: an `undefined` would take the default and name the owner.
async function harness({ principalId = PRINCIPAL as string | null } = {}) {
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const eventLog = createInMemoryEventLog({});
  const real = createRunLifecycle({ eventLog });
  const notice: string[] = [];
  const lifecycle = { ...real,
    suspendSlowRunNotice: ({ runId }: { runId: string }) => { notice.push(`suspend:${runId}`); },
    resumeSlowRunNotice: ({ runId }: { runId: string }) => { notice.push(`resume:${runId}`); },
  };
  const { run } = await real.start({ contextRef: "approvals" });
  const ports = createSiteCliApprovals({ surfaceExchanges: store, lifecycle, randomUUID: () => "tool-use-1",
    principalOfRun: ({ runId }) => (runId === run.id && principalId ? { id: principalId } : undefined) });
  /** The `agent` rows the run's transcript received. */
  async function agentData() {
    const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
    assert.equal(replay.kind, "ok");
    return (replay.kind === "ok" ? replay.entries : []).filter((entry) => entry.event === "agent")
      .map((entry) => entry.data as Record<string, unknown>);
  }
  const ask = (controller = new AbortController()) => ports.nativeDeleteApproval!.requestApproval(PROPOSAL,
    { turnId: run.id, signal: controller.signal, workspaceRoot: "/site" });
  async function card() {
    for (let turn = 0; turn < 100; turn += 1) {
      const surface = (await agentData()).find((data) => data.type === "mcp-ui") as unknown as
        { toolUseId: string; resource: { resource: { text?: string } } } | undefined;
      if (surface) {
        const html = surface.resource.resource.text ?? "";
        const exchangeId = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`))?.[1];
        assert.ok(exchangeId, "the card must carry its exchange id");
        return { exchangeId, html, toolUseId: surface.toolUseId };
      }
      await tick();
    }
    return assert.fail("no delete card was shown");
  }
  const click = async (decision: "confirm" | "cancel") => store.deliver(
    { exchangeId: (await card()).exchangeId, params: { decision }, principalId: PRINCIPAL }, { toolId: "native__delete" });
  return { ports, run, store, notice, agentData, ask, card, click };
}

test("a native delete shows a card naming the file, and Confirm approves it", async () => {
  const h = await harness();
  const pending = h.ask();
  const card = await h.card();
  assert.ok(card.html.includes("/site/pages/old.html"), "the card names what will be deleted");
  assert.deepEqual(h.notice, [`suspend:${h.run.id}`], "the slow-run notice waits while the card does");
  await h.click("confirm");
  assert.deepEqual(await pending, { approved: true });
  assert.deepEqual(h.notice, [`suspend:${h.run.id}`, `resume:${h.run.id}`]);
  const rows = await h.agentData();
  assert.deepEqual(rows.map((row) => row.type), ["tool_use", "mcp-ui", "tool_result"]);
  assert.equal(rows[0]!.id, "tool-use-1");
  assert.equal(card.toolUseId, "tool-use-1");
  assert.equal(rows[2]!.toolUseId, "tool-use-1");
});

test("Cancel on the card refuses the delete", async () => {
  const h = await harness();
  const pending = h.ask();
  await h.click("cancel");
  assert.equal((await pending).approved, false);
});

test("a turn that ends while the card waits refuses the delete and closes the card", async () => {
  const h = await harness();
  const controller = new AbortController();
  const pending = h.ask(controller);
  await h.card();
  controller.abort();
  assert.equal((await pending).approved, false);
  assert.equal(h.store.size(), 0);
  assert.deepEqual(h.notice, [`suspend:${h.run.id}`, `resume:${h.run.id}`]);
});

test("a run with no known principal is refused without a card", async () => {
  const h = await harness({ principalId: null });
  await assert.rejects(h.ask(), /no signed-in person/);
  assert.equal(h.store.size(), 0);
  assert.deepEqual(await h.agentData(), []);
});

/** Claude's side of the live session an owner run with approval ports opens: it accepts each control
 * request, then replays the owner's message and ends the turn. Without answers the launch waits. No
 * `pid`, so ending the session signals no real process. */
function fakeClaudeChild() {
  const child = Object.assign(new EventEmitter(), { pid: undefined, killed: false, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  const say = (frame: unknown) => { child.stdout.write(`${JSON.stringify(frame)}\n`); };
  createInterface({ input: child.stdin }).on("line", (line) => {
    const frame = JSON.parse(line) as { type: string; request_id?: string };
    if (frame.type === "control_request") {
      say({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: {} } });
    } else if (frame.type === "user") {
      say(frame);
      say({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "fixture-session" });
    }
  });
  return child;
}

/** One real executor launch of Claude with the run options the site chat's owner run states. */
async function launchOwnerRun(approvals: ReturnType<typeof createSiteCliApprovals> | Record<string, never>) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const real = createAgentRuntimeBindings({ runtime: createNativeAgentRuntime({ env: {} }) }) satisfies AgentRuntimePort;
  const launchPath = "/fake/bin/claude";
  const agentRuntime: AgentRuntimePort = { ...real,
    defs: { ...real.defs, ensureCapabilities: async () => {}, capabilities: () => undefined },
    launch: { ...real.launch, applyEnv: ({ env }) => env,
      resolve: (() => ({ selectedPath: launchPath, pathResolvedPath: launchPath, configuredOverridePath: null, launchPath, launchKind: "selected", childPathPrepend: [], diagnostic: null })) as unknown as AgentRuntimePort["launch"]["resolve"] },
    models: { ...real.models, resolveForLaunch: (async () => ({ model: "fixture-model", catalog: { models: [{ id: "fixture-model", label: "fixture-model", identityKind: "concrete" }], source: "rpc", freshness: "fresh", fetchedAt: "2026-10-06T00:00:00.000Z", expiresAt: "2026-10-06T00:15:00.000Z", coverage: "observed", launchFingerprint: "fixture", diagnostics: [], defaultSelectionId: "fixture-model" }, resolution: { status: "resolved", id: "fixture-model", source: "rpc", resolvedAt: "2026-10-06T00:00:00.000Z", launchFingerprint: "fixture" } })) as unknown as AgentRuntimePort["models"]["resolveForLaunch"] },
  };
  const child = fakeClaudeChild();
  let spawns = 0;
  const spawn = (() => {
    spawns += 1; queueMicrotask(() => child.emit("spawn")); return child as unknown as ChildProcess;
  }) as unknown as Parameters<typeof createSpawnPort>[0]["spawn"];
  const runtime = { ...createDaemonRuntimePorts({ hostEnv: {} }), spawn: createSpawnPort({ spawn }) };
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime, agentRuntime }, approvals);
  const { run } = await lifecycle.start({ contextRef: "owner" });
  const failure = await executor.run({ runId: run.id, agentId: "claude", prompt: "tidy up", cwd: process.cwd() },
    { cliParity: true, nativeToolAccess: true, nativeCapabilities: { userMcp: false } })
    .then(() => null, (error: unknown) => error as Error);
  if (spawns > 0) { child.emit("close", 0, null); await lifecycle.waitForTerminal({ runId: run.id }); }
  return { spawns, failure };
}

test("the default owner run starts once the site passes its approval ports", { timeout: 10_000 }, async () => {
  const bare = await launchOwnerRun({});
  assert.match(String(bare.failure?.message), /DELETE_APPROVAL_UNAVAILABLE/, "the check this guards is in force");
  assert.equal(bare.spawns, 0);
  const h = await harness();
  const started = await launchOwnerRun(h.ports);
  assert.equal(started.failure, null);
  assert.equal(started.spawns, 1);
});
