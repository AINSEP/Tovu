/**
 * Coupling audit #5: one runtime at Electron's composition root, drained on quit.
 * Execute the actual root declaration and quit handler with DI fakes because importing main.ts
 * requires Electron. This follows main-shutdown-wiring.test.ts's existing VM seam.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createShutdownTracker, decideBeforeQuit } from "@jini-ai/desktop-host/shutdown";
import { disposeDesktopAgentRuntime } from "./main/boot/boot-sequence.ts";
import { isSitesHomeMainFrame } from "./main/boot/sites-home-sender.ts";
import { sourceFunction } from "./renderer/source.test-support.ts";
import type { DesktopChatMainDeps } from "./desktop-chat-main.ts";

const source = fs.readFileSync(new URL("./main/index.ts", import.meta.url), "utf8");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

/** Exercise the moved IPC registration and its admission checks without booting the chat host. */
function registerSiteSurfaceHandlers(
  { deps, answerSiteSurface }: { deps: DesktopChatMainDeps; answerSiteSurface: (input: unknown) => Promise<unknown> },
  _optional = {},
) {
  const ipcSource = fs.readFileSync(new URL("./workspace-chat-ipc.ts", import.meta.url), "utf8");
  const isAdmitted = sourceFunction({ source: ipcSource, name: "isAdmitted" });
  const assertAdmitted = sourceFunction({ source: ipcSource, name: "assertAdmitted" }, { bindings: { isAdmitted, WorkspaceChatIpcError: Error } });
  // tfeat3 owns the sole surface handler here; only unrelated run and conversation wiring is stubbed.
  const register = sourceFunction({ source: ipcSource, name: "registerWorkspaceChatIpc" }, { bindings: {
    assertAdmitted, registerRunHandlers: () => () => 0, registerAuxiliaryHandlers: () => {},
  } });
  register({ ipcMain: deps.ipcMain, allowedSender: deps.allowedSender, answerSiteSurface, runtime: Promise.resolve({}) });
}

test("main binds chat to the exact live sites-home window and its loaded shell page", async () => {
  const renderer = "/fixture/sites-home.html";
  const shellUrl = pathToFileURL(renderer).href;
  const sent: unknown[][] = [];
  const makeWindow = () => ({ getURL: () => shellUrl, getType: () => "window", isDestroyed: () => false,
    send: (...args: unknown[]) => { sent.push(args); } });
  const original = makeWindow();
  let current = original;
  const native = {};
  const handlers = new Map<string, (event: unknown, input: unknown) => unknown>();
  const siteTools = { answerSurface: async (input: unknown) => input };
  let captured: DesktopChatMainDeps | undefined;
  let capturedOptions: unknown;
  const bind = sourceFunction({ source, name: "startSitesHomeChat" }, { bindings: {
    SITES_RENDERER_PATH: renderer, pathToFileURL, isSitesHomeMainFrame, desktopAgentRuntime: native,
    ipcMain: { handle: (channel: string, handler: (event: unknown, input: unknown) => unknown) => {
      assert.ok(!handlers.has(channel), `duplicate ${channel}`); handlers.set(channel, handler);
    } },
    app: { getPath: () => "/profile" }, desktopPartitions: { beforeAddedRows: () => {} }, readSiteName: () => "site",
    quitPhase: "idle", shell: {}, dialog: {},
  } });
  bind({ projectsPath: "/profile/projects.json", readSender: () => current,
    start: (deps: DesktopChatMainDeps, options: unknown) => { captured = deps; capturedOptions = options; } }, { siteTools });
  assert.ok(captured);
  assert.equal((capturedOptions as { siteTools: unknown }).siteTools, siteTools);
  registerSiteSurfaceHandlers({ deps: captured, answerSiteSurface: siteTools.answerSurface });
  assert.ok(handlers.has("workspace:chat:site-surface-answer"));
  assert.equal(captured.agentRuntime, native);
  assert.equal(captured.allowedSender({ sender: original, frameUrl: shellUrl }), true);
  assert.equal(captured.allowedSender({ sender: original, frameUrl: shellUrl + "#other" }), false);
  assert.equal(captured.allowedSender({ sender: makeWindow(), frameUrl: shellUrl }), false);
  const answer = handlers.get("workspace:chat:site-surface-answer")!;
  const input = { toolName: "content_post_delete", params: { __exchangeId: "exchange-1" } };
  assert.equal(await answer({ sender: original, senderFrame: { parent: null, url: shellUrl } }, input), input);
  for (const event of [
    { sender: makeWindow(), senderFrame: { parent: null, url: shellUrl } },
    { sender: original, senderFrame: { parent: null, url: shellUrl + "#other" } },
    { sender: original, senderFrame: { parent: {}, url: shellUrl } },
    { sender: original },
  ]) await assert.rejects(async () => answer(event, input), /only available in the main window/);
  current = makeWindow();
  assert.equal(captured.allowedSender({ sender: original, frameUrl: shellUrl }), false);
  assert.equal(captured.allowedSender({ sender: current, frameUrl: shellUrl }), true);
  await assert.rejects(async () => answer({ sender: original, senderFrame: { parent: null, url: shellUrl } }, input), /only available in the main window/);
  assert.equal(await answer({ sender: current, senderFrame: { parent: null, url: shellUrl } }, input), input);
  captured.broadcast({ channel: "workspace:chat:navigate", payload: "projects" });
  assert.deepEqual(sent, [["workspace:chat:navigate", "projects"]]);
});

