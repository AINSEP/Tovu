import type { DesktopIpcFailure } from "./desktop-ipc-failure.js";

/**
 * Browser-safe project-registry contract shared by the Electron main process and
 * renderer. Mirrors runtime-inventory.ts's shape: types + IPC channel constants only,
 * no logic. DTOs here are deliberately redacted — no vendor DB credential or
 * connection-string field ever crosses this boundary in either direction.
 */
export const PROJECT_NOT_OPEN_MESSAGE = 'That project is not open. Open it first, then try again.';

export type SiteLifecycleStatus =
  | 'provisioning'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'sleeping'
  | 'failed'
  | 'blocked';

type SiteDesiredState = 'running' | 'stopped';

export type DatabaseProviderKind = 'sqlite' | 'supabase' | 'custom';

interface SiteDatabaseSummary {
  kind: DatabaseProviderKind;
  /** Custom-provider display name (e.g. "Neon"). Absent for sqlite/supabase. */
  label?: string;
}

export interface SiteRecord {
  id: string;
  slug: string;
  displayName: string;
  installDir: string;
  port: number;
  runningApp?: string;
  externalUrl?: string;
  /**
   * Set only when another process serves this site AND main can stop it: `npm-run-dev` when that
   * process is `npm run dev`'s `dev.mjs`, else `other`. The card shows Stop, behind a confirm whose
   * copy depends on it; absent, an externally served card has no Stop. See `external-site-stop.ts`.
   */
  externalLauncher?: 'npm-run-dev' | 'other';
  /**
   * This project's own Electron session-partition string (`desktop-auth.ts`'s `sitePartition`,
   * keyed off `installDir`). The embedded-tab renderer (`App.tsx`'s `SiteWorkspace`) sets this
   * as its `<webview partition>` so the guest's cookie jar is the exact one main seeded with a
   * signed-in session — see that function's own header, property 2, on why one jar per site is a
   * correctness requirement (cookies ignore port) and not a hardening nicety.
   */
  partition: string;
  templateId: string;
  templateVersion: string | null;
  database: SiteDatabaseSummary;
  desiredState: SiteDesiredState;
  status: SiteLifecycleStatus;
  /** Human-readable detail for the current status (e.g. a failure reason). Never a secret. */
  statusDetail: string | null;
  /**
   * What `SITE_IPC_CHANNELS.delete` will actually DO to this project's folder: `true` erases
   * the install directory, `false` only drops the row and leaves every byte where it is.
   *
   * Main decides it (`project-delete-guard.ts`) and sends the ANSWER, never the inputs, so the
   * renderer cannot re-derive the rule and drift from the one main enforces. The renderer's only job
   * is to say which of the two a click will do — see `SiteGrid.hooks.ts`'s `deleteActionCopy`.
   */
  deleteErasesFiles: boolean;
  /**
   * A version token for this site's cached preview image — its capture's mtime, or `null` when no
   * capture exists yet. NEVER the image itself.
   *
   * This record is polled every 4s (`useSitesPolling`) because sites crash and finish booting with
   * no user action, so a byte payload here would re-serialize every open card's screenshot across
   * IPC 15 times a minute for images that have not changed — at 50 sites, roughly 1.25 MB per poll,
   * forever. A POLLED RECORD CARRIES REFERENCES, NOT PAYLOADS: the renderer fetches the actual
   * `data:` URL on demand (`SITE_IPC_CHANNELS.preview`) only when this number CHANGES, not when it
   * increases — a restored backup or a clock-skewed capture can move an mtime backward as easily as
   * forward, and a "did it grow" check would silently ignore that case. See `site-preview-store.ts`.
   */
  previewVersion: number | null;
  /**
   * The project's folder is not on disk any more — renamed, moved or deleted — and main could not
   * find where it went (`tracked-site-relocation.ts` heals every rename it CAN prove before this is ever
   * sent). The card says so and offers Locate (`SITE_IPC_CHANNELS.locate`) and Remove instead of
   * Start, which could only fail.
   */
  folderMissing: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSiteDatabaseInput {
  kind: DatabaseProviderKind;
  /** Custom-provider display name. Required (and meaningful) only when kind === 'custom'. */
  label?: string;
  /** Connection string or API endpoint. Required when kind is 'supabase' or 'custom'. */
  endpoint?: string;
  /** Vendor credential/API key. Optional even for hosted providers. Never persisted in plain form. */
  credential?: string;
}

export interface CreateSiteInput {
  displayName: string;
  /** Creation-only input; never persisted in a SiteRecord or sent back to the renderer. */
  adminPassword?: string;
  database: CreateSiteDatabaseInput;
  /**
   * Optional "Connect services" access tokens, `{ [pluginId]: token }` (2026-09-29). Main hands them
   * to `tovu init` on stdin, which checks each BEFORE creating the site (a rejected token creates
   * nothing) and applies them when the site first starts. Omitted or `{}` = the create is unchanged.
   */
  agentPluginTokens?: Record<string, string>;
}

/** `createSite`'s answer: the new record, plus what happened to any tokens given with it. */
/** See `SITE_IPC_CHANNELS.importArchive`. */
export type ImportArchiveInput = { file: string } | { url: string } | { pick: true };
export interface ImportedSiteRecord extends SiteRecord {
  /** The importer's notices: what was kept off or left out. Plain sentences, safe to show. */
  warnings: readonly string[];
}

export interface CreatedSiteRecord extends SiteRecord {
  /** `saved`: applied when the site first starts. `failed`: the site was made but the tokens could
   *  not be stored; connect from the site's assistant instead. Absent when no token was given. */
  agentPluginTokens?: { status: 'saved' | 'failed'; pluginIds: string[] };
}

/** Which of a project's two web surfaces a workspace is showing: its admin, or its public site. */
export type SiteSurface = 'admin' | 'site';

export interface OpenSiteSurfaceInput {
  siteId: string;
  view: SiteSurface;
}

/**
 * A site's new display name. `id` is the record's own id (its install dir), never a path the
 * renderer composed — same discipline every other channel here follows.
 *
 * `name` is the RAW operator input, untrimmed: main trims and validates it against the same
 * 1..200-chars-after-trim rule `tovu serve` re-applies at every boot
 * (`platform/site-dir/read-site-dir.ts`'s `validateConfig`). The renderer checks it too, so a
 * disabled Save is the first line — but a renderer's check is a courtesy, never the guarantee,
 * and this one has teeth: a name that fails that rule makes the site refuse to BOOT next time,
 * long after the dialog is gone.
 */
export interface RenameSiteInput {
  id: string;
  name: string;
}

/** Built-in/creation folders plus removable user-added folders, read fresh on every Rescan. */
export interface SiteFolders {
  roots: string[];
  extraRoots: string[];
  home?: string;
  databases?: "inSite" | "appData";
  configPath?: string;
  warning?: { provider: string; message: string; localHome: string } | null;
  overrides?: { sitesHome: boolean; siteRoots: boolean };
}

/** Renderer may choose placement; filesystem paths come only from main-owned native pickers. */
export type SiteSettingsPatch = { databases: "inSite" | "appData" };

export const SITE_IPC_CHANNELS = Object.freeze({
  list: 'runner:sites:list',
  create: 'runner:sites:create',
  /** Read-only destination preview; Create recomputes it before initialization. */
  planNewDir: 'runner:sites:plan-new-dir',
  /**
   * A project tab's own answer to "not running yet": ensure the site's `tovu serve` is up
   * (spawning it, or reusing it if another tab already has it open), then return its fresh
   * `SiteRecord`. Real (`project-ipc.ts`'s `handleStart`/`openSiteServer`) — not a stub — as
   * of the embedded-tab model; nothing here creates a `BrowserWindow`.
   */
  start: 'runner:sites:start',
  /**
   * Look for Tovu sites on disk that this shell is not tracking, adopt the ones the operator has
   * no stored answer about, and return the refreshed list. Real (`project-ipc.ts`'s
   * `rescanSites`); `main.ts` runs the same pass once at boot.
   *
   * A project the operator REMOVED is never brought back by this, however many times it is
   * pressed — see `adoptDiscoveredSites` in `tracked-sites.ts`. Their way back is the
   * folder dialog, which is them asking explicitly.
   */
  rescan: 'runner:sites:rescan',
  /** Discovery settings only. Add opens a native picker; remove never deletes sites or cards. */
  listFolders: 'runner:sites:folders:list',
  addFolder: 'runner:sites:folders:add',
  removeFolder: 'runner:sites:folders:remove',
  setHome: 'runner:sites:home:set',
  saveSettings: 'runner:sites:settings:save',
  /**
   * "Add Tovu Website" — the operator picks ONE folder that already holds a Tovu site, and it
   * becomes a tracked row. Real (`project-ipc.ts`'s `handleAddSite` over
   * `add-site-pointer.ts`'s `addSitePointer`).
   *
   * **Pointer semantics, and the whole reason this is not `create`.** The folder is never moved,
   * copied, renamed, or written to, and no site is ever created: a folder that is empty, is
   * half-initialized, or holds unrelated files is REFUSED with the reason. `create` is the
   * opposite deal — it takes an empty folder and runs `tovu init` into it — so the two cannot be
   * one channel, however similar the dialog looks.
   *
   * With no argument main owns the existing-folder dialog. A folder dropped on the Import page
   * arrives as `{ folder }`, the one path the renderer names, read off the drop itself.
   *
   * @returns the new `SiteRecord`, so the grid can render the card without a second `list`
   *   round trip.
   * @throws when the operator cancels the dialog, or when the folder is not already a complete
   *   Tovu site — the message is operator-facing and names the fix, so a renderer must surface it
   *   verbatim rather than paraphrasing it.
   */
  addSite: 'runner:sites:add-site',
  /**
   * The Import page's archive sources: `{ file }` (a dropped .tovu.zip), `{ url }` (a share link) or
   * `{ pick: true }` (main's file dialog). Makes a NEW site through `tovu import-local`; a refused
   * archive rejects with the importer's own sentence and leaves nothing behind.
   *
   * @returns the new `SiteRecord` plus the importer's notices, or `null` when the dialog or the import was cancelled.
   */
  importArchive: 'runner:sites:import-archive',
  /** Stops a running `importArchive`; a child that has already finished still returns its site. */
  cancelImport: 'runner:sites:cancel-import',
  /**
   * Change a site's display name — `config.json`'s `name`, which is where `readSiteName`
   * (`main.ts`) gets every card's `displayName`. Real (`project-ipc.ts`'s `handleRename`).
   *
   * **Why this writes a file that `repairSite` refuses to overwrite.** `repairSite`
   * (`apps/website/src/platform/site-dir/repair-site.ts`) writes `config.json` too, and refuses
   * outright when either marker file already exists. That refusal protects the OTHER marker:
   * `.site-meta.json` carries `{schemaVersion, schemaTag}`, which `tovu serve` compares against
   * its bundled migration identity before the database is ever opened, so a wrong stamp makes
   * `serve` silently skip a migration the database still needs. `config.json` is inside that
   * refusal only because `repairSite` writes the PAIR as one commit marker. A rename touches one
   * string in `config.json`, never `.site-meta.json`, and so cannot cause that harm at all — a
   * different operation, not a way around the invariant. It carries its own guard instead; see
   * `handleRename`.
   *
   * @returns the refreshed `SiteRecord`, so the card can re-render without a second `list`.
   * @throws when the row is unknown, the directory is no longer a Tovu site, the recorded identity
   *   no longer matches, or the name is empty/blank/over 200 chars after trimming. Every message
   *   is operator-facing.
   */
  rename: 'runner:sites:rename',
  /**
   * Take one site's `tovu serve` down — the site card's own Stop, and the only way to stop a single
   * site from inside the app. Real (`project-ipc.ts`'s `handleStop`).
   *
   * **A drain, not a kill**: SIGTERM to the child so `serve.ts` runs its own shutdown (finish
   * in-flight requests, stop the agent daemon, close the sqlite handle), with a SIGKILL of the
   * process group only as the 5 s escalation. The same `server.stop()` `before-quit` and `delete`
   * already call.
   *
   * @returns the refreshed `SiteRecord` — `stopped`, with `port: 0`. A site's port is reassigned on
   *   every start, so nothing may keep the one it had; see `handleStart`.
   * @throws when the row is unknown. Stopping a site that is already stopped is NOT an error: the
   *   renderer polls on an interval, so a card can be a click behind main's truth.
   */
  stop: 'runner:sites:stop',
  keepRunning: 'runner:sites:keep-running',
  /** Irreversible: stops the process, removes the install dir, drops the row. Returns nothing. */
  delete: 'runner:sites:delete',
  /**
   * Opens one of a project's surfaces in the operator's default browser. Carries an id and a
   * view, never a url: main builds the url from the registry row, so the renderer has no way to
   * name a destination and main has nothing to validate on arrival.
   */
  openExternal: 'runner:sites:open-external',
  /**
   * A site's cached preview as a `data:` URL — the on-demand fetch `SiteRecord.previewVersion`
   * exists to trigger. Carries an id, never a path: main derives the cache file from the tracked
   * row's own directory (`site-preview-store.ts`'s digest), so the renderer names nothing on disk.
   *
   * @returns the URL, or `null` when no capture exists yet — the ordinary state for a site that has
   *   never been opened, not an error to surface.
   */
  preview: 'runner:sites:preview',
  /**
   * A missing card's Locate (`SiteRecord.folderMissing`): main opens a folder picker, checks the
   * pick is a complete Tovu site, and points the card at it. Carries the record's id, never a path.
   * Real (`project-ipc.ts`'s `handleLocate`).
   *
   * @returns the record at its new folder — a DIFFERENT id, since a record's id is its folder.
   * @throws when the dialog is cancelled or the folder is not a complete Tovu site; the message is
   *   operator-facing, so surface it verbatim.
   */
  locate: 'runner:sites:locate',
  /**
   * The services "+ Create website" can offer an optional access-token field for
   * (`TokenSignInPlugin`[], from `tovu agent-plugins token-sign-in`). Never rejects: a failure
   * is an empty list, and the form then offers no services.
   */
  tokenSignInPlugins: 'runner:sites:token-sign-in-plugins',
} as const);

/** Replace this shell sender's complete open-tab list, including hidden and unloaded tabs. */
export const SITE_PRESENCE_CHANNEL = 'runner:sites:presence';

/** One step through a project tab's own history. */
export type SiteHistoryCommand = 'back' | 'forward';

/**
 * push (main → renderer): the app menu's History > Back or Forward (Cmd+[ / Cmd+]), carrying a
 * {@link SiteHistoryCommand}. Main does not know which tab is on screen; the visible project tab is
 * the only subscriber. A push, not an `invoke` target, so it has no handler or stub. Bound in
 * `main/boot/boot-sequence.ts`.
 */
export const SITE_HISTORY_CHANNEL = 'runner:sites:history';

/** Theme notifications carry a site identity, never an authenticated URL or credential. */
export interface SiteThemePreviewRefresh { siteDir: string; revision: string; path?: string }
export const SITE_THEME_PREVIEW_CHANNELS = {
  watch: 'runner:sites:theme-preview:watch',
  unwatch: 'runner:sites:theme-preview:unwatch',
  event: 'runner:sites:theme-preview:event',
} as const;

export const DESKTOP_SITE_CHANNELS = {
  open: "runner:sites:open-tab",
  context: "runner:sites:screen-context",
  power: "runner:sites:power",
} as const;

export type SitePowerAction = "start" | "stop" | "restart";
export interface SitePowerInput {
  id: string;
  action: SitePowerAction;
  expectedState?: SiteLifecycleStatus;
  operationId?: string;
  confirmedExternalUrl?: string;
}
export interface SitePowerReceipt {
  operationId: string;
  action: SitePowerAction;
  outcome: "pending" | "completed" | "failed";
  observedState?: SiteLifecycleStatus;
  guidance?: string;
}
export interface DesktopSiteScreen {
  id: string | null;
  surface: string;
}

export type SitePowerReply = SiteRecord | DesktopIpcFailure | { kind: "site-power-refusal"; guidance: string };
export interface DesktopSiteOpen { id: string; view?: SiteSurface }
export interface SiteSurfaceRequest { view: SiteSurface }
