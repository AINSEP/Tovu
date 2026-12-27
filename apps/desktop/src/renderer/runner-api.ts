import type { DesktopSiteOpen, DesktopSiteScreen, SitePowerInput, SitePowerReply } from "../contracts/project.js";
import type { DesktopIpcFailure } from "../contracts/desktop-ipc-failure.js";
import type { TokenSignInPlugin } from "@jini-ai/agent-plugins/connect";
import type { ChatMessage } from '@jini-ai/chat/core';
import type { AgentInventorySummary } from '@jini-ai/core/contracts/agents/inventory';
import type {
  SiteRecord,
  SiteFolders,
  CreateSiteInput,
  CreatedSiteRecord,
  ImportArchiveInput,
  ImportedSiteRecord,
  OpenSiteSurfaceInput,
  RenameSiteInput,
  SiteHistoryCommand,
  SiteThemePreviewRefresh,
} from '../contracts/project.js';
import type {
  WorkspaceChatEventMessage,
  WorkspaceChatReattachInput,
  WorkspaceChatRunSnapshot,
  WorkspaceChatStartInput,
  WorkspaceChatStartResult,
} from '../contracts/workspace-chat.js';
import type { RunnerSectionId } from '../contracts/sections.js';
import type { SaveChatAttachmentInput, SaveChatAttachmentResult } from '../contracts/chat-attachments.js';
import type {
  RenameConversationInput,
  WorkspaceConversationSummary,
  SaveConversationMessageInput,
} from '../contracts/workspace-conversations.js';
import type { FindInPageQuery, FindInPageResult } from '../contracts/find-in-page.js';
import type { ZoomDirection } from '../contracts/zoom.js';
import type { AppVersionBridge, UpdateCheckBridge } from '@jini-ai/desktop-host/app-version';
import type { ResourcesRequest, ResourcesSnapshot } from '../contracts/resources.js';
import type { OwnerStoreBridge } from '../contracts/owner-store.js';
import type { ImportHandoffRequest } from '../contracts/import-handoff.js';

