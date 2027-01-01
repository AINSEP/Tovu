/**
 * check-route-tool-parity.ts — does every admin HTTP route have a chat tool (or a reason not to)?
 *
 * WHY (2026-10-05): the owner found the admin chat could not publish live or delete a form, though
 * the admin UI could. Nothing compared the admin routes with the chat tool catalog, so a feature
 * could ship a route + screen and no tool, silently. This gate makes that list visible.
 *
 * How: boots the hermetic `createApp()` (in-memory repos, nothing persisted), walks the router stack
 * (`lib/admin-route-walk.ts`, shared with `check-admin-api-routes.ts`) for every `/api/admin/**`
 * route, builds the real tool catalog the shipped app builds (`installFirstPartyToolContributors()`
 * + `buildAssistantToolRegistrations()`, via `development/evals/tool-search-eval-registry.ts`) plus
 * the admin-tab frontend capabilities (`admin.publish_content`, `page.*`, ...), and classifies each
 * route against `development/parity/route-tool-parity.json` (`lib/route-tool-parity.ts` documents
 * the entry shapes and the chatless reason vocabulary).
 *
 * Report mode exits 0 after reporting parity issues. `--strict` requires every live route to be
 * triaged and rejects invalid mappings and new gaps or intentional exemptions by exact route ID.
 * Strict mode also rejects unclassified admin, site chat and desktop controls and new knownGaps.
 * The same check validates request variants, frontend capabilities and page context, and ratchets
 * legacy write expressions by their exact control IDs.
 * The exact-ID debt rule has since changed to counts by method and sorted literal body keys, independent of file or path.
 *
 * Usage:
 *   npm run check:route-tool-parity -- [--seed] [--strict [--base <ref>]] [--json]
 *   --seed    write every live route into the file: missing routes are added untriaged
 *             (`tools: []` + heuristic `suggested` ids), untriaged ones get fresh suggestions,
 *             classified entries are kept as they are.
 *   --json    print the full report as JSON (for triage tooling) instead of the summary.
 *   --base    compare strict mode with this Git ref. Fetch first and use --strict --base origin/main.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createChatSettingsGetRegistration } from "@jini-ai/daemon/chat-settings";

import { createApp, createRouteDeps } from "../../apps/website/src/server/runtime/composition/app.js";
import { createLocalTraceDiagnostics } from "../../apps/website/src/server/runtime/composition/local-trace-diagnostics.js";
import { timingReads } from "../../apps/website/src/server/runtime/composition/site-deps/route-deps-site-providers.js";
import { ADMIN_SCREENS } from "../../apps/website/src/features/site-inspection/admin-screens.generated.js";
import { FRONTEND_CONTROL_CAPABILITIES, READ_ONLY_FRONTEND_CAPABILITY_IDS } from "../../apps/website/src/assistant/frontend-control-capabilities.js";
import { ALL_CHAT_DELETE_TOOLS } from "../../apps/website/src/assistant/permanent-delete-tool-gate.js";
import { buildEvalToolRegistry } from "../evals/tool-search-eval-registry.js";
import { listRoutes, type RouterLayer } from "./lib/admin-route-walk.js";
import { checkToolInvokeImports, discoverUiControls, scanAdminRequestSites, type ControlSourceKind } from "./lib/route-tool-control-sources.js";
import { debtAtBase } from "./lib/debt-base.mjs";
import { checkStrictParity, classifyParity, seedParity, type ParityFile, type ParityReport, type ParityTool } from "./lib/route-tool-parity.js";

const ABOUT =
  "Route <-> chat-tool parity map, read by development/scripts/check-route-tool-parity.ts. Each admin route is " +
  "{tools:[ids]} (covered), {chatless:'<reason>'} (auth-session | ui-only-asset | streaming-transport | internal-health | " +
  "covered-by-generic:<tool> | intentional:<why>), {gap:'<note>'} (confirmed gap), {chatless:'human-act',reason:'<why>',assistedBy:[ids]} (human action), or {tools:[]} (untriaged; " +
  "`suggested` is a heuristic hint, not coverage).";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const parityPath = "development/parity/route-tool-parity.json";
const parityFile = path.join(repoRoot, parityPath);
const { values: args } = parseArgs({ options: {
  strict: { type: "boolean" },
  seed: { type: "boolean" },
  json: { type: "boolean" },
  base: { type: "string" },
  help: { type: "boolean" },
} });

function readParityFile(): ParityFile {
  if (!existsSync(parityFile)) return { _about: ABOUT, routes: {} };
  return JSON.parse(readFileSync(parityFile, "utf8")) as ParityFile;
}

type LiveTool = ParityTool & { inputSchema?: unknown; surfaces: readonly string[] };

async function liveTools(_required: Record<string, never> = {}, _optional = {}): Promise<LiveTool[]> {
  const deps = createRouteDeps();
  await deps.identityReady;
  // Compare against the same eligible handlers as production boot. Owner grants still gate use per run.
  // The memory site has no trace file. Bind the same lazy reader subset as a tracing site
  // so the inventory checks its optional handlers without opening a database.
  const { diagnostics } = createLocalTraceDiagnostics({ path: ":memory:", role: "site-server" });
  const withTiming = { ...deps, traceTimings: timingReads(diagnostics.reader) };
  const registry = buildEvalToolRegistry(withTiming as unknown as Parameters<typeof buildEvalToolRegistry>[0], undefined, {
    permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS,
  });
  // Each chat run registers this one itself (`agent-daemon-scope-tools.ts`), so the site catalog lacks it.
  const runTool = createChatSettingsGetRegistration({ readSnapshot: () => undefined }).descriptor;
  const tools = [...registry.list({}), runTool].map((d) => ({
    id: d.id, readOnly: d.readOnly === true, inputSchema: d.inputSchema, surfaces: ["server"],
  }));
  const frontend = FRONTEND_CONTROL_CAPABILITIES.map((c) => ({
    id: c.id, readOnly: READ_ONLY_FRONTEND_CAPABILITY_IDS.has(c.id), inputSchema: c.inputSchema,
    surfaces: frontendExecutorIsWired({ id: c.id }) ? ["frontend"] : [],
  }));
  return [...tools, ...frontend];
}

const ADMIN = "apps/admin/src";
const SOURCE_EXT = /\.[cm]?[jt]sx?$/;
const TEST_EXT = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
const readSource = ({ file }: { file: string }): string => readFileSync(path.join(repoRoot, file), "utf8");
const hooks = readSource({ file: `${ADMIN}/App.hooks.ts` });
const chrome = readSource({ file: `${ADMIN}/App.chrome.tsx` });
const liveContent = readSource({ file: `${ADMIN}/lib/admin-live-content.ts` });
const capabilityExecutors = readSource({ file: `${ADMIN}/lib/admin-capability-executors.ts` });
// The `"admin."` executors live in their own module; the bridge serves them only if `App.hooks.ts`
// builds that map and hands it to the bridge's `executors`.
const adminExecutorsWired = /buildAdminCapabilityExecutors\(\{ contentEl \}\)/.test(hooks) && /executors: \{ \.\.\.executors,/.test(hooks);

// The other `admin.` executors, by the constant each one is dispatched on in the executors module.
const ADMIN_EXECUTOR_CAPABILITIES: ReadonlyMap<string, string> = new Map([
  ["admin.prepare_site_owner_setup", "PREPARE_SITE_OWNER_SETUP_CAPABILITY"],
  ["admin.open_user_password_reset", "OPEN_USER_PASSWORD_RESET_CAPABILITY"],
  ["admin.request_policy_permission_removal", "REQUEST_POLICY_PERMISSION_REMOVAL_CAPABILITY"],
  ["admin.choose_working_folder", "CHOOSE_WORKING_FOLDER_CAPABILITY"],
]);

/** Served by its own `if` branch, or by its row in the screen-action table. */
function adminExecutorIsWired({ constant }: { constant: string }, _optional = {}): boolean {
  return adminExecutorsWired && [`capabilityId === ${constant}.id`, `[${constant}.id, `].some(branch => capabilityExecutors.includes(branch));
}

