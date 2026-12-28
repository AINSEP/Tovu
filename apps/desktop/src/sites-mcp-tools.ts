import { LOCAL_PREFERENCE_TITLES, readLocalPreference, writeLocalPreference, type LocalPreference } from "./desktop-local-preferences.ts";
/**
 * @file The tool table the desktop shell publishes to the assistant, and the handlers behind it.
 *
 * This is the SEAM, not one tool. `desktop-mcp-http.ts` is a transport and knows nothing about what any
 * tool does; everything shell-owned that the assistant should be able to reach is one row in
 * {@link SITES_MCP_TOOLS}. Adding the second, fifth or twentieth tool is adding a row, and the
 * transport, the trust declaration, the registration row and the tests all keep working unchanged.
 *
 * ## Every tool addresses a site EXPLICITLY
 *
 * There is deliberately no notion of "the current site" here. The assistant runs inside ONE site's
 * agent daemon, but the operator's question is routinely about a different one ("copy this image to
 * my other site"), so a tool that could only act on its own host would be the wrong shape from the
 * first line. Every tool that names a site takes a `siteDir`, resolved against the tracked-projects
 * registry — the same JSON file the Projects screen renders — and {@link listSites} is what lets
 * the assistant discover the valid values rather than guess a path. Open and Power use the opaque
 * id assigned by main, while the original folder tools retain siteDir.
 *
 * ## Trust declarations are honest, and they are declarations, not grants
 *
 * `apps/website`'s `mcp-federation/trust.ts` treats these annotations as a self-declaration from an
 * untrusted party: they can only ever REMOVE a tool's privileges (R3), never add any. So there is no
 * incentive to under-declare and no benefit to over-declaring — the numbers below say what each tool
 * actually does:
 *
 * - `readOnlyHint: true` — the tool reads and has no effect at all outside its own answer.
 *   Inventory and the focused context/receipt read qualify.
 * - `readOnlyHint: false` — the tool writes, or has any other observable effect on the world.
 *   {@link addSitePointerTool} writes a registry row. {@link revealSiteFolder} writes nothing
 *   anywhere — and still declares `false`, **deliberately**, which is the one judgement call in this
 *   file worth defending. A narrow reading of the hint ("does it modify state?") would allow `true`,
 *   and `true` is cheaper: it would skip the `writeAllowedToolNames` requirement entirely. But the
 *   tool makes a window appear on the operator's screen — an observable side effect outside Tovu —
 *   and a self-declaration of "read-only" over an action with an external effect is precisely the
 *   claim `trust.ts` exists to distrust. Over-declaring costs exactly one line in the registration;
 *   under-declaring spends the meaning of the gate for every tool added after this one. So the rule
 *   this file follows is the stricter one: `readOnlyHint: true` requires that NOTHING happens except
 *   the answer.
 *
 *   Declaring `false` means the operator must name the tool in BOTH `allowedToolNames` and
 *   `writeAllowedToolNames` (`trust.ts` R3's override, enforced at `trust.ts:326` + `:370`), which
 *   the site-server desktop preset grants explicitly; the remote table cannot grant itself authority.
 * - `destructiveHint` is **never declared true by anything here, and must not be.** `trust.ts:325`
 *   refuses such a tool unconditionally, before either allowlist is consulted — so a destructive
 *   tool cannot be federated at all, and the answer is not to lie about it. Deletion is reached by
 *   {@link revealSiteFolder} taking the operator to the folder and letting them do it themselves;
 *   nothing destructive is ever one model-driven click away.
 *
 * No `electron` import, and no stdio: every handler is a plain function over injected dependencies,
 * callable from `node --test`. The reveal effect arrives as `context.revealPath` precisely so a test
 * never opens a real Finder window.
 */
