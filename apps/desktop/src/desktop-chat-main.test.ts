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
import type { TurnAddressee } from "./desktop-agent-tools.ts";
import type { DesktopChatMainOptions } from "./desktop-chat-main.ts";
import { SITE_ORIGIN, trackSite } from "./tracked-sites.ts";
import { AGENT_INVENTORY_IPC, CONVERSATION_IPC, WORKING_DIRECTORY_IPC, WORKSPACE_CHAT_IPC, type ChatIpcMain } from "./workspace-chat-ipc.ts";

test("a renderer-reported folder resolves only to a tracked site, normalized, with its display name", () => {
  const ports = { readTracked: () => [{ siteDir: "/sites/alpha" }], readSiteName: ({ siteDir: dir }: { siteDir: string }) => `name of ${dir}` };
  assert.deepEqual(resolveTrackedAddressee({ siteDir: "/sites/alpha", ports }), { siteDir: "/sites/alpha", name: "name of /sites/alpha" });
  assert.deepEqual(resolveTrackedAddressee({ siteDir: "/sites/beta/../alpha/", ports }), { siteDir: "/sites/alpha", name: "name of /sites/alpha" });
  assert.equal(resolveTrackedAddressee({ siteDir: "/sites/untracked", ports }), null, "an arbitrary folder never becomes the turn's site");
  assert.deepEqual(resolveTrackedAddressee({ siteDir: "sites/alpha", ports }), { siteDir: "/sites/alpha", name: "name of /sites/alpha" },
    "a relative report is anchored at the filesystem root, never at this process's cwd");
});

type Factory = NonNullable<DesktopChatMainOptions["createHost"]>;