function frontendExecutorIsWired({ id }: { id: string }, _optional = {}): boolean {
  const constant = ADMIN_EXECUTOR_CAPABILITIES.get(id);
  if (constant) return adminExecutorIsWired({ constant });
  if (id.startsWith("page.")) return /page:\s*createDriverPagePort\(\{ driver: pageDriver \}\)/.test(hooks);
  if (id.startsWith("chat.")) return /createBridge\s*=\s*createFrontendSessionBridge/.test(hooks)
    && /agentBridge=\{agentBridge\}/.test(chrome);
  if (id === "admin.publish_content") return adminExecutorsWired && capabilityExecutors.includes("capabilityId === PUBLISH_CONTENT_CAPABILITY.id");
  if (id === "admin.capture_screenshot") return adminExecutorsWired && capabilityExecutors.includes("capabilityId !== ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID");
  return hooks.includes("...contentExecutors") && liveContent.includes(`${id}: execute`);
}

function adminSourceFiles({ folder }: { folder: string }, _optional = {}): string[] {
  return readdirSync(path.join(repoRoot, folder), { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith(".") || entry.name === "__tests__") return [];
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return adminSourceFiles({ folder: file });
    return SOURCE_EXT.test(file) && !TEST_EXT.test(file) ? [file] : [];
  });
}

