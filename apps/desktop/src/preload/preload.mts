import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { readDesktopIpcFailure, unwrapDesktopIpcReply, type DesktopIpcFailure } from "../contracts/desktop-ipc-failure.js";
import { STORAGE_SHEET_ENABLED, createStorageSheetBridge } from '../contracts/storage-sheet.js';
/**
 * Deliberately narrow renderer bridge for the SITES HOME window. That window is sandboxed, so
 * `npm run build:preload` bundles this file and everything it imports into one CommonJS
 * `dist/preload/preload.cjs` whose only `require` is `electron`. Do not import a Node built-in here.
 * The page remains isolated from Node and receives only the fixed, explicit allowlists below.
 *
 * Ported from `Tovu-Runner/src/preload/preload.mts`. The `tovuRunner` half is that file unchanged;
 * `tovuVoice` is this shell's own addition, and the reason for it is that Electron takes exactly
 * ONE `preload` per window. Site-admin windows keep `sandbox: true` and
 * their separate `src/speech/preload-speech.cts` — the wiring fixed in `4b89cd09` still keeps
 * the admin and sites-home surfaces separate. The sites home window cannot use that preload (it needs `tovuRunner` too), so rather than
 * dropping one bridge it re-exposes both, and the mic keeps working inside the ported UI.
 *
 * **Never import speech-ipc.ts into a preload.** That main-process module pulls in
 * mac-on-device-transcriber.ts and therefore child_process, which must not be resolved here.
 * Both preloads now use Jini's narrow bridge with Tovu's channel namespace; the sandboxed admin
 * preload bundles it so Electron's restricted require needs only electron. The host uses an
 * object-shaped renderer API, and preload tests guard channel/payload parity with speech-ipc.ts.
 * Shared keys use `tovuOwnerStore`, with fixed channels and all filesystem/CLI work kept in main.
 *
 * The `tovuRunner` channel names are imported from `../contracts/*.js`; the bundle inlines them, and
 * the contracts are pure constant/type modules with no Node surface of their own.
 */
// Narrow speech bridge: Jini/packages/voice/src/desktop/preload/speech-bridge.ts.
import { createSiteThemePreviewBridge } from '../contracts/site-theme-preview-bridge.js';
import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import { createSpeechBridge } from '@jini-ai/voice/desktop/preload';
import { createPreloadSubscriber } from '@jini-ai/desktop-host/electron/preload';
import { RUNNER_AGENT_INVENTORY_CHANNELS } from '../contracts/runtime-inventory.js';
import { RUNNER_APP_CHECK_FOR_UPDATES_CHANNEL, RUNNER_APP_VERSION_CHANNEL } from '../contracts/app-version.js';
import { RUNNER_RESOURCES_GET_CHANNEL, type ResourcesRequest } from '../contracts/resources.js';
import { SITE_VIEW_PREFERENCE_CHANNELS, IDLE_SITE_SLEEP_CHANNELS, type IdleSiteSleepMinutes } from '../contracts/site-view-preference.js';
import { OWNER_STORE_CHANNELS, type OwnerStoreBridge } from '../contracts/owner-store.js';
import {
  SITE_HISTORY_CHANNEL,
  SITE_PRESENCE_CHANNEL,
  DESKTOP_SITE_CHANNELS,
  type DesktopSiteOpen,
  type DesktopSiteScreen,
  type SitePowerInput,
  SITE_IPC_CHANNELS,
  type CreateSiteInput,
  type RenameSiteInput,
  type OpenSiteSurfaceInput,
  type SiteHistoryCommand,
} from '../contracts/project.js';
import {
  WORKSPACE_CHAT_CHANNELS,
  type WorkspaceChatEventMessage,
  type WorkspaceChatReattachInput,
  type WorkspaceChatStartInput,
} from '../contracts/workspace-chat.js';
import { RUNNER_WORKING_DIRECTORY_CHANNELS } from '../contracts/working-directory.js';
import {
  FIND_IN_PAGE_CHANNELS,
  FIND_RESULT_CHANNEL,
  FIND_TOGGLE_CHANNEL,
  type FindInPageQuery,
  type FindInPageResult,
} from '../contracts/find-in-page.js';
import { ZOOM_COMMAND_CHANNEL, type ZoomDirection } from '../contracts/zoom.js';
import { RUNNER_CHAT_ATTACHMENT_CHANNELS, type SaveChatAttachmentInput } from '../contracts/chat-attachments.js';
import {
  WORKSPACE_CONVERSATION_CHANNELS,
  type RenameConversationInput,
  type SaveConversationMessageInput,
} from '../contracts/workspace-conversations.js';
import type { RunnerSectionId } from '../contracts/sections.js';
import { IMPORT_HANDOFF_CHANNELS, type ImportHandoffRequest } from '../contracts/import-handoff.js';
import { PRODUCT_TELEMETRY_CHANNEL, SHELL_RECOVERY_CHANNEL, type ShellFailurePayload, type ShellTelemetryPayload } from '../contracts/product-telemetry.js';