export interface RunnerInventoryBridge {
  answerSiteToolSurface?: (input: { toolName: string; params: Record<string, unknown> }) => Promise<unknown>;
  /** Optional for stale preloads. Poll only while visible; use reply.pollIntervalMs, never subscribe.
   * Join sites by SiteRecord.id, label RSS “about”, and keep Stop on stopSite({ id }). */
  getResources?: (input: ResourcesRequest, options?: {}) => Promise<ResourcesSnapshot>;
  /** Optional for a stale preload; the current bridge resolves Electron's app.getVersion(). */
  getAppVersion?: AppVersionBridge['getAppVersion'];
  /** Optional for a stale preload; the Settings menu hides "Check for updates…" without it. */
  checkForUpdates?: UpdateCheckBridge['checkForUpdates'];
  /** Settings "Loaded sites": how many tabs keep a running guest. Optional for an older
   *  preload, which leaves the renderer on its default of 1 (`use-live-views.hooks.ts`). */
  getMaximumLiveSiteViews?: () => Promise<number>;
  /** Unused site-server timeout; zero means Off. Optional for older preloads. */
  getIdleSiteSleepMinutes?: () => Promise<import('../contracts/site-view-preference.js').IdleSiteSleepMinutes>;
  setIdleSiteSleepMinutes?: (minutes: import('../contracts/site-view-preference.js').IdleSiteSleepMinutes) => Promise<import('../contracts/site-view-preference.js').IdleSiteSleepMinutes>;
  /** Complete open-tab list, including hidden tabs whose guest has been released. */
  reportDesktopSiteScreen?: (required: DesktopSiteScreen, optional?: {}) => Promise<void>;
  onDesktopOpenSite?: (required: { listener: (input: DesktopSiteOpen) => void }, optional?: {}) => () => void;
  powerSite?: (required: SitePowerInput, optional?: {}) => Promise<SitePowerReply>;
  reportOpenSiteTabs?: (input: { siteIds: readonly string[] }, options?: {}) => Promise<void>;
  /** The gear menu's Loaded sites stepper saves here; main clamps to 1–5, answers with the saved
   *  value and pushes it through `onMaximumLiveSiteViewsChanged`. Absent → no stepper row. */
  setMaximumLiveSiteViews?: (required: { maximum: number }, options?: {}) => Promise<number>;
  /** Fires when the operator picks another limit (native menu or stepper); returns its teardown. */
  onMaximumLiveSiteViewsChanged?: (required: { listener: (maximum: number) => void }, options?: {}) => () => void;
  listAgents: () => Promise<readonly AgentInventorySummary[]>;
  rescanAgents: () => Promise<readonly AgentInventorySummary[]>;
  daemonOnline: () => Promise<boolean>;
  listSites: () => Promise<readonly SiteRecord[] | DesktopIpcFailure>;
  /** Adopts any untracked Tovu site found on disk and returns the refreshed list. Never resurrects
   *  a project the operator removed — see `SITE_IPC_CHANNELS.rescan`. */
  rescanSites: () => Promise<readonly SiteRecord[]>;
  /** Native picker and persisted discovery settings; optional for older preloads. */
  listSiteFolders?: () => Promise<SiteFolders>;
  saveSiteSettings?: (input: import("../contracts/project.js").SiteSettingsPatch) => Promise<SiteFolders>;
  setSitesHome?: () => Promise<SiteFolders | null>;
  addSiteFolder?: () => Promise<SiteFolders | null>;
  removeSiteFolder?: (input: { root: string }) => Promise<SiteFolders>;
  /** "Add Tovu Website" — tracks a folder that ALREADY holds a site. Takes no argument: main owns
   *  the folder picker. The folder is only pointed at — never moved, copied, or written to, and no
   *  site is ever created — so an empty, half-initialized, or unrelated folder REJECTS with an
   *  operator-facing reason that names the fix. Surface that message verbatim; see
   *  `use-add-site.hooks.ts`. */
  addSite: () => Promise<(SiteRecord & { alreadyTracked?: boolean }) | null>;
  /** The same verb for a dropped folder. Optional for an older preload. */
  addDroppedSite?: (input: { folder: string }) => Promise<(SiteRecord & { alreadyTracked?: boolean }) | null>;
  /** .tovu.zip or share link to a new site; `null` when the dialog or the import was cancelled. Optional for an older preload. */
  importSiteArchive?: (input: ImportArchiveInput) => Promise<ImportedSiteRecord | null>;
  /** Stops a running archive import; its `importSiteArchive` call then resolves `null`. Optional for an older preload. */
  cancelSiteImport?: () => Promise<void>;
  /** Read-only new-site destination, with the user home for display shortening. */
  planNewDir?: (input: { name: string }) => Promise<{ path: string; homeDir: string }>;
  createSite: (input: CreateSiteInput) => Promise<CreatedSiteRecord | null>;
  /** Services the create form may offer. The form can continue without the optional fields. */
  listTokenSignInPlugins?: () => Promise<readonly TokenSignInPlugin[]>;
  /** Changes a site's display name (`config.json`'s `name`) and resolves the refreshed record.
   *  Rejects with an operator-facing reason — surface it verbatim; see `apps/desktop/src/renderer/use-site-rename.hooks.ts`. */
  renameSite: (input: RenameSiteInput) => Promise<SiteRecord>;
  /** One site's cached preview image as a `data:` URL, or `null` when no capture exists yet — the
   *  ordinary state for a site that has never been opened. Fetch again only when
   *  `SiteRecord.previewVersion` CHANGES; see that field's own doc and `use-site-preview.hooks.ts`. */
  getSitePreview: (required: { id: string }, options?: {}) => Promise<string | null>;
  /** A missing card's Locate: main opens a folder picker and resolves the record at the picked
   *  folder — a new id, since a record's id is its folder. Rejects with an operator-facing reason;
   *  surface it verbatim. See `SITE_IPC_CHANNELS.locate`. */
  locateSite: (required: { id: string }, options?: {}) => Promise<SiteRecord>;
  /** Keep this site awake after its tab closes until Stop, manual Start, deletion or app exit. */
  keepSiteRunning?: (input: { id: string }, options?: {}) => Promise<void>;
  startSite: (required: { id: string }, options?: {}) => Promise<SiteRecord>;
  stopSite: (required: { id: string }, options?: {}) => Promise<SiteRecord>;
  /** Irreversible. Resolves with nothing — the project it names no longer exists. */
  deleteSite: (required: { id: string }, options?: {}) => Promise<void>;
  /** Hands one of a project's surfaces to the default browser. Main derives the url from the id. */
  openSiteExternal: (input: OpenSiteSurfaceInput) => Promise<void>;
  chatStart: (input: WorkspaceChatStartInput) => Promise<WorkspaceChatStartResult | DesktopIpcFailure>;
  chatReattach: (input: WorkspaceChatReattachInput) => Promise<void | DesktopIpcFailure>;
  chatDetach: (required: { subscriptionId: string }, options?: {}) => Promise<void>;
  chatStop: (required: { runId: string }, options?: {}) => Promise<void | DesktopIpcFailure>;
  onChatStopFailure?: (required: { listener: (failure: DesktopIpcFailure) => void }, optional?: {}) => () => void;
  chatStatus: (required: { runId: string }, options?: {}) => Promise<WorkspaceChatRunSnapshot | null | DesktopIpcFailure>;
  /** Writes one dropped/picked file's bytes into Runner's staging directory; resolves its absolute path. */
  saveChatAttachment: (input: SaveChatAttachmentInput) => Promise<SaveChatAttachmentResult>;
  /** The fleet chat's persisted conversation threads. Most-recently-active first. */
  listConversations: () => Promise<readonly WorkspaceConversationSummary[]>;
  createConversation: () => Promise<WorkspaceConversationSummary>;
  renameConversation: (input: RenameConversationInput) => Promise<void>;
  /** Irreversible: drops the conversation row and every message in it. */
  deleteConversation: (required: { id: string }, options?: {}) => Promise<void>;
  loadConversationMessages: (required: { conversationId: string }, options?: {}) => Promise<ChatMessage[]>;
  /** Upserts one message by id into a conversation's persisted transcript. */
  saveConversationMessage: (input: SaveConversationMessageInput) => Promise<void>;
  /** Registers a run-event listener; returns its teardown. Every subscription multiplexes over this one channel. */
  onChatEvent: (required: { listener: (message: WorkspaceChatEventMessage) => void }, options?: {}) => () => void;
  /** Fires when the `desktop.navigate` tool moves the top nav. */
  onNavigate: (required: { listener: (section: RunnerSectionId) => void }, options?: {}) => () => void;
  /** Fires when the web admin's "Open Import in Tovu" asks for the Import tab; the address is untrusted. */
  onOpenImport: (required: { listener: (request: ImportHandoffRequest) => void }, options?: {}) => () => void;
  /** Fires on the app menu's History > Back / Forward (Cmd+[ / Cmd+]); returns its teardown. */
  /** Owns this tab's main-process theme feed claim until cleanup (also for hidden public tabs). */
  watchSitePreview?: (required: { siteDir: string; listener: (frame: SiteThemePreviewRefresh) => void; onFailure?: (failure: DesktopIpcFailure) => void }) => () => void;
  onSiteHistory: (required: { listener: (command: SiteHistoryCommand) => void }, options?: {}) => () => void;
  /** Fires on the app menu's Find (Cmd+F); returns its teardown. See `use-find-in-page.hooks.ts`. */
  onFindToggle: (required: { listener: () => void }, options?: {}) => () => void;
  /** Runs a `webContents.findInPage` on the SITES HOME WINDOW'S OWN top-level page — used only when
   *  no project tab's `<webview>` is the visible surface, which calls its own `findInPage` directly
   *  instead. See `contracts/find-in-page.ts`'s header for the full split. */
  findInPage: (query: FindInPageQuery) => Promise<void>;
  stopFindInPage: () => Promise<void>;
  /** One `found-in-page` result for the top-level target above; returns its teardown. */
  onFindResult: (required: { listener: (result: FindInPageResult) => void }, options?: {}) => () => void;
  /** Fires on the app menu's Zoom In / Zoom Out / Actual Size (Cmd+Plus / Cmd+- / Cmd+0); returns
   *  its teardown. See `use-zoom.hooks.ts`. */
  onZoomCommand: (required: { listener: (direction: ZoomDirection) => void }, options?: {}) => () => void;
  /** The sites home window's OWN top-level page's zoom level (0 = 100%) — used only when no project
   *  tab's `<webview>` is the visible surface, which zooms itself directly instead. Synchronous,
   *  like `getPathForFile`: see the preload's own doc on why this needs no IPC round trip. */
  getZoomLevel: () => number;
  setZoomLevel: (required: { level: number }, options?: {}) => void;
  /**
   * Resolves a `File`'s absolute OS path. Runs in the preload, not over IPC — see the bridge
   * implementation. Returns `''` for a `File` that did not come directly off a drop/dialog event
   * (e.g. one synthesized by `@jini-ai/ui`'s folder-expansion via the `FileSystemEntry` API), which
   * is exactly why folder-drop recovery reads `dataTransfer.files` before that expansion runs.
   */
  getPathForFile: (file: File) => string;
  /** Native folder dialog. Resolves `null` when the operator cancels. Also records the pick as recent. */
  pickWorkingDirectory: (required: Record<string, never>, options?: { currentDirectory?: string }) => Promise<string | null>;
  workingDirectoryExists: (required: { directory: string }, options?: {}) => Promise<boolean>;
  normalizeWorkingDirectory: (required: { directory: string }, options?: {}) => Promise<string | null>;
}