import { ToolInputError } from "@jini-ai/core";
import path from "node:path";
import type { McpToolDef } from "@jini-ai/mcp";
import { UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { appendSerialTask } from "@jini-ai/core/primitives";

import type { SiteIdentityOptions } from "./site-directory-identity.ts";
import { AddSitePointerError, addSitePointer } from "./add-site-pointer.ts";
import { readTrackedSites, type BeforeAddedRows, type TrackedSiteRow } from "./tracked-sites.ts";
import type { DesktopSiteOpen, SiteLifecycleStatus, SitePowerInput, SitePowerReceipt } from "./contracts/project.ts";
import { SitePowerRefusal } from "./desktop-ipc-failure.ts";
import { classifySiteDirSafely } from "./site-dir-store.ts";
import { readSiteName } from "./site-name.ts";
import { siteDisplayName } from "./project-ipc.records.ts";
import type { PageHistoryDirection } from "./main/windows/page-window-menu.ts";

/** One `tools/call` arguments bag, as received off the wire — untrusted until a handler validates
 *  it field by field. */
type ToolArgs = Record<string, unknown> | undefined;

/** The classifier every site-addressing tool may have injected in place of the real
 *  {@link classifySiteDirSafely} — same shape, real signature deferred to `site-dir-store.ts`'s own
 *  annotation. */
type ClassifySiteDirFn = typeof classifySiteDirSafely;

/** Dependencies used by the desktop site tools. */
interface ToolContext {
  projectsPath: string;
  preferencePath?: string;
  preferenceChanged?: (required: { key: LocalPreference; enabled: boolean }) => void;
  /** The tracked-list writer's required effect (`tracked-sites.ts` `BeforeAddedRows`). */
  beforeAddedRows: BeforeAddedRows;
  revealPath: (required: { target: string }) => Promise<void>;
  classifySiteDir?: ClassifySiteDirFn;
  reporter?: Pick<ErrorReporter, "record">;
  identityOperations?: SiteIdentityOptions["operations"];
  siteRef?: (required: { siteDir: string; createdAt: string; siteId?: string | null }, optional?: {}) => string;
  readSiteState?: (required: { row: TrackedSiteRow }, optional?: {}) => SiteLifecycleStatus;
  readScreen?: (required: Record<string, never>, optional?: {}) => object;
  navigatePage?: (required: { direction: PageHistoryDirection }, optional?: {}) => boolean;
  openSiteTab?: (required: DesktopSiteOpen, optional?: {}) => Promise<void>;
  powerSite?: (required: SitePowerInput, optional?: { assertCurrent?: () => void }) => Promise<unknown>;
  powerReceipt?: (required: { id: string; operationId: string }, optional?: {}) => SitePowerReceipt | undefined;
}

/** What a handler resolves with, before {@link runSitesMcpTool} wraps it as an MCP tool result.
 *  `structured` is `object` rather than `Record<string, unknown>`: `addSitePointerTool` returns
 *  `add-site-pointer.ts`'s own named `AddSitePointerResult` verbatim, and a named interface has no
 *  index signature, so it is not assignable to `Record<string, unknown>` even though every one of
 *  its properties is. `object` accepts any non-primitive shape without that restriction. */
interface ToolHandlerResult {
  structured: object;
  text: string;
}

/** One row of {@link SITES_MCP_TOOLS}. */
interface ToolEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean };
  handler: (args: ToolArgs, context: ToolContext) => ToolHandlerResult | Promise<ToolHandlerResult>;
}

/** One completed `tools/call` response, MCP-shaped. */
interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  // any: each tool's structured payload has its own shape (list_sites's {sites,count},
  // add_site_pointer's {siteDir,alreadyTracked,...}, reveal_site_folder's {siteDir,revealed}) — the
  // wire contract is validated per tool, by that tool's own test, not by one shared type here.
  structuredContent: any;
  isError?: boolean;
}

/**
 * Narrow one required string argument out of an untrusted `tools/call` arguments bag.
 *
 * The arguments come from a language model, over a socket, shaped by a schema the model may simply
 * not have followed — so this validates rather than trusts, and every handler goes through it. A
 * missing or non-string value is a tool-level error naming the parameter, not a `TypeError` in a
 * stack trace the model cannot act on.
 *
 * @throws {ToolInputError} when the value is absent, not a string, or blank.
 * @complexity O(1).
 */
function requireStringArg({ args, name }: { args: ToolArgs; name: string }, _optional = {}): string {
  const value = args?.[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new ToolInputError({ message: `'${name}' is required and must be a non-empty string.` });
  }
  return value;
}

