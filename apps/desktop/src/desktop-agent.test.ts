import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import type { createAgentExecutor } from "@jini-ai/daemon";
import { createAssistantHost } from "@jini-ai/daemon/host";
import { startDesktopChat } from "./desktop-chat-main.ts";

async function startFixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-agent-bridge-"));
  const agentRuntime = createNativeAgentRuntime({ env: {} });
  type Injection = NonNullable<NonNullable<Parameters<typeof createAgentExecutor>[1]>["mcpJsonInjection"]>;
  const launches: Injection[] = [];
  let finish!: () => Promise<void>;
  let executions = 0;
  const boot = startDesktopChat({
    agentRuntime, userDataDir: dir, projectsPath: path.join(dir, "projects.json"), ipcMain: { handle() {} },
    allowedSender: () => false,
    beforeAddedRows() {}, revealPath: async () => {}, pickDirectory: async () => null,
    broadcast() {}, readSiteName: () => "Alpha", readFullCliAccess: async () => false,
  }, {
    createHost: required => createAssistantHost({
      ...required,
      tools: { ...required.tools, build: ({ scopeOf }) => [{
        descriptor: { id: "probe.whoami", description: "Who is on screen", inputSchema: { type: "object" }, readOnly: true },
        policy: { authorize: () => "allow" },
        handler: async ({ run, principal }) => {
          executions++;
          return { site: scopeOf({ runId: run.id })?.addressee?.name, principal: principal.id };
        },
      }] },
    }, {
      makeAgentExecutor: ({ lifecycle }, options) => {
        if (options?.mcpJsonInjection) launches.push(options.mcpJsonInjection);
        return {
          run: async ({ runId }) => {
            finish = async () => { await lifecycle.finish({ runId, status: "succeeded", code: 0, signal: null, resumable: false }); };
          },
          sendUserMessage: async () => "not-running",
          claimUserMessages: () => [],
        };
      },
    }),
  });
  t.after(async () => {
    try { await (await boot).close({}); }
    finally { await agentRuntime.dispose({}); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  const host = await boot;
  const injection = launches[0];
  assert.ok(injection);
  return { host, injection, finish: () => finish(), executions: () => executions };
}

test("the bound desktop host executes a scoped tool through real Express, then retires its bearer", async (t) => {
  const { host, injection, finish, executions } = await startFixture(t);
  assert.deepEqual(host.toolIds({}), ["probe.whoami", "tool_gaps_list"]);
  assert.equal(injection.daemonUrl, host.daemonUrl);
  assert.equal(injection.toolApprovalOwner, "host");
  assert.deepEqual(injection.env, { ELECTRON_RUN_AS_NODE: "1" });
  assert.match(String(injection.args?.[0]), /bin[\\/]serve\.js$/);

  const { runId } = await host.startTurn({ prompt: "who?", agentId: "codex" }, { scope: { addressee: { siteDir: "/sites/a", name: "Alpha" } } });
  const token = await injection.credential?.({ runId });
  assert.equal(typeof token, "string");
  const headers = { Authorization: `Bearer ${token}` };
  const searchPath = host.daemonUrl + "/api/tools/search?q=whoami";
  const search = await fetch(searchPath, { headers });
  assert.equal(search.status, 200);
  const hits = (await search.json() as { hits: { id: string; source: string; inputSchema?: unknown }[] }).hits;
  assert.deepEqual(hits.map(({ id, source, inputSchema }) => [id, source, inputSchema]), [["probe.whoami", "desktop", undefined]]);
  const describe = await fetch(host.daemonUrl + "/api/tools/probe.whoami", { headers });
  assert.equal(describe.status, 200);
  assert.deepEqual((await describe.json() as { inputSchema: unknown }).inputSchema, { type: "object" });
  const call = (route: string, id: string, toolId = "probe.whoami") => fetch(host.daemonUrl + route, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ runId: id, toolUseId: `use-${toolId}`, toolId, input: {} }),
  });
  const denied = await call("/API/DELEGATED-TOOL-CALLS/", "different-run");
  assert.equal(denied.status, 403);
  await denied.text();
  assert.equal(executions(), 0);

  const accepted = await call("/api/delegated-tool-calls", runId);
  assert.equal(accepted.status, 200);
  const { result } = await accepted.json() as { result: { status: string; output: unknown } };
  assert.equal(result.status, "completed");
  assert.deepEqual(result.output, { site: "Alpha", principal: "desktop-operator" });
  assert.equal(executions(), 1);
  const audit = await call("/api/delegated-tool-calls", runId, "tool_gaps_list");
  assert.equal(audit.status, 200);
  assert.match(await audit.text(), /"entries":\[\]/);
  await finish();
  await host.lifecycle.waitForTerminal({ runId });
  const revoked = await fetch(searchPath, { headers });
  assert.equal(revoked.status, 401);
  await revoked.text();
  assert.equal(host.scopeOf({ runId }), null);
});