/**
 * Jini's subscriber drops the raw IPC event and returns a cleanup that removes exactly this
 * listener; the allowlist stays here — only the fixed contract channels below are ever subscribed.
 */
const subscribe = createPreloadSubscriber({
  ipcRenderer: {
    on: ({ channel, handler }) => ipcRenderer.on(channel, handler),
    removeListener: ({ channel, handler }) => ipcRenderer.removeListener(channel, handler),
  },
});

// Separate from the inventory bridge so S4 can adopt the typed API without changing site tools.
const ownerStoreBridge: OwnerStoreBridge = {
  status: (input, _options = {}) => ipcRenderer.invoke(OWNER_STORE_CHANNELS.status, input),
  list: (input, _options = {}) => ipcRenderer.invoke(OWNER_STORE_CHANNELS.list, input),
  put: (input, _options = {}) => ipcRenderer.invoke(OWNER_STORE_CHANNELS.put, input),
  delete: (input, _options = {}) => ipcRenderer.invoke(OWNER_STORE_CHANNELS.delete, input),
  import: (input, _options = {}) => ipcRenderer.invoke(OWNER_STORE_CHANNELS.import, input),
  disconnect: (input, _options = {}) => ipcRenderer.invoke(OWNER_STORE_CHANNELS.disconnect, input),
};
contextBridge.exposeInMainWorld('tovuOwnerStore', Object.freeze(ownerStoreBridge));
// P11 ST-18a.T desktop Storage sheet: three fixed channels, each payload rebuilt from its named fields
// (no generic invoke). DARK — with STORAGE_SHEET_ENABLED off the page gets no `tovuStorageSheet` at all.
if (STORAGE_SHEET_ENABLED) {
  contextBridge.exposeInMainWorld('tovuStorageSheet', Object.freeze(createStorageSheetBridge({ invoke: (channel, payload) => ipcRenderer.invoke(channel, payload) })));
}
contextBridge.exposeInMainWorld('tovuTelemetry', Object.freeze({
  report: ({ payload }: { payload: ShellTelemetryPayload }, _options = {}) => ipcRenderer.send(PRODUCT_TELEMETRY_CHANNEL, payload),
  reportShellFailure: ({ payload }: { payload: ShellFailurePayload }, _options = {}) =>
    ipcRenderer.invoke(SHELL_RECOVERY_CHANNEL, { kind: payload.kind, message: payload.message, stack: payload.stack }),
}));

async function invokeDesktopIo({ channel, args = [] }: { channel: string; args?: unknown[] }, _optional = {}): Promise<unknown> {
  const value: unknown = await ipcRenderer.invoke(channel, ...args);
  return unwrapDesktopIpcReply({ value });
}

const chatStopListeners = new Set<(failure: DesktopIpcFailure) => void>();

async function requestChatStop({ runId }: { runId: string }, _optional = {}): Promise<unknown> {
  const reply: unknown = await ipcRenderer.invoke(WORKSPACE_CHAT_CHANNELS.stop, { runId });
  const failure = readDesktopIpcFailure({ value: reply });
  if (failure?.code === "CHAT_STOP_FAILED") {
    // Stop's promise still rejects at the transport, while the shell notice can outlive the pane.
    for (const listener of chatStopListeners) {
      try { listener(failure); }
      catch (error) {
        console.debug("Could not notify a subscriber that the chat stop failed", describeErrorForLog({ err: error }));
      }
    }
  }
  return reply;
}