/** The JSON-Schema every site-addressing tool shares. One constant so a second such tool cannot
 *  describe the same parameter differently and teach the model two conventions. */
const SITE_DIR_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    siteDir: {
      type: "string",
      description:
        "Absolute path to the Tovu site's folder — the `siteDir` value returned by `list_sites`. " +
        "A site folder is the one containing `config.json` and `.site-meta.json`.",
    },
  },
  required: ["siteDir"],
  additionalProperties: false,
});

/**
 * Every Tovu website this desktop app is tracking, with enough to address any of them.
 *
 * The discovery primitive the rest of the table depends on: without it a model asked to act on
 * "my other site" would have to invent a filesystem path. `present` is computed live rather than
 * stored, because a folder can be moved or deleted while the app is not running (the registry is a
 * cache of the world, and the world decides) — a model that sees `present: false` can say "that
 * site's folder is gone" instead of failing a later call for reasons it cannot explain.
 *
 * Reports `origin` too, since it is what decides whether deleting a project would erase its files,
 * and an assistant telling the operator what a delete will do must read the same fact the shell
 * enforces rather than guess from the path.
 *
 * @complexity O(n) in the tracked-row count, with no effects on tracked site state.
 */
function listSites(_args: ToolArgs, context: ToolContext): ToolHandlerResult {
  const sites = readTrackedSites({ projectsPath: context.projectsPath }).map((row) => {
    const present = (context.classifySiteDir ?? classifySiteDirSafely)({ dir: row.siteDir }) === "site";
    const name = path.basename(row.siteDir);
    const displayName = siteDisplayName({ row, validSite: present, readSiteName });
    return {
      siteDir: row.siteDir,
      ...(context.siteRef ? { id: context.siteRef(row) } : {}),
      ...(context.readSiteState ? { lifecycle: context.readSiteState({ row }) } : {}),
      name,
      // Keep the folder name for existing callers and use the same display label as the Sites cards.
      ...(displayName !== name ? { displayName } : {}),
      origin: row.origin,
      addedAt: row.createdAt,
      present,
    };
  });
  return {
    structured: { sites, count: sites.length },
    text:
      sites.length === 0
        ? "This Tovu desktop app is not tracking any websites yet."
        : sites.map((site) => describeListedSite({ site })).join("\n"),
  };
}

function describeListedSite({ site }: { site: { name: string; displayName?: string; siteDir: string; id?: string; lifecycle?: string; present: boolean } }, _optional = {}): string {
  const details = [site.id && "id " + site.id, site.lifecycle, !site.present && "folder missing"].filter(Boolean);
  return `${site.displayName ?? site.name} — ${site.siteDir}${details.length ? " (" + details.join(", ") + ")" : ""}`;
}

/**
 * Point the app at a Tovu website that already exists on disk.
 *
 * A thin adapter over {@link addSitePointer}, which is the shared implementation the CLI and the IPC
 * handler also call — one function, three entry points, so the assistant cannot be told a folder is
 * acceptable that the button would refuse.
 *
 * Reports the idempotent and restoring cases distinctly rather than flattening them into "ok": a
 * model that said "added" when the site was already there would be describing work it did not do,
 * and an operator who had deliberately removed that project deserves to be told it is back.
 *
 * @complexity O(n) in the tracked-row count, plus one classification.
 */
function addSitePointerTool(args: ToolArgs, context: ToolContext): ToolHandlerResult {
  const requested = requireStringArg({ args, name: "siteDir" });
  const result = addSitePointer({
    siteDir: requested,
    projectsPath: context.projectsPath,
    beforeAddedRows: context.beforeAddedRows,
    // Absolute paths only from a model: a relative path would resolve against the agent daemon's
    // cwd, which is neither the operator's shell cwd nor anything they can see. `cwd` is pinned to
    // the root so a relative argument becomes an obviously-wrong absolute path and is refused by
    // the classifier, rather than silently resolving somewhere surprising.
    cwd: path.sep,
    classifySiteDir: context.classifySiteDir,
  }, { operations: context.identityOperations });
  return { structured: result, text: describeAddResult(result) };
}