function panelScreenIds({ panels }: { panels: string }, _optional = {}): Set<string> {
  const panelEntries = panels.matchAll(/^    id: "([\w-]+)",([\s\S]*?)(?=^    id:|(?![\s\S]))/gm);
  const declared = new Set([...panelEntries]
    .filter(match => !/^    agentReachable: false,/m.test(match[2] ?? ""))
    .map(match => match[1]!));
  for (const match of panels.matchAll(/^ +\{[^\n]*\bagentPageId: "([\w-]+)"/gm)) declared.add(match[1]!);
  return declared;
}

function pageContexts({ problems }: { problems: string[] }, _optional = {}): Map<string, "route" | "entity" | "selection"> {
  // The registry is `panels.tsx` plus the groups split out of it (`panels-commerce.tsx`).
  const panelFiles = readdirSync(path.join(repoRoot, ADMIN)).filter(name => /^panels(?:-[\w-]+)?\.tsx$/.test(name)).sort();
  const panels = panelFiles.map(name => readSource({ file: `${ADMIN}/${name}` })).join("\n");
  const pages = readSource({ file: `${ADMIN}/lib/agent-pages.ts` });
  if (!/buildAgentScreens\(\{ panels: ADMIN_PANELS \}/.test(pages)) problems.push("page context manifest is not wired to ADMIN_PANELS");
  checkLiveContextProvider({ problems });
  const inventory = new Map<string, "route" | "entity" | "selection">();
  const declared = panelScreenIds({ panels });
  const screens = new Set(ADMIN_SCREENS.map(screen => screen.id));
  if (declared.has("routines")) screens.add("routines"); // The release flag gates rendering, not inventory.
  for (const id of new Set([...declared, ...screens])) {
    if (!declared.has(id) || !screens.has(id)) problems.push(`panel and page manifest disagree: ${id}`);
    inventory.set(`context:${id}`, "route");
  }
  for (const { id, routeTemplates, entityTargets } of ADMIN_SCREENS) {
    const entityRoutes = new Set([...routeTemplates.filter(route => route.includes(":")), ...entityTargets.map(item => item.routeTemplate)]);
    for (const route of entityRoutes) inventory.set(`context:${id}|${route}`, id === "pages" || id === "posts" ? "selection" : "entity");
  }
  return inventory;
}

function checkLiveContextProvider({ problems }: { problems: string[] }, _optional = {}): void {
  // Editor rows promise the stable ID and current selection, not just the slug in the address bar.
  if (!hooks.includes("readScreen: () => readAgentScreenContext()")) problems.push("page context has no active-screen provider");
  if (!/entry:\s*\{ id, kind \}/.test(liveContent) || !/selection:\s*editor.readSelection\(/.test(liveContent)) {
    problems.push("page context has no live editor identity or selection");
  }
}

async function liveControls({ tools }: { tools: readonly LiveTool[] }, _optional = {}) {
  const sources = new Map<string, ControlSourceKind>();
  const invokeIds = new Map<string, string>();
  const discoveryProblems: string[] = [];
  for (const relative of adminSourceFiles({ folder: ADMIN })) {
    const source = readSource({ file: relative });
    discoveryProblems.push(...checkToolInvokeImports({ file: relative, source }));
    for (const site of scanAdminRequestSites({ file: relative.slice(ADMIN.length + 1), source })) {
      if (sources.has(site.id)) discoveryProblems.push(`duplicate request expression: ${site.id}`);
      sources.set(site.id, site.kind);
      if (site.toolId) invokeIds.set(site.id, site.toolId);
    }
  }
  const callRoute = "apps/website/src/server/inbound/admin-http/routes/tools/call.ts";
  discoveryProblems.push(...checkToolInvokeImports({ file: callRoute, source: readSource({ file: callRoute }) }));
  for (const capability of FRONTEND_CONTROL_CAPABILITIES) sources.set(`frontend:${capability.id}`, "frontend");
  const contexts = pageContexts({ problems: discoveryProblems });
  for (const id of contexts.keys()) sources.set(id, "context");
  const ui = await liveUiControls();
  return { ui, sources, invokeIds, contexts, discoveryProblems, tools: new Map(tools.map(tool => [tool.id, tool])) };
}

async function liveUiControls() {
  // The Electron workspace uses .ts imports and its own compiler settings. Read its real table
  // through the same tsx loader without pulling Electron into the website compilation.
  const desktop = await import(new URL("../../apps/desktop/src/sites-mcp-tools.ts", import.meta.url).href);
  const descriptors: { name: string }[] = desktop.describeSitesMcpTools({});
  return {
    controls: discoverUiControls({ root: repoRoot }),
    audit: readSource({ file: "development/audits/2026-12-11-ai-parity.md" }),
    desktopTools: new Set(descriptors.map(tool => tool.name)),
  };
}

function adminRoutes(): { method: string; path: string }[] {
  const app = createApp(createRouteDeps()) as unknown as { _router: { stack: RouterLayer[] } };
  return listRoutes(app._router.stack).filter((r) => r.path.startsWith("/api/admin/"));
}

function list(title: string, items: readonly string[], max = 40): void {
  if (items.length === 0) return;
  console.log(`\n${title} (${items.length}):`);
  for (const item of items.slice(0, max)) console.log(`  ${item}`);
  if (items.length > max) console.log(`  ... ${items.length - max} more (use --json)`);
}

function printSummary({ report, toolCount }: { report: ParityReport; toolCount: number }, { strict = false } = {}): void {
  console.log(`admin routes: ${report.routes}   tools: ${toolCount}`);
  console.log(`covered: ${report.covered.length}   chatless: ${report.chatless.length}   gap: ${report.gaps.length}   untriaged: ${report.untriaged.length}   unclassified (not in file): ${report.unknownRoutes.length}`);
  if (strict) return;
  list("UNCLASSIFIED: live routes missing from the file (run --seed)", report.unknownRoutes);
  list("STALE: file entries whose route no longer exists", report.staleEntries);
  list("UNKNOWN TOOL IDS", report.unknownToolIds.map((u) => `${u.route} -> ${u.toolId}`));
  list("BAD CHATLESS REASONS", report.badReasons.map((b) => `${b.route}: ${b.reason}`));
  list("MALFORMED ENTRIES", report.malformed.map((m) => `${m.route}: ${m.why}`));
  list("GAPS", report.gaps);
  list("CONTROL INVENTORY", report.controlProblems);
}

if (args.help) {
  console.log("npm run check:route-tool-parity -- [--seed] [--strict --base origin/main] [--json]");
  console.log(ABOUT);
  process.exit(0);
}

const base = args.strict ? debtAtBase({ root: repoRoot, file: parityPath }, {
  baseRef: args.base ?? process.env.TOVU_DEBT_BASE_REF,
  defaultRef: process.env.TOVU_DEBT_DEFAULT_REF,
}) : undefined;
if (base?.ok === false) {
  console.error(base.problem);
  process.exit(1);
}

const routes = adminRoutes();
const tools = await liveTools();
let file = readParityFile();
if (args.seed) {
  file = seedParity({ routes, tools, file: { ...file, _about: file._about ?? ABOUT } });
  mkdirSync(path.dirname(parityFile), { recursive: true });
  writeFileSync(parityFile, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`seeded ${path.relative(repoRoot, parityFile)}`);
}
const input = { routes, toolIds: new Set(tools.map((t) => t.id)), file, controls: await liveControls({ tools }) };
const { report, problems } = base
  ? checkStrictParity({ ...input, base: base.data })
  : { report: classifyParity(input), problems: [] };
if (!args.json) printSummary({ report, toolCount: tools.length }, { strict: args.strict });
const output = args.json
  ? JSON.stringify(base ? { ...report, strictProblems: problems } : report, null, 2)
  : problems.join("\n");
if (output) {
  // The app can keep the process alive, so exit explicitly after the pipe has received every ID.
  const stream = args.json ? process.stdout : process.stderr;
  await new Promise<void>((resolve) => { stream.write(`${output}\n`, () => resolve()); });
}
process.exit(problems.length ? 1 : 0);
