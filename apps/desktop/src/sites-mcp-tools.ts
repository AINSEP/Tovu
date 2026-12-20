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
  /** The tracked-list writer's required effect (`tracked-sites.ts` `BeforeAddedRows`). */
  beforeAddedRows: BeforeAddedRows;
  revealPath: (required: { target: string }) => Promise<void>;
  classifySiteDir?: ClassifySiteDirFn;
  reporter?: Pick<ErrorReporter, "record">;
  identityOperations?: SiteIdentityOptions["operations"];
  siteRef?: (required: { siteDir: string; createdAt: string; siteId?: string | null }, optional?: {}) => string;
  readSiteState?: (required: { row: TrackedSiteRow }, optional?: {}) => SiteLifecycleStatus;
  readScreen?: (required: Record<string, never>, optional?: {}) => object;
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
  const sites = readTrackedSites({ projectsPath: context.projectsPath }).map((row) => ({
    siteDir: row.siteDir,
    ...(context.siteRef ? { id: context.siteRef(row) } : {}),
    ...(context.readSiteState ? { lifecycle: context.readSiteState({ row }) } : {}),
    name: path.basename(row.siteDir),
    origin: row.origin,
    addedAt: row.createdAt,
    present: (context.classifySiteDir ?? classifySiteDirSafely)({ dir: row.siteDir }) === "site",
  }));
  return {
    structured: { sites, count: sites.length },
    text:
      sites.length === 0
        ? "This Tovu desktop app is not tracking any websites yet."
        : sites.map((site) => describeListedSite({ site })).join("\n"),
  };
}