/** {@link addSitePointerTool}'s operator-facing sentence, split out to keep that function's
 *  complexity under the shop ceiling. @complexity O(1). */
function describeAddResult(result: ReturnType<typeof addSitePointer>): string {
  if (result.alreadyTracked) return `${result.siteDir} was already in your websites — nothing changed.`;
  if (result.alreadyDismissed) {
    return `Added ${result.siteDir} back to your websites. You had removed this website before; adding it by name brings it back.`;
  }
  return `Added ${result.siteDir} to your websites. The folder was not moved, copied, or changed.`;
}

/**
 * Show the operator a site's folder in their file manager, so they can act on it themselves.
 *
 * **This is what stands in place of a delete tool, and the substitution is the point.** A
 * `delete_site` tool would have to declare `destructiveHint: true` to be honest, and
 * `trust.ts:325` refuses such a tool unconditionally regardless of either allowlist — so the only
 * ways to ship one are to lie about it or to build a confirmation mechanism that puts an
 * irreversible action one habituated click from a model's output. Taking the operator to the folder
 * instead removes the destructive capability rather than guarding it: the assistant can be as
 * helpful as it likes about *where* the thing is, and the hands that delete it are the operator's.
 *
 * Refuses a site the app is not tracking, rather than opening an arbitrary path a model supplied.
 * That check is the whole security surface of this tool: without it, `siteDir` is an
 * attacker-influenceable argument to a "show this to the user" effect.
 *
 * @complexity O(n) in the tracked-row count.
 */
async function revealSiteFolder(args: ToolArgs, context: ToolContext): Promise<ToolHandlerResult> {
  const requested = requireStringArg({ args, name: "siteDir" });
  const siteDir = path.resolve(path.sep, requested);
  const tracked = readTrackedSites({ projectsPath: context.projectsPath }).some((row) => row.siteDir === siteDir);
  if (!tracked) {
    throw new ToolInputError({
      message: `${siteDir} is not one of this app's websites, so it will not be opened. Call 'list_sites' and use one of the 'siteDir' values it returns.`,
    });
  }

  await context.revealPath({ target: siteDir });
  return {
    structured: { siteDir, revealed: true },
    text: `Opened ${siteDir} in a file-manager window. You can act on the folder there yourself — nothing was changed.`,
  };
}

const POWER_STATES = ["provisioning", "starting", "running", "stopping", "stopped", "sleeping", "failed", "blocked"] as const;
const SITE_REF_PROPERTY = { type: "string", description: "Opaque id returned by list_sites." };
const OPERATION_ID_PROPERTY = { type: "string", pattern: "^[A-Za-z0-9_-]{1,96}$",
  description: "A unique operation id chosen before issuing the action. Keep it for reconciliation." };

function resolveSiteRef({ args, context }: { args: ToolArgs; context: ToolContext }, _optional = {}): string {
  const id = args?.id;
  if (typeof id !== "string" || id.length > 96 || !id) {
    throw new SitePowerRefusal({ guidance: "Pass the site's opaque id from list_sites." });
  }
  const row = readTrackedSites({ projectsPath: context.projectsPath }).find(entry => context.siteRef?.(entry) === id);
  if (!row) throw new SitePowerRefusal({ guidance: "This site reference is stale. Use the id from a fresh list_sites call." });
  return row.siteDir;
}

function requireOperationId({ args }: { args: ToolArgs }, _optional = {}): string {
  const operationId = args?.operationId;
  if (typeof operationId !== "string" || !/^[A-Za-z0-9_-]{1,96}$/.test(operationId)) {
    throw new SitePowerRefusal({ guidance: "Use an operation id of up to 96 letters, digits, underscores or hyphens." });
  }
  return operationId;
}

function getPageContext(args: ToolArgs, context: ToolContext): ToolHandlerResult {
  const screen = context.readScreen?.({}) ?? { surface: "unavailable" };
  if (args?.operationId === undefined && args?.id === undefined) {
    return { structured: screen, text: JSON.stringify(screen) };
  }
  const id = resolveSiteRef({ args, context });
  const operationId = requireOperationId({ args });
  const receipt = context.powerReceipt?.({ id, operationId }) ?? { operationId, outcome: "unknown" };
  return { structured: { ...screen, receipt }, text: JSON.stringify(receipt) };
}

