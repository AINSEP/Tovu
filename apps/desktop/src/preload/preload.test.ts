/** Speech bridge adoption and host exposure guards for the sites-home preload. */
// Both the site-admin CommonJS preload and sites-home ESM preload expose voice; a namespace
// rename applied to only one leaves that window's mic silently dead. Keep speech-ipc.ts as the
// host channel authority. Reading source keeps these adoption checks usable before a build;
// real contextBridge exposure still requires Electron's preload context.
// Shared bridge rationale: Jini/packages/desktop-host/src/speech/speech-bridge.ts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

import { SPEECH_HOST } from "../speech/speech-host-config.ts";
import { RUNNER_APP_CHECK_FOR_UPDATES_CHANNEL, RUNNER_APP_VERSION_CHANNEL } from "../contracts/app-version.ts";
import { RUNNER_RESOURCES_GET_CHANNEL } from "../contracts/resources.ts";
import { SITE_VIEW_PREFERENCE_CHANNELS as VIEWS } from "../contracts/site-view-preference.ts";
import { OWNER_STORE_CHANNELS } from "../contracts/owner-store.ts";
import { RUNNER_AGENT_INVENTORY_CHANNELS as INVENTORY } from "../contracts/runtime-inventory.ts";
import { DESKTOP_SITE_CHANNELS, SITE_IPC_CHANNELS as SITE, SITE_THEME_PREVIEW_CHANNELS as THEME } from "../contracts/project.ts";
import { SITE_PRESENCE_CHANNEL } from "../contracts/project.ts";
import { IDLE_SITE_SLEEP_CHANNELS as SLEEP } from "../contracts/site-view-preference.ts";
import { WORKSPACE_CHAT_CHANNELS as CHAT } from "../contracts/workspace-chat.ts";
import { RUNNER_WORKING_DIRECTORY_CHANNELS as WORKDIR } from "../contracts/working-directory.ts";
import { FIND_IN_PAGE_CHANNELS as FIND, FIND_RESULT_CHANNEL } from "../contracts/find-in-page.ts";
import { RUNNER_CHAT_ATTACHMENT_CHANNELS as ATTACHMENT } from "../contracts/chat-attachments.ts";
import { WORKSPACE_CONVERSATION_CHANNELS as CONVERSATION } from "../contracts/workspace-conversations.ts";
import { IMPORT_HANDOFF_CHANNELS as IMPORT_HANDOFF } from "../contracts/import-handoff.ts";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const source = fs.readFileSync(path.join(__dirname, "preload.mts"), "utf8");

test("preload.mts uses the shared speech bridge with the Tovu channel namespace", () => {
  assert.match(source, /createSpeechBridge/);
  assert.match(source, /channelNamespace: 'tovu:speech'/);
  assert.equal(SPEECH_HOST.channelNamespace, "tovu:speech");
});