contextBridge.exposeInMainWorld(
  'tovuRunner',
  Object.freeze({
    answerSiteToolSurface: (input: { toolName: string; params: Record<string, unknown> }) => invokeDesktopIo({ channel: "workspace:chat:site-surface-answer", args: [{ toolName: input.toolName, params: input.params }] }),
    getAppVersion: () => ipcRenderer.invoke(RUNNER_APP_VERSION_CHANNEL),
    getIdleSiteSleepMinutes: () => ipcRenderer.invoke(IDLE_SITE_SLEEP_CHANNELS.read),
    setIdleSiteSleepMinutes: (minutes: IdleSiteSleepMinutes) => ipcRenderer.invoke(IDLE_SITE_SLEEP_CHANNELS.write, minutes),
    keepSiteRunning: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.keepRunning, args: [{ id }] }),
    reportDesktopSiteScreen: (input: DesktopSiteScreen, _options = {}) => ipcRenderer.invoke(DESKTOP_SITE_CHANNELS.context, input),
    onDesktopOpenSite: ({ listener }: { listener: (input: DesktopSiteOpen) => void }, _options = {}) =>
      subscribe({ channel: DESKTOP_SITE_CHANNELS.open, listener }),
    powerSite: (input: SitePowerInput, _options = {}) => ipcRenderer.invoke(DESKTOP_SITE_CHANNELS.power, input),
    reportOpenSiteTabs: ({ siteIds }: { siteIds: readonly string[] }, _options = {}) => ipcRenderer.invoke(SITE_PRESENCE_CHANNEL, { siteIds }),
    getMaximumLiveSiteViews: () => ipcRenderer.invoke(SITE_VIEW_PREFERENCE_CHANNELS.read),
    setMaximumLiveSiteViews: ({ maximum }: { maximum: number }, _options = {}) => ipcRenderer.invoke(SITE_VIEW_PREFERENCE_CHANNELS.write, maximum),
    onMaximumLiveSiteViewsChanged: ({ listener }: { listener: (maximum: number) => void }, _options = {}) => subscribe({ channel: SITE_VIEW_PREFERENCE_CHANNELS.changed, listener }),
    getResources: (input: ResourcesRequest, _options = {}) => ipcRenderer.invoke(RUNNER_RESOURCES_GET_CHANNEL, input),
    checkForUpdates: () => ipcRenderer.invoke(RUNNER_APP_CHECK_FOR_UPDATES_CHANNEL),
    listAgents: () => invokeDesktopIo({ channel: RUNNER_AGENT_INVENTORY_CHANNELS.list }),
    rescanAgents: () => invokeDesktopIo({ channel: RUNNER_AGENT_INVENTORY_CHANNELS.rescan }),
    daemonOnline: () => ipcRenderer.invoke(RUNNER_AGENT_INVENTORY_CHANNELS.daemonOnline),
    // Keep the catalog failure envelope across the context bridge; Error properties would be lost.
    listSites: () => ipcRenderer.invoke(SITE_IPC_CHANNELS.list),
    rescanSites: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.rescan }),
    listSiteFolders: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.listFolders }),
    saveSiteSettings: (input: import("../contracts/project.js").SiteSettingsPatch) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.saveSettings, args: [input] }),
    setSitesHome: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.setHome }),
    addSiteFolder: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.addFolder }),
    removeSiteFolder: (input: { root: string }) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.removeFolder, args: [input] }),
    /** "Add Tovu Website" — track a folder that ALREADY holds a site. Takes no argument: main owns
     *  the folder dialog, so the renderer never names a filesystem path. Resolves null on cancel;
     *  otherwise returns the record and alreadyTracked flag. Rejects unusable folders with an
     *  actionable message. See `SITE_IPC_CHANNELS.addSite`. */
    addSite: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.addSite }),
    /** The same verb for a folder dropped on the Import page, whose path the drop already gave. */
    addDroppedSite: (input: { folder: string }) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.addSite, args: [input] }),
    /** .tovu.zip or share link to a new site. See `SITE_IPC_CHANNELS.importArchive`. */
    importSiteArchive: (input: import("../contracts/project.js").ImportArchiveInput) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.importArchive, args: [input] }),
    cancelSiteImport: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.cancelImport }),
    planNewDir: (input: { name: string }) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.planNewDir, args: [input] }),
    createSite: (input: CreateSiteInput) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.create, args: [input] }),
    /** The services "+ Create website" can offer a token field for. See `SITE_IPC_CHANNELS.tokenSignInPlugins`. */
    listTokenSignInPlugins: () => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.tokenSignInPlugins }),
    /** Change a site's display name — `config.json`'s `name`. Rejects with an operator-facing
     *  reason when the row is unknown, the folder is no longer a Tovu site, its recorded identity
     *  no longer matches, or the name is empty/blank/over 200 chars after trimming. Surface that
     *  message verbatim. See `SITE_IPC_CHANNELS.rename`. */
    renameSite: (input: RenameSiteInput) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.rename, args: [input] }),
    /** A site's cached preview as a `data:` URL, or `null` when no capture exists yet. Fetched on
     *  demand rather than carried on `SiteRecord` — see that field's own doc. See `SITE_IPC_CHANNELS.preview`. */
    getSitePreview: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.preview, args: [id] }),
    /** A missing card's Locate — main opens the folder picker and points the card at the pick.
     *  Rejects with an operator-facing reason; surface it verbatim. See `SITE_IPC_CHANNELS.locate`. */
    locateSite: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.locate, args: [id] }),
    startSite: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.start, args: [id] }),
    stopSite: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.stop, args: [id] }),
    deleteSite: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: SITE_IPC_CHANNELS.delete, args: [id] }),
    openSiteExternal: (input: OpenSiteSurfaceInput) =>
      invokeDesktopIo({ channel: SITE_IPC_CHANNELS.openExternal, args: [input] }),
    chatStart: (input: WorkspaceChatStartInput) => ipcRenderer.invoke(WORKSPACE_CHAT_CHANNELS.start, input),
    chatReattach: (input: WorkspaceChatReattachInput) => ipcRenderer.invoke(WORKSPACE_CHAT_CHANNELS.reattach, input),
    chatDetach: ({ subscriptionId }: { subscriptionId: string }, _options = {}) => ipcRenderer.invoke(WORKSPACE_CHAT_CHANNELS.detach, { subscriptionId }),
    chatStop: requestChatStop,
    onChatStopFailure: ({ listener }: { listener: (failure: DesktopIpcFailure) => void }, _optional = {}) => {
      chatStopListeners.add(listener);
      return () => { chatStopListeners.delete(listener); };
    },
    chatStatus: ({ runId }: { runId: string }, _options = {}) => ipcRenderer.invoke(WORKSPACE_CHAT_CHANNELS.status, { runId }),
    onChatEvent: ({ listener }: { listener: (message: WorkspaceChatEventMessage) => void }, _options = {}) =>
      subscribe({ channel: WORKSPACE_CHAT_CHANNELS.event, listener }),
    onNavigate: ({ listener }: { listener: (section: RunnerSectionId) => void }, _options = {}) =>
      subscribe({ channel: WORKSPACE_CHAT_CHANNELS.navigate, listener }),
    /** The web admin's "Open Import in Tovu": open the Import tab, address untrusted. See `contracts/import-handoff.ts`. */
    onOpenImport: ({ listener }: { listener: (request: ImportHandoffRequest) => void }, _options = {}) =>
      subscribe({ channel: IMPORT_HANDOFF_CHANNELS.open, listener }),
    /** The app menu's History > Back / Forward. Only the visible project tab subscribes. */
    watchSitePreview: createSiteThemePreviewBridge({ invoke: ({ channel, input }, _options = {}) => ipcRenderer.invoke(channel, input), subscribe }),
    onSiteHistory: ({ listener }: { listener: (command: SiteHistoryCommand) => void }, _options = {}) =>
      subscribe({ channel: SITE_HISTORY_CHANNEL, listener }),
    /** The app menu's Find (Cmd+F). Carries no payload — see `use-find-in-page.hooks.ts`. */
    onFindToggle: ({ listener }: { listener: () => void }, _options = {}) => subscribe<undefined>({ channel: FIND_TOGGLE_CHANNEL, listener }),
    /** Runs a `webContents.findInPage` on the SITES HOME WINDOW'S OWN top-level page — used only
     *  when no project tab's `<webview>` is the visible surface. See `find-in-page-ipc.ts`. */
    findInPage: (query: FindInPageQuery) => ipcRenderer.invoke(FIND_IN_PAGE_CHANNELS.find, query),
    stopFindInPage: () => ipcRenderer.invoke(FIND_IN_PAGE_CHANNELS.stop),
    /** One `found-in-page` result for the top-level target above. */
    onFindResult: ({ listener }: { listener: (result: FindInPageResult) => void }, _options = {}) => subscribe({ channel: FIND_RESULT_CHANNEL, listener }),
    /** The app menu's Zoom In / Zoom Out / Actual Size (Cmd+Plus / Cmd+- / Cmd+0). Carries the
     *  direction. See `use-zoom.hooks.ts`. */
    onZoomCommand: ({ listener }: { listener: (direction: ZoomDirection) => void }, _options = {}) => subscribe({ channel: ZOOM_COMMAND_CHANNEL, listener }),
    /**
     * The SITES HOME WINDOW'S OWN top-level page's zoom — used only when no project tab's
     * `<webview>` is the visible surface, which zooms itself directly instead (`WebviewTag`'s own
     * `getZoomLevel`/`setZoomLevel`). Synchronous and in-process, like `getPathForFile` above:
     * `webFrame` is this renderer's OWN frame, so there is nothing for main to do here — no
     * `ipcRenderer.invoke` round trip, unlike `findInPage`'s top-level target (which needs
     * `webContents`, main-process-only). Zoom level 0 is 100%; see Electron's own `webFrame` doc.
     */
    getZoomLevel: () => webFrame.getZoomLevel(),
    setZoomLevel: ({ level }: { level: number }, _options = {}) => webFrame.setZoomLevel(level),
    // Synchronous and in-process, deliberately not an `ipcRenderer.invoke` round trip: `webUtils`
    // only exists in the preload's Node-capable context, not the isolated page, so this function IS
    // the bridge rather than a proxy for one. Electron's contextBridge structured-clones `File`
    // arguments across the isolation boundary specifically to make this call possible.
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    pickWorkingDirectory: (_required: Record<string, never>, { currentDirectory }: { currentDirectory?: string } = {}) =>
      invokeDesktopIo({ channel: RUNNER_WORKING_DIRECTORY_CHANNELS.pick, args: [currentDirectory] }),
    workingDirectoryExists: ({ directory }: { directory: string }, _options = {}) =>
      invokeDesktopIo({ channel: RUNNER_WORKING_DIRECTORY_CHANNELS.exists, args: [directory] }),
    normalizeWorkingDirectory: ({ directory }: { directory: string }, _options = {}) =>
      invokeDesktopIo({ channel: RUNNER_WORKING_DIRECTORY_CHANNELS.normalize, args: [directory] }),
    saveChatAttachment: (input: SaveChatAttachmentInput) =>
      ipcRenderer.invoke(RUNNER_CHAT_ATTACHMENT_CHANNELS.save, input),
    listConversations: () => invokeDesktopIo({ channel: WORKSPACE_CONVERSATION_CHANNELS.list }),
    createConversation: () => invokeDesktopIo({ channel: WORKSPACE_CONVERSATION_CHANNELS.create }),
    renameConversation: (input: RenameConversationInput) =>
      invokeDesktopIo({ channel: WORKSPACE_CONVERSATION_CHANNELS.rename, args: [input] }),
    deleteConversation: ({ id }: { id: string }, _options = {}) => invokeDesktopIo({ channel: WORKSPACE_CONVERSATION_CHANNELS.delete, args: [{ id }] }),
    loadConversationMessages: ({ conversationId }: { conversationId: string }, _options = {}) =>
      invokeDesktopIo({ channel: WORKSPACE_CONVERSATION_CHANNELS.loadMessages, args: [{ conversationId }] }),
    saveConversationMessage: (input: SaveConversationMessageInput) =>
      invokeDesktopIo({ channel: WORKSPACE_CONVERSATION_CHANNELS.saveMessage, args: [input] }),
  }),
);

/** Bind Jini's speech bridge to Tovu's IPC channel namespace. */
const speech = createSpeechBridge({
  channelNamespace: 'tovu:speech',
  ipcRenderer: { invoke: ({ channel }, { args = [] } = {}) => ipcRenderer.invoke(channel, ...args) },
});
contextBridge.exposeInMainWorld(
  'tovuVoice',
  Object.freeze({
    isAvailable: () => speech.isAvailable(),
    transcribe: ({ samples, sampleRate }: { samples: Float32Array | readonly number[]; sampleRate: number }, _options = {}) =>
      speech.transcribe({ samples, sampleRate }),
  }),
);