function navigatePageWindow(args: ToolArgs, context: ToolContext): ToolHandlerResult {
  const { direction } = args ?? {};
  if (direction !== "back" && direction !== "forward") {
    throw new SitePowerRefusal({ guidance: "Choose back or forward." });
  }
  if (!context.navigatePage?.({ direction: direction === "back" ? "goBack" : "goForward" })) {
    throw new SitePowerRefusal({ guidance: "Focus a standalone site window before moving through its history." });
  }
  return { structured: { direction, requested: true }, text: `Requested ${direction} in the focused site window.` };
}

async function openTrackedSite(args: ToolArgs, context: ToolContext): Promise<ToolHandlerResult> {
  const siteDir = resolveSiteRef({ args, context });
  if ((context.classifySiteDir ?? classifySiteDirSafely)({ dir: siteDir }) !== "site") {
    throw new SitePowerRefusal({ guidance: "The site folder is missing. Locate it in Projects before opening." });
  }
  if (!context.openSiteTab) throw new SitePowerRefusal({ guidance: "Open a Projects window before opening a site tab." });
  const view = args?.view;
  if (view !== undefined && view !== "admin" && view !== "site") {
    throw new SitePowerRefusal({ guidance: "Choose the admin or site view." });
  }
  await context.openSiteTab({ id: siteDir, view });
  return { structured: { id: args?.id, requested: true }, text: "The Projects window received the request to open the site tab." };
}

function readSitePowerRequest({ args, context }: { args: ToolArgs; context: ToolContext }, _optional = {}) {
  const id = resolveSiteRef({ args, context });
  const action = args?.action;
  if (action !== "start" && action !== "stop" && action !== "restart") {
    throw new SitePowerRefusal({ guidance: "Choose start, stop or restart." });
  }
  const expectedState = POWER_STATES.find(state => state === args?.expectedState);
  if (!expectedState) throw new SitePowerRefusal({ guidance: "Pass the current lifecycle state from list_sites as expectedState." });
  const operationId = requireOperationId({ args });
  return { id, action, expectedState, operationId } as const;
}

function requestSitePower(args: ToolArgs, context: ToolContext): ToolHandlerResult {
  const input = readSitePowerRequest({ args, context });
  if (!context.powerSite) {
    throw new SitePowerRefusal({ guidance: "Use a unique operation id and run this action in the owning desktop app." });
  }
  // Main finishes the accepted action even if the site's own daemon disconnects during Stop.
  void context.powerSite(input, {
    assertCurrent: () => { resolveSiteRef({ args, context }); },
  }).catch(error => {
    if (!(error instanceof SitePowerRefusal)) context.reporter?.record({ error, operation: "desktop.site-power", step: "Apply site power" });
  });
  const receipt = context.powerReceipt?.({ id: input.id, operationId: input.operationId });
  if (!receipt) throw new SitePowerRefusal({ guidance: "Desktop did not record the power action. Check the site in Projects before submitting it again." });
  return { structured: { id: args?.id, receipt },
    text: `${JSON.stringify(receipt)}. Read the receipt with desktop get_page_context using this site id and operationId.` };
}

/**
 * The published tool surface. Order is the order `tools/list` reports.
 *
 * `name` values are what `trust.ts` R1 prefixes into `mcp__tovu-desktop__<name>`, so they must match
 * its `REMOTE_TOOL_NAME_PATTERN` (leading alphanumeric, then alphanumerics/`_`/`.`/`-`, ≤64) — all
 * of these do. Descriptions are read by the model every turn; they state what the tool will and will
 * not do to the operator's files, because "does this move my site?" is the question a person asks
 * first and the model must be able to answer it without calling anything.
 */
