import { bindDesktopSiteFetch } from "./main/boot/site-session-fetch.ts";
/**
 * @file The desktop chat's composition root (`desktop-chat-main.ts`): which tracked site a
 * renderer-reported folder resolves to, and what `startDesktopChat` hands the agent runtime. The
 * runtime itself is a fake factory capturing its inputs; IPC is a plain handler map.
 */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import type { ToolExecutionContext } from "@jini-ai/core";

import { resolveTrackedAddressee, startDesktopChat } from "./desktop-chat-main.ts";
import type { TurnOptions } from "@jini-ai/daemon/host";
import type { DesktopTurnScope } from "./desktop-agent-turn-policy.ts";
import type { DesktopChatMainOptions } from "./desktop-chat-main.ts";
import { SITE_ORIGIN, trackSite } from "./tracked-sites.ts";
import { AGENT_INVENTORY_IPC, CONVERSATION_IPC, WORKSPACE_CHAT_IPC, type ChatIpcMain } from "./workspace-chat-ipc.ts";

test("a renderer-reported folder resolves only to a tracked site, normalized, with its display name", () => {
  const ports = { readTracked: () => [{ siteDir: "/sites/alpha" }], readSiteName: ({ siteDir: dir }: { siteDir: string }) => `name of ${dir}` };
  assert.deepEqual(resolveTrackedAddressee({ siteDir: "/sites/alpha", ports }), { siteDir: "/sites/alpha", name: "name of /sites/alpha" });
  assert.deepEqual(resolveTrackedAddressee({ siteDir: "/sites/beta/../alpha/", ports }), { siteDir: "/sites/alpha", name: "name of /sites/alpha" });
  assert.equal(resolveTrackedAddressee({ siteDir: "/sites/untracked", ports }), null, "an arbitrary folder never becomes the turn's site");
  assert.deepEqual(resolveTrackedAddressee({ siteDir: "sites/alpha", ports }), { siteDir: "/sites/alpha", name: "name of /sites/alpha" },
    "a relative report is anchored at the filesystem root, never at this process's cwd");
});

type Factory = NonNullable<DesktopChatMainOptions["createHost"]>;