test("preload.mts exposes both bridges — dropping either is what the port had to avoid", () => {
  assert.match(source, /contextBridge\.exposeInMainWorld\(\s*'tovuRunner'/);
  assert.match(source, /contextBridge\.exposeInMainWorld\(\s*'tovuVoice'/);
});

// PARITY: both renderer bridges remain exposed and the ESM voice bridge preserves positional IPC.
test("the ESM preload exposes shared keys, runner and voice and maps methods to fixed contract channels", async (t) => {
  // The preload's emitted .js contract paths resolve to TypeScript source through the node pass's
  // `--import ./scripts/resolve-ts-ext.ts`, not tsx's register(): that loaded the contracts a second
  // way and wrote a second coverage image of them (coverage-runner-split.test.ts guards that).
  const exposed = new Map<string, Record<string, (...args: unknown[]) => unknown>>();
  const invokes: unknown[][] = [];
  let stopReply: unknown;
  let catalogReply: unknown;
  const sends: unknown[][] = [];
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const availability = { available: true };
  const transcription = { text: "hello", elapsedMs: 7 };
  const frameCalls: unknown[][] = [];
  const file = { name: "photo.png" };
  t.mock.module("electron", {
    namedExports: {
      contextBridge: { exposeInMainWorld: (name: string, bridge: Record<string, (...args: unknown[]) => unknown>) => exposed.set(name, bridge) },
      ipcRenderer: {
        send: (channel: string, payload: unknown) => { sends.push([channel, payload]); },
        on(channel: string, handler: (...args: unknown[]) => void) {
          if (!listeners.has(channel)) listeners.set(channel, new Set());
          listeners.get(channel)!.add(handler);
        },
        removeListener(channel: string, handler: (...args: unknown[]) => void) { listeners.get(channel)?.delete(handler); },
        invoke: async (channel: string, ...args: unknown[]) => {
        invokes.push([channel, ...args]);
        if (channel === "tovu:speech:isAvailable") return availability;
        if (channel === CHAT.stop && stopReply) return stopReply;
        if (channel === SITE.list && catalogReply) return catalogReply;
        return channel === "tovu:speech:transcribe" ? transcription : `reply:${channel}`;
      } },
      webFrame: {
        getZoomLevel: () => { frameCalls.push(["getZoomLevel"]); return 2; },
        setZoomLevel: (level: number) => { frameCalls.push(["setZoomLevel", level]); },
      },
      webUtils: { getPathForFile: (value: unknown) => { frameCalls.push(["getPathForFile", value]); return "/Users/me/photo.png"; } },
    },
  });
  await import("./preload.mts");
  assert.deepEqual([...exposed.keys()], ["tovuOwnerStore", "tovuTelemetry", "tovuRunner", "tovuVoice"]);
  const telemetry = exposed.get('tovuTelemetry')!;
  assert.ok(Object.isFrozen(telemetry));
  assert.deepEqual(Object.keys(telemetry), ['report', 'reportShellFailure']);
  telemetry.report!({ payload: { kind: 'action', id: 'open_admin' } });
  assert.deepEqual(sends, [['tovu:product-telemetry', { kind: 'action', id: 'open_admin' }]]);
  const runner = exposed.get("tovuRunner")!;
  const bridgeSource = ts.createSourceFile("runner-api.ts", fs.readFileSync(path.join(__dirname, "../renderer/runner-api.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  const declaration = bridgeSource.statements.find((node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === "RunnerInventoryBridge");
  assert.ok(declaration, "the renderer's bridge contract must be found");
  const expectedKeys = declaration.members.map((member) => member.name!.getText(bridgeSource));
  assert.ok(expectedKeys.length > 30);
  assert.deepEqual(Object.keys(runner).sort(), expectedKeys.sort());
  for (const [method, channel, payload] of [
    ["onFindToggle", "runner:find:toggle", undefined],
    ["onSiteHistory", "runner:sites:history", "back"],
    ["onZoomCommand", "runner:zoom:command", "in"],
  ] as const) {
    const received: unknown[] = [];
    const off = runner[method]!({ listener: (value: unknown) => received.push(value) }) as () => void;
    assert.equal(listeners.get(channel)?.size, 1, `${method} must subscribe to its native channel`);
    for (const handler of listeners.get(channel)!) handler({ sender: "must not cross bridge" }, payload);
    assert.deepEqual(received, [payload]);
    off();
    assert.equal(listeners.get(channel)?.size, 0, `${method} must remove its listener`);
    for (const handler of listeners.get(channel)!) handler({}, payload);
    assert.deepEqual(received, [payload], "no delivery after unsubscribe");
  }
  const voice = exposed.get("tovuVoice")!;
  assert.deepEqual(Object.keys(voice), ["isAvailable", "transcribe"]);
  assert.equal(await voice.isAvailable!(), availability);
  const samples = new Float32Array([0.1, -0.2]);
  assert.equal(await voice.transcribe!({ samples, sampleRate: 48000 }), transcription);
  assert.deepEqual(invokes, [["tovu:speech:isAvailable"], ["tovu:speech:transcribe", samples, 48000]]);
  assert.equal(invokes[1]![1], samples);
  const ownerStore = exposed.get("tovuOwnerStore")!;
  assert.ok(Object.isFrozen(ownerStore));
  assert.deepEqual(Object.keys(ownerStore), Object.keys(OWNER_STORE_CHANNELS));
  const privateInput = { passphrase: "stdin-only-value" };
  for (const [action, channel] of Object.entries(OWNER_STORE_CHANNELS)) {
    assert.equal(await ownerStore[action]!(privateInput, {}), `reply:${channel}`);
    assert.deepEqual(invokes.at(-1), [channel, privateInput]);
  }
  await assertEveryRunnerMethod({ exposed, invokes, listeners, frameCalls, file });
  catalogReply = { kind: "desktop-failure", code: "PROJECT_CATALOG_FAILED", errorId: "ERR-0000-0000-0000-0002" };
  assert.deepEqual(await runner.listSites!(), catalogReply);
  const notices: unknown[] = [];
  const offStop = runner.onChatStopFailure!({ listener: (notice: unknown) => notices.push(notice) }) as () => void;
  stopReply = { kind: "desktop-failure", code: "CHAT_STOP_FAILED", errorId: "ERR-0000-0000-0000-0001" };
  assert.deepEqual(await runner.chatStop!({ runId: "run-1" }), stopReply);
  assert.deepEqual(notices, [stopReply]);
  offStop();
  await runner.chatStop!({ runId: "run-1" });
  assert.deepEqual(notices, [stopReply]);
});

const input = { marker: "renderer-input" };
const surfaceAnswer = { toolName: "content_post_delete", params: { __exchangeId: "exchange-1", allow: true } };
const siteScreen = { id: "site-1", surface: "admin" };
const powerRequest = { id: "site-1", action: "restart", expectedState: "running" };
const invokeCases: [method: string, args: unknown[], expected: unknown[]][] = [
    ["answerSiteToolSurface", [{ toolName: "content.write", params: { __exchangeId: "approval-1" }, url: "https://untrusted.invalid" }],
      ["workspace:chat:site-surface-answer", { toolName: "content.write", params: { __exchangeId: "approval-1" } }]],
    ["answerSiteToolSurface", [{ ...surfaceAnswer, ignored: "must not cross bridge" }], ["workspace:chat:site-surface-answer", surfaceAnswer]],
    ["getAppVersion", [], [RUNNER_APP_VERSION_CHANNEL]],
    ["getIdleSiteSleepMinutes", [], [SLEEP.read]],
    ["setIdleSiteSleepMinutes", [5], [SLEEP.write, 5]],
    ["keepSiteRunning", [{ id: "/sites/a" }], [SITE.keepRunning, { id: "/sites/a" }]],
    ["reportOpenSiteTabs", [{ siteIds: ['a', 'b'] }], [SITE_PRESENCE_CHANNEL, { siteIds: ['a', 'b'] }]],
    ["reportDesktopSiteScreen", [siteScreen], [DESKTOP_SITE_CHANNELS.context, siteScreen]],
    ["getResources", [{ panelOpen: true }, {}], [RUNNER_RESOURCES_GET_CHANNEL, { panelOpen: true }]],
    ["checkForUpdates", [], [RUNNER_APP_CHECK_FOR_UPDATES_CHANNEL]],
    ["getMaximumLiveSiteViews", [], [VIEWS.read]],
    ["setMaximumLiveSiteViews", [{ maximum: 3 }], [VIEWS.write, 3]],
    ["listAgents", [], [INVENTORY.list]],
    ["rescanAgents", [], [INVENTORY.rescan]],
    ["daemonOnline", [], [INVENTORY.daemonOnline]],
    ["listSites", [], [SITE.list]],
    ["rescanSites", [], [SITE.rescan]],
    ["listSiteFolders", [], [SITE.listFolders]],
    ["saveSiteSettings", [input], [SITE.saveSettings, input]],
    ["setSitesHome", [], [SITE.setHome]],
    ["addSiteFolder", [], [SITE.addFolder]],
    ["removeSiteFolder", [{ root: "/r" }], [SITE.removeFolder, { root: "/r" }]],
    ["addSite", [], [SITE.addSite]],
    ["addDroppedSite", [{ folder: "/site" }], [SITE.addSite, { folder: "/site" }]],
    ["importSiteArchive", [{ url: "https://x.test/a.tovu.zip" }], [SITE.importArchive, { url: "https://x.test/a.tovu.zip" }]],
    ["cancelSiteImport", [], [SITE.cancelImport]],
    ["planNewDir", [{ name: "Blog" }], [SITE.planNewDir, { name: "Blog" }]],
    ["createSite", [input], [SITE.create, input]],
    ["listTokenSignInPlugins", [], [SITE.tokenSignInPlugins]],
    ["renameSite", [input], [SITE.rename, input]],
    ["getSitePreview", [{ id: "site-1" }], [SITE.preview, "site-1"]],
    ["locateSite", [{ id: "site-1" }], [SITE.locate, "site-1"]],
    ["startSite", [{ id: "site-1" }], [SITE.start, "site-1"]],
    ["stopSite", [{ id: "site-1" }], [SITE.stop, "site-1"]],
    ["powerSite", [powerRequest], [DESKTOP_SITE_CHANNELS.power, powerRequest]],
    ["deleteSite", [{ id: "site-1" }], [SITE.delete, "site-1"]],
    ["openSiteExternal", [input], [SITE.openExternal, input]],
    ["chatStart", [input], [CHAT.start, input]],
    ["chatReattach", [input], [CHAT.reattach, input]],
    ["chatDetach", [{ subscriptionId: "sub-1" }], [CHAT.detach, { subscriptionId: "sub-1" }]],
    ["chatStop", [{ runId: "run-1" }], [CHAT.stop, { runId: "run-1" }]],
    ["chatStatus", [{ runId: "run-1" }], [CHAT.status, { runId: "run-1" }]],
    ["findInPage", [input], [FIND.find, input]],
    ["stopFindInPage", [], [FIND.stop]],
    ["pickWorkingDirectory", [{}, { currentDirectory: "/cur" }], [WORKDIR.pick, "/cur"]],
    ["workingDirectoryExists", [{ directory: "/d" }], [WORKDIR.exists, "/d"]],
    ["normalizeWorkingDirectory", [{ directory: "/d" }], [WORKDIR.normalize, "/d"]],
    ["saveChatAttachment", [input], [ATTACHMENT.save, input]],
    ["listConversations", [], [CONVERSATION.list]],
    ["createConversation", [], [CONVERSATION.create]],
    ["renameConversation", [input], [CONVERSATION.rename, input]],
    ["deleteConversation", [{ id: "c1" }], [CONVERSATION.delete, { id: "c1" }]],
    ["loadConversationMessages", [{ conversationId: "c1" }], [CONVERSATION.loadMessages, { conversationId: "c1" }]],
    ["saveConversationMessage", [input], [CONVERSATION.saveMessage, input]],
];

const eventCases = [
  ["onChatEvent", CHAT.event], ["onNavigate", CHAT.navigate], ["onFindResult", FIND_RESULT_CHANNEL],
  ["onMaximumLiveSiteViewsChanged", VIEWS.changed], ["onOpenImport", IMPORT_HANDOFF.open],
  ["onDesktopOpenSite", DESKTOP_SITE_CHANNELS.open],
] as const;

/** Check each bridge method against the same Electron stand-in used by the exposure test. */
async function assertEveryRunnerMethod({ exposed, invokes, listeners, frameCalls, file }: {
  exposed: Map<string, Record<string, (...args: unknown[]) => unknown>>; invokes: unknown[][];
  listeners: Map<string, Set<(...args: unknown[]) => void>>; frameCalls: unknown[][]; file: unknown;
}): Promise<void> {
  const runner = exposed.get("tovuRunner")!;
  assert.ok(Object.isFrozen(runner), "the page must not be able to swap a bridge method");

  for (const [method, args, expected] of invokeCases) {
    invokes.length = 0;
    assert.equal(await runner[method]!(...args), `reply:${expected[0]}`, `${method} resolves main's reply`);
    assert.deepEqual(invokes, [expected], method);
  }

  for (const [method, channel] of eventCases) {
    const received: unknown[] = [];
    const off = runner[method]!({ listener: (value: unknown) => received.push(value) }) as () => void;
    for (const handler of listeners.get(channel)!) handler({ sender: "must not cross bridge" }, "payload");
    off();
    assert.deepEqual(received, ["payload"], method);
    assert.equal(listeners.get(channel)!.size, 0, `${method} must remove its listener`);
  }

  assert.equal(runner.getZoomLevel!(), 2);
  runner.setZoomLevel!({ level: 1.5 });
  assert.equal(runner.getPathForFile!(file), "/Users/me/photo.png");
  assert.deepEqual(frameCalls, [["getZoomLevel"], ["setZoomLevel", 1.5], ["getPathForFile", file]]);

  invokes.length = 0;
  const frames: unknown[] = [];
  const stopWatching = runner.watchSitePreview!({ siteDir: "/s", listener: (frame: unknown) => frames.push(frame) }) as () => void;
  for (const handler of listeners.get(THEME.event)!) handler({ sender: "x" }, { siteDir: "/s", revision: "r1" });
  stopWatching();
  assert.deepEqual(frames, [{ siteDir: "/s", revision: "r1" }]);
  assert.equal(invokes[0]![0], THEME.watch);
  assert.equal(invokes[1]![0], THEME.unwatch);

  const covered = new Set([...invokeCases.map(([method]) => method), ...eventCases.map(([method]) => method),
    "getZoomLevel", "setZoomLevel", "getPathForFile", "watchSitePreview", "onChatStopFailure", "onSiteHistory", "onFindToggle", "onZoomCommand"]);
  assert.deepEqual(Object.keys(runner).filter((key) => !covered.has(key)), [], "a new bridge method needs a case here");
}