const SITES_MCP_TOOLS: readonly ToolEntry[] = Object.freeze([
  Object.freeze({
    name: "list_sites",
    description:
      "List the Tovu websites this desktop app is tracking, with the absolute folder path of each. " +
      "Call this first whenever a request concerns a specific site — the `siteDir` values it returns " +
      "address legacy folder tools. Use the opaque id for Open, Power and operation receipts.",
    inputSchema: Object.freeze({ type: "object", properties: {}, additionalProperties: false }),
    annotations: Object.freeze({ title: "List Tovu websites", readOnlyHint: true }),
    handler: listSites,
  }),
  Object.freeze({
    name: "add_site_pointer",
    description:
      "Add an EXISTING Tovu website to this app's list of websites by its folder path. The folder is " +
      "only pointed at: it is never moved, copied, renamed, or written to, and no new site is ever " +
      "created — a folder that is empty or is not already a complete Tovu site is refused with the " +
      "reason. Use this when someone wants a site they already have to show up in the app.",
    inputSchema: Object.freeze({
      type: "object",
      properties: {
        siteDir: {
          type: "string",
          description:
            "Absolute path to the existing site's folder — the one containing `config.json` and `.site-meta.json`.",
        },
      },
      required: ["siteDir"],
      additionalProperties: false,
    }),
    // `false`, because this writes a row to the app's registry. That declaration is what requires
    // the operator to name this tool in BOTH allowlists (`trust.ts` R3's override) — the cost is one
    // extra line in the registration, and the alternative is a false claim at a trust boundary.
    annotations: Object.freeze({ title: "Add an existing Tovu website", readOnlyHint: false }),
    handler: addSitePointerTool,
  }),
  Object.freeze({
    name: "reveal_site_folder",
    description:
      "Open a tracked site's folder in the operator's file manager so they can work with it " +
      "directly — this is how to help someone DELETE, move, back up, or inspect a site: take them " +
      "to it and let them do it. Changes nothing and deletes nothing. Only folders already in the " +
      "app's list of websites can be opened.",
    inputSchema: SITE_DIR_SCHEMA,
    // `false` even though nothing is modified anywhere — see this file's header for the full
    // argument. Short version: a window appears on the operator's screen, so this is not "read-only"
    // in any sense a trust gate should accept from the thing being classified.
    annotations: Object.freeze({ title: "Reveal a website's folder", readOnlyHint: false }),
    handler: revealSiteFolder,
  }),
  {
    name: "get_page_context", description: "Read the focused desktop window and project. Supply id and operationId to reconcile a power action after disconnect.",
    inputSchema: { type: "object", properties: { id: SITE_REF_PROPERTY, operationId: OPERATION_ID_PROPERTY }, additionalProperties: false },
    annotations: { title: "Read desktop context", readOnlyHint: true }, handler: getPageContext,
  },
  {
    name: "site_open", description: "Open or select a tracked website tab in the Projects window. Use the opaque id from list_sites.",
    inputSchema: { type: "object", properties: { id: SITE_REF_PROPERTY, view: { enum: ["admin", "site"] } }, required: ["id"], additionalProperties: false },
    annotations: { title: "Open desktop site tab", readOnlyHint: false }, handler: openTrackedSite,
  },
  {
    name: "site_power", description: "Start, stop or restart a tracked site. Retain operationId and read the receipt after any disconnect. External stops require the Projects confirmation.",
    inputSchema: { type: "object", properties: { id: SITE_REF_PROPERTY, action: { enum: ["start", "stop", "restart"] },
      expectedState: { enum: [...POWER_STATES] }, operationId: OPERATION_ID_PROPERTY },
      required: ["id", "action", "expectedState", "operationId"], additionalProperties: false },
    annotations: { title: "Manage desktop site power", readOnlyHint: false }, handler: requestSitePower,
  },
  {
    name: "page_window_history",
    description: "Go back or forward in the focused standalone site window using its native History menu action. Use get_page_context to check where it landed.",
    inputSchema: { type: "object", properties: { direction: { enum: ["back", "forward"] } }, required: ["direction"], additionalProperties: false },
    annotations: { title: "Navigate standalone site history", readOnlyHint: false }, handler: navigatePageWindow,
  },
]);

const LOCAL_PREFERENCE_KEYS = ["desktopAutomation", "localFailureRecords"] as const;