function describeListedSite({ site }: { site: { name: string; siteDir: string; id?: string; lifecycle?: string; present: boolean } }, _optional = {}): string {
  const details = [site.id && "id " + site.id, site.lifecycle, !site.present && "folder missing"].filter(Boolean);
  return `${site.name} — ${site.siteDir}${details.length ? " (" + details.join(", ") + ")" : ""}`;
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
      "List the Tovu websites tracked by this desktop app and show whether their folders are present.\n" +
      "Use when: identifying which tracked site the operator means or looking up its current reference before calling another desktop site tool.\n" +
      "Don't use when: you need a site's content or the currently focused desktop surface; use the site's tools or get_page_context respectively.\n" +
      "Arguments: None; pass {}.\n" +
      "Returns: { sites, count }; each row has siteDir, name, origin, addedAt, and present, plus id and lifecycle when available. Use siteDir for folder tools and id for site_open, site_power, or power receipt lookup.\n" +
      "Side effects: None; reads the desktop project list and checks the folders.\n" +
      "Fails when: the project list or folder status cannot be read. A missing site folder is reported as present: false.\n" +
      "Keywords: tracked websites, local projects, site folder path. Example requests: \"List my websites\"; \"Where is my site stored?\"",
    inputSchema: Object.freeze({ type: "object", properties: {}, additionalProperties: false }),
    annotations: Object.freeze({ title: "List Tovu websites", readOnlyHint: true }),
    handler: listSites,
  }),
  Object.freeze({
    name: "add_site_pointer",
    description:
      "Add an existing Tovu website to the desktop project list by pointing to its folder.\n" +
      "Use when: the operator wants a complete site already on disk to appear in Projects.\n" +
      "Don't use when: creating a new site, copying site files, or locating an already tracked site (use list_sites).\n" +
      "Arguments: siteDir — absolute path to the existing site folder containing config.json and .site-meta.json.\n" +
      "Returns: { siteDir, alreadyTracked, alreadyDismissed } distinguishes a new pointer, an existing pointer, or restoration of a previously dismissed project.\n" +
      "Side effects: Updates desktop project tracking as needed; leaves the site folder and files intact.\n" +
      "Fails when: siteDir is missing, unusable, or does not identify a complete Tovu site; the error gives the reason.\n" +
      "Keywords: track site folder, import existing project, restore project pointer. Example requests: \"Add this existing site to Projects\"; \"Bring my dismissed site back.\"",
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
      "Open a tracked site's folder in the operator's file manager.\n" +
      "Use when: the operator wants to inspect the folder or handle a move, backup, or deletion themselves.\n" +
      "Don't use when: you only need the folder path (use list_sites), want to open a site tab (use site_open), or need to change files.\n" +
      "Arguments: siteDir — absolute tracked folder path from list_sites.\n" +
      "Returns: { siteDir, revealed: true } with text reporting that the file manager was opened.\n" +
      "Side effects: Opens the file manager; leaves the project registry and files intact.\n" +
      "Fails when: siteDir is missing or untracked, or the desktop cannot open the file manager.\n" +
      "Keywords: reveal folder, open file manager, find site on disk. Example requests: \"Show me the site folder\"; \"Open the folder so I can back it up.\"",
    inputSchema: SITE_DIR_SCHEMA,
    // `false` even though nothing is modified anywhere — see this file's header for the full
    // argument. Short version: a window appears on the operator's screen, so this is not "read-only"
    // in any sense a trust gate should accept from the thing being classified.
    annotations: Object.freeze({ title: "Reveal a website's folder", readOnlyHint: false }),
    handler: revealSiteFolder,
  }),
  {
    name: "get_page_context",
    description:
      "Read the desktop screen context or look up the receipt for a site power action.\n" +
      "Use when: identifying the focused desktop surface or reconciling a power request after a disconnect.\n" +
      "Don't use when: listing all tracked sites (use list_sites) or requesting a power action (use site_power).\n" +
      "Arguments: Pass {} for screen context alone. Pass both id from list_sites and the original operationId to look up a receipt.\n" +
      "Returns: The screen context (surface: 'unavailable' when absent), with receipt when requested. An unavailable receipt reports outcome: 'unknown'.\n" +
      "Side effects: None; reads desktop state and any recorded receipt.\n" +
      "Fails when: the receipt lookup has an invalid or stale site reference or an invalid or missing operationId.\n" +
      "Keywords: focused project, desktop context, power receipt. Example requests: \"Which project is open?\"; \"Did the restart finish?\"",
    inputSchema: { type: "object", properties: { id: SITE_REF_PROPERTY, operationId: OPERATION_ID_PROPERTY }, additionalProperties: false },
    annotations: { title: "Read desktop context", readOnlyHint: true }, handler: getPageContext,
  },
  {
    name: "site_open",
    description:
      "Request that the desktop Projects window open or select a tab for a tracked website.\n" +
      "Use when: the operator wants to open the public site or its admin view in Projects.\n" +
      "Don't use when: opening the site folder in the file manager (use reveal_site_folder) or changing lifecycle state (use site_power).\n" +
      "Arguments: id — required opaque site reference from list_sites; view — optional 'admin' or 'site'.\n" +
      "Returns: { id, requested: true } when the Projects window receives the request.\n" +
      "Side effects: Requests that Projects open or select the site tab.\n" +
      "Fails when: the site reference is invalid or stale, the folder is missing, Projects is unavailable, or view is invalid.\n" +
      "Keywords: open tracked site, select project tab, open site admin. Example requests: \"Open my site in Projects\"; \"Switch to the admin tab for this site.\"",
    inputSchema: { type: "object", properties: { id: SITE_REF_PROPERTY, view: { enum: ["admin", "site"] } }, required: ["id"], additionalProperties: false },
    annotations: { title: "Open desktop site tab", readOnlyHint: false }, handler: openTrackedSite,
  },
  {
    name: "site_power",
    description:
      "Request that the desktop app start, stop, or restart a tracked site.\n" +
      "Use when: the operator asks to change the lifecycle state of a site tracked by this desktop app.\n" +
      "Don't use when: checking current state (use list_sites), reconciling a previous request (use get_page_context), or opening a tab (use site_open).\n" +
      "Arguments: id — opaque site reference from list_sites; action — 'start', 'stop', or 'restart'; expectedState — current lifecycle from list_sites; operationId — unique string of 1 to 96 letters, digits, underscores, or hyphens. All four are required.\n" +
      "Returns: { id, receipt } with the recorded outcome at dispatch time. Retain operationId and use get_page_context to read the receipt after a disconnect.\n" +
      "Side effects: Requests a lifecycle transition in the owning desktop app. External stops require confirmation in Projects and can disconnect the site daemon.\n" +
      "Fails when: the site reference or inputs are invalid, the desktop cannot dispatch the action, or no receipt was recorded. Check the receipt for the outcome of an accepted request.\n" +
      "Keywords: start site, stop site, restart local project. Example requests: \"Start my local site\"; \"Restart this site.\"",
    inputSchema: { type: "object", properties: { id: SITE_REF_PROPERTY, action: { enum: ["start", "stop", "restart"] },
      expectedState: { enum: [...POWER_STATES] }, operationId: OPERATION_ID_PROPERTY },
      required: ["id", "action", "expectedState", "operationId"], additionalProperties: false },
    annotations: { title: "Manage desktop site power", readOnlyHint: false }, handler: requestSitePower,
  },
]);

const LEGACY_TOOL_NAMES: ReadonlySet<string> = new Set(["list_sites", "add_site_pointer", "reveal_site_folder"]);
type McpToolDefDescription = Omit<ToolEntry, "handler">;

/** The `tools/list` payload: the table minus its handlers. Built rather than stored so a tool can
 *  never be published with a description that drifts from the handler it dispatches to.
 *  @complexity O(n) in the tool count. */
function describeSitesMcpTools(_required: Record<string, never> = {}, { legacyOnly = false } = {}): McpToolDefDescription[] {
  const tools = legacyOnly ? SITES_MCP_TOOLS.filter(({ name }) => LEGACY_TOOL_NAMES.has(name)) : SITES_MCP_TOOLS;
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
  const tool = SITES_MCP_TOOLS.find((entry) => entry.name === name);
  if (tool === undefined) {
    return toolError({ message: `Unknown tool '${name}'. Available: ${SITES_MCP_TOOLS.map((entry) => entry.name).join(", ")}.` });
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
  ["site_power", "Could not look up the site for this power action. Refresh Projects before trying again."],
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
  const tools = SITES_MCP_TOOLS.map((tool): McpToolDef => ({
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