declare global {
  interface Window {
    tovuRunner?: RunnerInventoryBridge;
    tovuOwnerStore?: OwnerStoreBridge;
  }
}

// Node-side preload tests import the bridge type, so keep the renderer global declaration local.
declare const window: Window;

export function runnerInventoryBridge(): RunnerInventoryBridge | undefined {
  return window.tovuRunner;
}

/**
 * The desktop-bridge lookup every bridge-reading hook below takes as an optional port, defaulted to
 * `runnerInventoryBridge` (`window.tovuRunner`). A LOOKUP rather than the bridge itself so each hook
 * still reads the bridge exactly when it did before — inside the effect, the callback, or the
 * once-per-lifetime memo — and a test hands in a fake without touching `window`. Each hook narrows
 * it to the slice of the bridge it actually calls.
 *
 * Lives beside `runnerInventoryBridge`, its default, rather than in a module of its own: a
 * type-only module emits no JavaScript, so no test can ever load it and the coverage gate would
 * report it as an unmeasured file forever.
 */
export type BridgeLookup<K extends keyof RunnerInventoryBridge> = () => Pick<RunnerInventoryBridge, K> | undefined;

/** Optional on older preloads; owner-store persistence and file dialogs remain in main.
 * @example ownerStoreBridge({}, {})?.list({}, {})
 */
export function ownerStoreBridge(_input = {}, _options = {}): OwnerStoreBridge | undefined {
  return window.tovuOwnerStore;
}