function preferenceKey({ args }: { args: ToolArgs }, _optional = {}): LocalPreference {
  const key = args?.setting;
  if (key === "desktopAutomation" || key === "localFailureRecords") return key;
  throw new ToolInputError({ message: "Choose desktopAutomation or localFailureRecords." });
}

function readDesktopPreference(args: ToolArgs, { preferencePath }: ToolContext): ToolHandlerResult {
  if (!preferencePath) throw new ToolInputError({ message: "Open Tovu Desktop to read its settings." });
  const key = preferenceKey({ args });
  const enabled = readLocalPreference({ preferencePath, key });
  return { structured: { setting: key, enabled, appliesOn: "next-launch" },
    text: `${LOCAL_PREFERENCE_TITLES[key]} is saved as ${enabled ? "on" : "off"} for the next launch.` };
}

function setDesktopPreference(args: ToolArgs, context: ToolContext): ToolHandlerResult {
  const { preferencePath } = context;
  if (!preferencePath) throw new ToolInputError({ message: "Open Tovu Desktop to change its settings." });
  const key = preferenceKey({ args });
  if (typeof args?.enabled !== "boolean") throw new ToolInputError({ message: "Set enabled to true or false." });
  writeLocalPreference({ preferencePath, key, enabled: args.enabled });
  context.preferenceChanged?.({ key, enabled: args.enabled });
  return readDesktopPreference(args, context);
}

const SETTING_PROPERTY = { type: "string", enum: [...LOCAL_PREFERENCE_KEYS] };
const PREFERENCE_TOOLS: readonly ToolEntry[] = [
  {
    name: "get_desktop_setting",
    description: "Read the saved desktop automation or local failure recording setting. Changes apply at the next app launch.",
    inputSchema: { type: "object", properties: { setting: SETTING_PROPERTY }, required: ["setting"], additionalProperties: false },
    annotations: { title: "Read desktop setting", readOnlyHint: true }, handler: readDesktopPreference,
  },
  {
    name: "set_desktop_setting",
    description: "Turn desktop automation or local failure recording on or off. The saved change applies at the next app launch.",
    inputSchema: { type: "object", properties: { setting: SETTING_PROPERTY, enabled: { type: "boolean" } }, required: ["setting", "enabled"], additionalProperties: false },
    annotations: { title: "Change desktop setting", readOnlyHint: false }, handler: setDesktopPreference,
  },
];

function toolsFor({ legacyOnly, preferences }: { legacyOnly?: boolean; preferences?: boolean }, _optional = {}): readonly ToolEntry[] {
  const sites = legacyOnly ? SITES_MCP_TOOLS.filter(({ name }) => LEGACY_TOOL_NAMES.has(name)) : SITES_MCP_TOOLS;
  return preferences ? [...sites, ...PREFERENCE_TOOLS] : sites;
}

const LEGACY_TOOL_NAMES: ReadonlySet<string> = new Set(["list_sites", "add_site_pointer", "reveal_site_folder"]);
type McpToolDefDescription = Omit<ToolEntry, "handler">;

/** The `tools/list` payload: the table minus its handlers. Built rather than stored so a tool can
 *  never be published with a description that drifts from the handler it dispatches to.
 *  @complexity O(n) in the tool count. */
function describeSitesMcpTools(_required: Record<string, never> = {}, { legacyOnly = false, preferences = false } = {}): McpToolDefDescription[] {
  const tools = toolsFor({ legacyOnly, preferences });
  return tools.map(({ name, description, inputSchema, annotations }) => ({
    name,
    description,
    inputSchema,
    annotations,
  }));
}

/**
 * Run one `tools/call` and return an MCP tool result.
 *
 * Every failure becomes an `isError: true` RESULT rather than a JSON-RPC error, which is the MCP
 * distinction that matters here: a protocol error is "this request was malformed", while an unknown
 * tool name, a rejected folder, or a bad argument are all *answers* the model should read and act
 * on. Raising them as transport errors would hide the reason behind a generic failure and leave the
 * model with nothing to correct.
 *
 * @complexity O(n) in the tool count, plus the chosen handler's own cost.
 */