test("sites home stays on the runner stubs unless TOVU_DESKTOP_EMBEDDED_CHAT is exactly 1", async () => {
  // Shipping default (owner amendment 3): the embedded host is opt-in only. The chat module is
  // never loaded on this path, so a stray dynamic import would itself fail inside the VM seam.
  for (const env of [{}, { TOVU_DESKTOP_EMBEDDED_CHAT: "0" }, { TOVU_DESKTOP_EMBEDDED_CHAT: "true" }]) {
    const boots: { optional: unknown }[] = [];
    const boot = sourceFunction({ source, name: "bootSitesHomeMode" }, { bindings: {
      DESKTOP_BOOT_ENV: env, quitPhase: "idle", sitesHomeCtx: () => ({ projectsPath: "/profile/projects.json" }),
      runSitesHomeBoot: (_required: unknown, optional: unknown) => { boots.push({ optional }); },
      startSitesHomeChat: () => assert.fail("chat host started without the opt-in"),
      settleLegacyOwnerStoreOnStart: () => {}, registerGuestNavigationPolicy: () => {}, installAppWideMenu: () => {},
      singleWindowPorts: () => ({}),
    } });
    await boot();
    assert.deepEqual(boots, [{ optional: {} }], JSON.stringify(env));
  }
});

test("desktop app creates one runtime outside window/site callbacks", async () => {
  const declarations = source.match(/^const desktopAgentRuntime = createNativeAgentRuntime\(.+\);$/gm) ?? [];
  assert.equal(declarations.length, 1);
  assert.equal((source.match(/createNativeAgentRuntime\(/g) ?? []).length, 1);
  let creations = 0;
  const env = { PATH: "/fixture/desktop", CODEX_DISABLE_PLUGINS: "1" };
  const context = vm.createContext({
    process: { env },
    createNativeAgentRuntime: (input: Parameters<typeof createNativeAgentRuntime>[0]) => {
      creations++;
      assert.equal(input.env, env);
      return createNativeAgentRuntime(input);
    },
  });
  vm.runInContext(declarations[0]!, context);
  const first = vm.runInContext("desktopAgentRuntime", context) as ReturnType<typeof createNativeAgentRuntime>;
  const second = vm.runInContext("desktopAgentRuntime", context);
  assert.equal(first, second);
  assert.equal(creations, 1);
  assert.deepEqual(first.hostEnv, env);
  await first.dispose({});
});

test("quit waits for owned runtime disposal even without sites and disposes once across repeated quits", async () => {
  const start = source.indexOf('\napp.on("before-quit", ');
  assert.notEqual(start, -1);
  const end = source.indexOf("\n});", start);
  assert.notEqual(end, -1);
  let finishDisposal!: () => void;
  const disposal = new Promise<void>((resolve) => { finishDisposal = resolve; });
  const hostBoot = deferred<{ close: () => Promise<void> }>();
  const hostClose = deferred<void>();
  let finishProductDisposal!: () => void;
  const productDisposal = new Promise<void>((resolve) => { finishProductDisposal = resolve; });
  let finishMcpClose!: () => void;
  const mcpClose = new Promise<void>((resolve) => { finishMcpClose = resolve; });
  let finishAgentShutdown!: () => void;
  const agentShutdown = new Promise<void>((resolve) => { finishAgentShutdown = resolve; });
  const shutdownOrder: string[] = [];
  let disposals = 0;
  let mcpCloses = 0;
  let importStops = 0;
  let agentShutdowns = 0;
  let lifecycleStops = 0;
  let quitNotifications = 0;
  let prevented = 0;
  let finalQuits = 0;
  let onQuit!: (event: { preventDefault(): void }) => void;
  let finishedQuit!: () => void;
  const quitCompleted = new Promise<void>((resolve) => { finishedQuit = resolve; });
  const event = { preventDefault: () => { prevented++; } };
  const context = vm.createContext({
    lastWindowQuit: { onQuitStarted: () => { quitNotifications++; } },
    stopSiteLifecycle: () => { lifecycleStops++; },
    siteDiscovery: { abortAll: () => {} },
    quitPhase: "idle", openSites: new Map(),
    pendingTeardowns: createShutdownTracker({}), decideBeforeQuit,
    desktopChatHost: hostBoot.promise, disposeDesktopAgentRuntime,
    productState: { disposers: [() => { shutdownOrder.push("product-listeners"); }, () => { shutdownOrder.push("product-memory"); }],
      product: { dispose: () => { shutdownOrder.push("product"); return productDisposal; } } },
    desktopAgentRuntime: { dispose: () => { shutdownOrder.push("runtime"); disposals++; return disposal; } },
    desktopMcpHttp: { close: () => { shutdownOrder.push("mcp"); mcpCloses++; return mcpClose; } },
    stopRunningImports: async () => { shutdownOrder.push("imports"); importStops++; },
    desktopAgentService: { shutdown: () => { shutdownOrder.push("agent-service"); agentShutdowns++; return agentShutdown; } },
    siteThemePreviews: { dispose: () => { shutdownOrder.push("previews"); } },
    desktopUpdater: { finalQuitHeldForUpdate: () => false },
    // before-quit now also disarms the routine wake relay (main-shutdown-wiring.test.ts pins that call).
    disposeDesktopRoutines: () => {},
    QUIT_DEADLINE_MS: 30_000,
    setTimeout: () => ({ unref: () => {} }), clearTimeout: () => {},
    app: {
      on: (channel: string, listener: typeof onQuit) => {
        assert.equal(channel, "before-quit");
        onQuit = listener;
      },
      quit: () => { shutdownOrder.push("quit"); finalQuits++; onQuit(event); finishedQuit(); },
      exit: () => assert.fail("quit must drain rather than force exit"),
    },
  });
  // The entry is TypeScript: strip the handler's type annotations before the VM runs it as JavaScript.
  vm.runInContext(stripTypeScriptTypes(source.slice(start, end + "\n});".length)), context);
  onQuit(event);
  onQuit(event);
  assert.equal(prevented, 2);
  assert.equal(quitNotifications, 2, 'each quit attempt revokes pending last-window confirmation');
  assert.equal(disposals, 0, "runtime must remain alive while host boot is pending");
  assert.equal(lifecycleStops, 2, 'each quit attempt revokes automatic site work before draining');
  assert.deepEqual(shutdownOrder, ["product-listeners", "product-memory", "product", "mcp", "imports", "previews"]);
  assert.equal(vm.runInContext("quitPhase", context), "draining");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(finalQuits, 0);
  assert.equal(agentShutdowns, 1);
  // Settle the newly wired resources first so runtime disposal remains the sole final blocker.
  finishAgentShutdown();
  finishMcpClose();
  finishProductDisposal();
  hostBoot.resolve({ close: () => { shutdownOrder.push("host"); return hostClose.promise; } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(finalQuits, 0, "quit awaits the host while it closes");
  assert.equal(disposals, 0);
  hostClose.resolve(undefined);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(disposals, 1);
  assert.equal(finalQuits, 0, "quit then awaits runtime disposal");
  finishDisposal();
  await quitCompleted;
  assert.equal(quitNotifications, 3, 'the final quit also notifies the controller');
  assert.equal(finalQuits, 1);
  assert.equal(disposals, 1);
  assert.equal(mcpCloses, 1);
  assert.equal(importStops, 1);
  assert.equal(agentShutdowns, 1);
  assert.equal(prevented, 2);
  assert.equal(lifecycleStops, 3, 'the final reentrant quit also revokes lifecycle work');
  assert.equal(vm.runInContext("quitPhase", context), "drained");
  assert.deepEqual(shutdownOrder, ["product-listeners", "product-memory", "product", "mcp", "imports", "previews", "agent-service", "host", "runtime", "quit"]);
});

test("a rejected host boot or failed close does not skip disposing the native runtime", async () => {
  const calls: string[] = [];
  const runtime = { dispose: async () => { calls.push("dispose"); } };
  await disposeDesktopAgentRuntime({ host: Promise.reject(new Error("failed to bind")), runtime });
  assert.deepEqual(calls, ["dispose"]);
  const host = Promise.resolve({ close: async () => { calls.push("close"); throw new Error("failed to close"); } });
  await assert.rejects(disposeDesktopAgentRuntime({ host, runtime }), /failed to close/);
  assert.deepEqual(calls, ["dispose", "close", "dispose"]);
});