function setup(t: TestContext, extra: {
  readFullCliAccess?: () => Promise<boolean>; factory?: Factory | null; revealPath?: (input: { target: string }) => Promise<void>;
  siteTools?: DesktopChatMainOptions["siteTools"]; diagnostics?: Pick<DesktopChatMainOptions, "reporter" | "versions">;
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-chat-main-"));
  const agentRuntime = createNativeAgentRuntime({ env: {} });
  const projectsPath = path.join(dir, "projects.json");
  const handlers = new Map<string, Parameters<ChatIpcMain["handle"]>[1]>();
  const broadcasts: unknown[][] = [];
  const turns: TurnOptions<DesktopTurnScope>[] = [];
  let captured: { required: Parameters<Factory>[0]; optional: Parameters<Factory>[1] } | undefined;
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const factory: Factory | undefined = extra.factory === null ? undefined : extra.factory ?? (async (required, optional) => {
    captured = { required, optional };
    return {
      lifecycle, daemonUrl: "http://127.0.0.1:1", scopeOf: () => null, toolIds: () => [],
      // Jini 0.7.5 AssistantHost requires `capabilities`; this fake host knows no engine features.
      capabilities: () => null,
      // Jini 0.7.27 AssistantHost requires `deleteConversation`; this fake stores no conversations.
      deleteConversation: async () => {},
      startTurn: async (_input, options = {}) => {
        turns.push(options);
        const { run } = await lifecycle.start({ contextRef: "desktop-chat" }, {});
        return { runId: run.id };
      },
      close: async () => {},
    };
  });
  const runtime = startDesktopChat({
    agentRuntime, userDataDir: dir, beforeAddedRows: () => {}, projectsPath,
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); } },
    allowedSender: () => true,
    revealPath: extra.revealPath ?? (async () => {}), pickDirectory: async () => null,
    broadcast: ({ channel, payload }) => broadcasts.push([channel, payload]),
    readSiteName: ({ siteDir }) => `Site ${path.basename(siteDir)}`,
    ...(extra.readFullCliAccess ? { readFullCliAccess: extra.readFullCliAccess } : {}),
  }, { ...extra.diagnostics, ...(factory === undefined ? {} : { createHost: factory }), siteTools: extra.siteTools });
  t.after(async () => {
    try {
      const host = await runtime.catch(() => undefined);
      await host?.close({});
    } finally {
      await agentRuntime.dispose({});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  return { dir, projectsPath, handlers, broadcasts, turns, runtime, captured: () => captured! };
}

test("embedded chat uses the shell's versions and existing reporter", async (t) => {
  const versions = { app: "desktop-fixture", jini: "shell-fixture" };
  const reporter: NonNullable<DesktopChatMainOptions["reporter"]> = {
    record: () => assert.fail("boot should not record an incident"),
    describe: () => assert.fail("boot should not describe an incident"),
  };
  const s = setup(t, { diagnostics: { reporter, versions } });
  await s.runtime;

  const { diagnostics } = s.captured().required;
  assert.equal(diagnostics.versions, versions);
  assert.equal(diagnostics.createReporter({ versions }), reporter);
});

test("the agent runtime gets its work dir under userData, the conversation store for gaps, and the owner setting", async (t) => {
  const readFullCliAccess = async () => false;
  const s = setup(t, { readFullCliAccess });
  await s.runtime;
  const { required } = s.captured();
  assert.equal(required.run.workDir, path.join(s.dir, "desktop-agent"));
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  const create = t.mock.method(required.conversations, "create");
  const created = await s.handlers.get(CONVERSATION_IPC.create)!(event) as { id: string };
  assert.equal(create.mock.callCount(), 1, "the IPC handler uses the exact store bound to the host");
  const rows = await required.conversations.list({});
  assert.equal(rows[0]?.id, created.id, "host and IPC share the conversation store");
  assert.ok(fs.existsSync(path.join(s.dir, "chats.db")));
  assert.equal(fs.existsSync(path.join(s.dir, "desktop-chat-conversations.json")), false);
  const plan = await required.turn.plan({
    runId: "r",
    input: { agentId: "codex", prompt: "hi" }, scope: null,
    signals: { hosted: false, nativeToolsRestricted: false, labels: [] }, workDir: required.run.workDir,
  });
  assert.equal(plan.runOptions.nativeToolAccess, false);
  for (const channel of Object.values(WORKSPACE_CHAT_IPC).filter((name) => !["workspace:chat:event", "workspace:chat:navigate"].includes(name))) {
    assert.ok(s.handlers.has(channel), `${channel} is registered`);
  }
});

test("without an owner setting the local host uses the environment default", async (t) => {
  const s = setup(t);
  await s.runtime;
  const { required } = s.captured();
  const plan = await required.turn.plan({
    runId: "r",
    input: { agentId: "codex", prompt: "hi" }, scope: null,
    signals: { hosted: false, nativeToolsRestricted: false, labels: [] }, workDir: required.run.workDir,
  });
  assert.equal(plan.runOptions.nativeToolAccess, true);
});

test("static tools navigate while absent site scope prepares desktop-only operation", async (t) => {
  const s = setup(t);
  await s.runtime;
  const tools = s.captured().required.tools;
  const registrations = tools.build({ scopeOf: () => null });
  const ctx: ToolExecutionContext = { executionId: "e", principal: { id: "p" }, run: { id: "r" }, input: { section: "projects" }, signal: new AbortController().signal };
  await registrations.find(tool => tool.descriptor.id === "desktop.navigate")!.handler(ctx);
  assert.deepEqual(s.broadcasts, [[WORKSPACE_CHAT_IPC.navigate, "projects"]]);
  assert.equal(await tools.prepareRun!({ runId: "r", scope: null, principal: { id: "p" } }, {}), undefined);
});

test("host preparation exposes actual site descriptors and forwards release", async (t) => {
  let released = false;
  const executor = { execute: async () => ({ executionId: "e", status: "completed" as const }),
    cancel: () => {}, resumeConfirmation: () => {}, getAuditRecord: () => null };
  const siteTools = { prepareRun: async () => ({ descriptors: [{ id: "content.read", description: "Read site" }], executor,
    release: async () => { released = true; } }) };
  const s = setup(t, { siteTools });
  await s.runtime;
  const prepared = await s.captured().required.tools.prepareRun!({ runId: "r", scope: { addressee: { siteDir: "/a", name: "A" } }, principal: { id: "p" } }, {});
  assert.deepEqual(prepared!.descriptors.map(tool => tool.id), ["content.read"]);
  assert.equal(prepared!.executor, executor);
  await prepared!.release?.({});
  assert.equal(released, true);
});

test("the host's executor gets the approval cards, and their answers work without site tools", async (t) => {
  const s = setup(t);
  await s.runtime;
  assert.equal(typeof s.captured().optional?.makeAgentExecutor, "function", "without it the CLI is refused deletes with no card");
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  const answer = s.handlers.get("workspace:chat:site-surface-answer")!;
  await assert.rejects(Promise.resolve(answer(event, { toolName: "native__delete", params: { __exchangeId: "none" } })),
    { message: "Unknown or expired approval" });
});

test("a start's reported site becomes the turn's addressee only when this app tracks it", async (t) => {
  const s = setup(t);
  const tracked = path.join(s.dir, "tracked-site");
  trackSite({ beforeAddedRows: () => {}, projectsPath: s.projectsPath, siteDir: tracked }, { origin: SITE_ORIGIN.adopted });
  const start = s.handlers.get(WORKSPACE_CHAT_IPC.start)!;
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  await start(event, { prompt: "hi", agentId: "codex", subscriptionId: "s1", activeSiteDir: tracked });
  await start(event, { prompt: "hi", agentId: "codex", subscriptionId: "s2", activeSiteDir: path.join(s.dir, "elsewhere") });
  assert.deepEqual(s.turns.map((turn) => turn.scope), [{ addressee: { siteDir: tracked, name: "Site tracked-site" } }, { addressee: null }]);
});

test("a rejected host boot is reported once, redacted, and stays offline", async (t) => {
  // Built in pieces so no secret-shaped literal sits in the source (same convention as redactor-bindings.test.ts).
  const secret = `tovu_ak_${["0123456789ab", "abcdef0123456789abcdef0123456789"].join(".")}`;
  const failure = new Error(`listener refused: ${secret}`);
  const logged = t.mock.method(console, "error", (..._args: unknown[]) => {});
  const s = setup(t, { factory: async () => { throw failure; } });
  await assert.rejects(s.runtime, failure);
  const online = s.handlers.get(AGENT_INVENTORY_IPC.daemonOnline)!;
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  assert.equal(await online(event), false);
  const args = { runId: "unknown", prompt: "hi", agentId: "claude", subscriptionId: "s1" };
  for (const channel of [WORKSPACE_CHAT_IPC.start, WORKSPACE_CHAT_IPC.reattach, WORKSPACE_CHAT_IPC.stop, WORKSPACE_CHAT_IPC.status]) {
    await assert.rejects(async () => s.handlers.get(channel)!(event, args), { message: "The desktop assistant is offline." });
  }
  assert.equal(logged.mock.calls.length, 1);
  const record = JSON.stringify(logged.mock.calls[0]!.arguments);
  assert.match(record, /ERR-[A-Z0-9-]+/);
  assert.match(record, /Start desktop chat/);
  assert.ok(!record.includes(secret));
  assert.ok(!logged.mock.calls[0]!.arguments.includes(failure));
});

test("by default the real desktop agent runtime starts with every built tool registered", async (t) => {
  const s = setup(t, { factory: null });
  const runtime = await s.runtime;
  const ids = runtime.toolIds({});
  for (const id of ["desktop.list_sites", "desktop.navigate", "tool_gaps_list"]) assert.ok(ids.includes(id), id);
  assert.equal(new URL(runtime.daemonUrl).hostname, "127.0.0.1");
});

test("the desktop reveal tool passes the tracked folder to the native reveal port", async (t) => {
  const revealed: string[] = [];
  const s = setup(t, { revealPath: async ({ target }) => { revealed.push(target); } });
  await s.runtime;
  const siteDir = path.join(s.dir, "catalog");
  trackSite({ beforeAddedRows: () => {}, projectsPath: s.projectsPath, siteDir }, { origin: SITE_ORIGIN.adopted });
  const tools = s.captured().required.tools.build({ scopeOf: () => null });
  const reveal = tools.find((tool) => tool.descriptor.id === "desktop.reveal_site_folder");
  assert.ok(reveal);
  await reveal.handler({ executionId: "reveal", principal: { id: "owner" }, run: { id: "r" }, input: { siteDir }, signal: new AbortController().signal });
  assert.deepEqual(revealed, [siteDir]);
});

test("the site tools fetch keeps the selected session and records a bounded outbound failure", async () => {
  const observed: unknown[] = [];
  const requests: unknown[] = [];
  const failure = new Error("PRIVATE_FETCH");
  const response = new Response(new ReadableStream({ start(controller) { controller.close(); } }));
  let fail = true;
  const fetchSite = bindDesktopSiteFetch({
    operation: "desktop.site-tools.fetch",
    session: ({ partition }) => {
      assert.equal(partition, "persist:correct");
      return { fetch: async (url, init) => { requests.push({ url, init }); if (fail) throw failure; return response; } };
    },
    operations: { trackOperation: input => {
      observed.push(input);
      return { run: fn => fn(), end: outcome => observed.push(outcome) };
    } },
  });
  const url = "http://127.0.0.1:3456/admin?site=PRIVATE_URL";
  const init = { credentials: "include" as const, headers: { authorization: "Bearer PRIVATE_TOKEN", cookie: "PRIVATE_COOKIE" } };
  await assert.rejects(fetchSite({ partition: "persist:correct", url, init }), error => error === failure);
  assert.deepEqual(requests, [{ url, init }]);
  assert.deepEqual(observed, [
    { name: "desktop.site-tools.fetch", attributes: { target: "site-session" } }, { outcome: "failed", failed: true },
  ]);
  fail = false;
  assert.equal(await fetchSite({ partition: "persist:correct", url, init }), response);
  assert.equal(response.bodyUsed, false);
});