async function runSitesMcpTool({ name, args, context }: { name: string; args: ToolArgs; context: ToolContext }, _optional = {}): Promise<McpToolResult> {
  const available = toolsFor({ preferences: Boolean(context.preferencePath) });
  const tool = available.find((entry) => entry.name === name);
  if (tool === undefined) {
    return toolError({ message: `Unknown tool '${name}'. Available: ${available.map((entry) => entry.name).join(", ")}.` });
  }
  try {
    const { text, structured } = await tool.handler(args ?? {}, context);
    return { content: [{ type: "text", text }], structuredContent: structured };
  } catch (err) {
    if (err instanceof SitePowerRefusal) return toolError({ message: err.guidance });
    if (err instanceof ToolInputError) return toolError({ message: err.message });
    if (err instanceof AddSitePointerError) return toolError({ message: err.message }, { structured: { code: err.code } });
    return unexpectedToolFailure({ error: err, name, reporter: context.reporter });
  }
}

const UNEXPECTED_TOOL_GUIDANCE: ReadonlyMap<string, string> = new Map([
  ["reveal_site_folder", "Could not open the site folder. Open it from Projects."],
  ["add_site_pointer", "Could not add the site. Check Projects before trying again."],
  ["site_open", "Could not open the project tab. Open the site in Projects."],
  ["get_page_context", "Could not read desktop context. Focus a Tovu window and try again."],
  ["get_desktop_setting", "Could not read the desktop setting. Check Settings in Tovu Desktop."],
  ["set_desktop_setting", "Could not save the desktop setting. Try changing it in Tovu Desktop Settings."],
  ["site_power", "Could not look up the site for this power action. Refresh Projects before trying again."],
  ["page_window_history", "Could not move through the focused site window's history."],
]);

function unexpectedToolFailure(
  { error, name, reporter }: { error: unknown; name: string; reporter: ToolContext["reporter"] },
  _optional = {},
): McpToolResult {
  const { errorId } = reporter?.record({ error, operation: "desktop.sites-tool", step: "Run desktop site tool" })
    ?? { errorId: UNAVAILABLE_ERROR_ID };
  const guidance = UNEXPECTED_TOOL_GUIDANCE.get(name) ?? "Could not list the sites. Open Projects to check the site list.";
  return toolError({ message: `${guidance} Reference ${errorId}.` }, { structured: { code: "DESKTOP_TOOL_FAILED", errorId } });
}

/** One failed tool result. @complexity O(1). */
function toolError({ message }: { message: string }, { structured = {} }: { structured?: Record<string, unknown> } = {}): McpToolResult {
  return { content: [{ type: "text", text: message }], structuredContent: { error: message, ...structured }, isError: true };
}

/** Project the existing desktop table into Jini's validated host, keeping a single mutation
 * queue across every HTTP connection. A failed call never poisons later work.
 * @example const { tools } = createSitesMcpToolHost({ context });
 * @complexity O(tool count) construction; O(1) scheduling plus each handler's registry cost.
 */
export function createSitesMcpToolHost({ context }: { context: ToolContext }, _options = {}): {
  tools: readonly McpToolDef[];
  drain(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
} {
  let pending = Promise.resolve();
  const tools = toolsFor({ preferences: Boolean(context.preferencePath) }).map((tool): McpToolDef => ({
    name: tool.name, description: tool.description, annotations: tool.annotations,
    inputSchema: tool.inputSchema as McpToolDef['inputSchema'],
    handler: ({ args, ctx }) => new Promise<McpToolResult>((resolve, reject) => {
      // Preserve the stdio bridge's read-modify-write ordering across all HTTP connections.
      // Reuse core's serial task owner so rejection still permits the next accepted call.
      pending = appendSerialTask({ previous: pending, onError: reject, task: async () => {
        if (ctx.signal?.aborted) { resolve(toolError({ message: "Desktop call cancelled before dispatch." })); return; }
        resolve(await runSitesMcpTool({ name: tool.name, args, context }));
      } });
    }),
  }));
  return { tools, drain: (_required, _optional = {}) => pending };
}

export { describeSitesMcpTools, runSitesMcpTool };
export type { ToolContext };