function setup(t: TestContext, extra: { readFullCliAccess?: () => Promise<boolean>; factory?: Factory | null; revealPath?: (input: { target: string }) => Promise<void> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-chat-main-"));
  const agentRuntime = createNativeAgentRuntime({ env: {} });
  const projectsPath = path.join(dir, "projects.json");
  const handlers = new Map<string, Parameters<ChatIpcMain["handle"]>[1]>();
  const broadcasts: unknown[][] = [];
  const turns: TurnOptions<TurnAddressee>[] = [];
  let captured: { required: Parameters<Factory>[0]; optional: Parameters<Factory>[1] } | undefined;
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const factory: Factory | undefined = extra.factory === null ? undefined : extra.factory ?? (async (required, optional) => {
    captured = { required, optional };
    return {
      lifecycle, daemonUrl: "http://127.0.0.1:1", scopeOf: () => null, toolIds: () => [],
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
  }, factory === undefined ? {} : { createHost: factory });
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
  assert.ok(fs.existsSync(path.join(s.dir, "desktop-chat-conversations.json")));
  const plan = await required.turn.plan({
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
    input: { agentId: "codex", prompt: "hi" }, scope: null,
    signals: { hosted: false, nativeToolsRestricted: false, labels: [] }, workDir: required.run.workDir,
  });
  assert.equal(plan.runOptions.nativeToolAccess, true);
});

test("host diagnostics redact Tovu key values while preserving the key id and useful context", async (t) => {
  const s = setup(t);
  await s.runtime;
  const { redact } = s.captured().required.diagnostics;
  // Keep the credential fixture in pieces, as in redactor-bindings.test.ts.
  const token = ["Z9y8X7w6V5u4", "T3s2R1q0P9o8"].join("");
  const key = `tovu_ak_${["abcdef012345", token].join(".")}`;
  const context = "ERR-UPSTREAM: /sites/alpha/config.json at 127.0.0.1 owner@example.test";
  const clean = `${context}; key=tovu_ak_abcdef012345.[REDACTED:tovu_api_key]`;
  assert.equal(redact({ text: `${context}; key=${key}` }), clean);
  assert.equal(redact({ text: clean }), clean, "repeated redaction preserves the diagnostic");
  assert.equal(redact({ text: context }), context, "ordinary diagnostic context remains readable");
  assert.equal(redact({ text: "" }), "");
});

test("working directory IPC checks the filesystem and normalizes only existing directories", async (t) => {
  const s = setup(t);
  await s.runtime;
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  const exists = s.handlers.get(WORKING_DIRECTORY_IPC.exists)!;
  const normalize = s.handlers.get(WORKING_DIRECTORY_IPC.normalize)!;
  const directory = path.join(s.dir, "workspace");
  assert.equal(await exists(event, directory), false);
  assert.equal(await normalize(event, directory), null);
  fs.mkdirSync(directory);
  // Include dot segments without path.join(), which would normalize them before IPC sees them.
  const reported = `${directory}${path.sep}..${path.sep}workspace${path.sep}`;
  assert.equal(await exists(event, reported), true);
  assert.equal(await normalize(event, reported), directory);
  fs.rmdirSync(directory);
  fs.writeFileSync(directory, "a file is not a working directory");
  assert.equal(await exists(event, directory), false);
  assert.equal(await normalize(event, directory), null);
  fs.unlinkSync(directory);
  assert.equal(await exists(event, directory), false, "a deleted path must not remain accepted");
  assert.equal(await normalize(event, directory), null);
});

test("the host directory port creates missing parents, preserves existing files, and rejects a file collision", async (t) => {
  const s = setup(t);
  await s.runtime;
  const { ensureDirectory, workDir } = s.captured().required.run;
  const directory = path.join(workDir, "turns", "transcripts");
  assert.equal(fs.existsSync(directory), false);
  await ensureDirectory({ path: directory });
  assert.equal(fs.statSync(directory).isDirectory(), true);
  const transcript = path.join(directory, "turn.json");
  fs.writeFileSync(transcript, '{"messages":["keep this turn"]}');
  await ensureDirectory({ path: directory });
  assert.equal(fs.readFileSync(transcript, "utf8"), '{"messages":["keep this turn"]}');
  await assert.rejects(async () => { await ensureDirectory({ path: transcript }); }, {
    name: "Error", code: "EEXIST", message: /^EEXIST: file already exists, mkdir /,
  });
  assert.equal(fs.readFileSync(transcript, "utf8"), '{"messages":["keep this turn"]}');
});

test("the built tools navigate the shell by broadcast and reach the unbuilt site gateway by default", async (t) => {
  const s = setup(t);
  await s.runtime;
  const tools = s.captured().required.tools.build({ scopeOf: () => ({ siteDir: "/sites/a", name: "A" }) });
  const ctx = (input: unknown): ToolExecutionContext => ({ executionId: "e", principal: { id: "p" }, run: { id: "r" }, input, signal: new AbortController().signal });
  await tools.find((tool) => tool.descriptor.id === "desktop.navigate")!.handler(ctx({ section: "projects" }));
  assert.deepEqual(s.broadcasts, [[WORKSPACE_CHAT_IPC.navigate, "projects"]]);
  const listed = await tools.find((tool) => tool.descriptor.id === "site.list_tools")!.handler(ctx({})) as { isError: boolean; text: string };
  assert.equal(listed.isError, true);
  assert.match(listed.text, /^A's tools are unavailable this turn: .*inbound tool route is not built/);
});

test("a start's reported site becomes the turn's addressee only when this app tracks it", async (t) => {
  const s = setup(t);
  const tracked = path.join(s.dir, "tracked-site");
  trackSite({ beforeAddedRows: () => {}, projectsPath: s.projectsPath, siteDir: tracked }, { origin: SITE_ORIGIN.adopted });
  const start = s.handlers.get(WORKSPACE_CHAT_IPC.start)!;
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  await start(event, { prompt: "hi", agentId: "codex", subscriptionId: "s1", activeSiteDir: tracked });
  await start(event, { prompt: "hi", agentId: "codex", subscriptionId: "s2", activeSiteDir: path.join(s.dir, "elsewhere") });
  assert.deepEqual(s.turns.map((turn) => turn.scope), [{ siteDir: tracked, name: "Site tracked-site" }, null]);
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
  for (const id of ["desktop.list_sites", "desktop.navigate", "site.list_tools", "site.call_tool", "tool_gaps_list"]) assert.ok(ids.includes(id), id);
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
