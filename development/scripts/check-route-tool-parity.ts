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

import { createApp, createRouteDeps } from "../../apps/website/src/server/runtime/composition/app.js";
import { ADMIN_SCREENS } from "../../apps/website/src/features/site-inspection/admin-screens.generated.js";
import { FRONTEND_CONTROL_CAPABILITIES, READ_ONLY_FRONTEND_CAPABILITY_IDS } from "../../apps/website/src/assistant/frontend-control-capabilities.js";
import { ALL_CHAT_DELETE_TOOLS } from "../../apps/website/src/assistant/permanent-delete-tool-gate.js";
import { checkToolOutcomeCoverage } from "./lib/tool-outcome-coverage.js";
import { buildEvalToolRegistry } from "../evals/tool-search-eval-registry.js";
import { listRoutes, type RouterLayer } from "./lib/admin-route-walk.js";
import { checkToolInvokeImports, scanAdminRequestSites, type ControlSourceKind } from "./lib/route-tool-control-sources.js";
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
  "tool-coverage": { type: "boolean" },
  "seed-tool-exceptions": { type: "boolean" },
  seed: { type: "boolean" },
  json: { type: "boolean" },
  base: { type: "string" },
  help: { type: "boolean" },
} });

function readParityFile(): ParityFile {
  if (!existsSync(parityFile)) return { _about: ABOUT, routes: {} };
  return JSON.parse(readFileSync(parityFile, "utf8")) as ParityFile;
}

type LiveTool = ParityTool & { inputSchema?: unknown; surfaces: readonly string[]; unavailable?: string };

async function liveTools({ coverage = false } = {}): Promise<LiveTool[]> {
  let fixtureDir: string | undefined;
  if (coverage) {
    const { isolatedCatalogHome } = await import("../../apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.js");
    fixtureDir = path.join(isolatedCatalogHome, "site");
    mkdirSync(fixtureDir, { recursive: true });
    process.env.TOVU_SITE_DIR = fixtureDir;
  }
  const deps = createRouteDeps();
  await deps.identityReady;
  // Compare against the same eligible handlers as production boot. Owner grants still gate use per run.
  const registry = buildEvalToolRegistry(deps as unknown as Parameters<typeof buildEvalToolRegistry>[0], undefined, {
    permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS,
  });
  const unavailable = new Map<string, string>();
  if (fixtureDir) {
    const { forceRemove } = await import("../../apps/website/src/features/agent-plugins/__tests__/fixtures/force-remove.js");
    try {
      for (const [id, reason] of await addBundledToolRegistrations({ deps, registry })) unavailable.set(id, reason);
    } finally {
      // Seeded packages deliberately freeze their files. Thaw only this fixture before the
      // process-wide isolated home disposer runs, including on a failed registration.
      await forceRemove(fixtureDir);
    }
  }
  const tools = registry.list({}).map((d) => ({
    id: d.id, readOnly: d.readOnly === true, inputSchema: d.inputSchema, surfaces: ["server"], unavailable: unavailable.get(d.id),
  }));
  const frontend = FRONTEND_CONTROL_CAPABILITIES.map((c) => ({
    id: c.id, readOnly: READ_ONLY_FRONTEND_CAPABILITY_IDS.has(c.id), inputSchema: c.inputSchema,
    surfaces: coverage || frontendExecutorIsWired({ id: c.id }) ? ["frontend"] : [],
  }));
  if (!coverage) return [...tools, ...frontend];
  // Tool IDs registered on both surfaces occupy one coverage slot. A callable route wins over a gated one.
  const merged = new Map<string, LiveTool>([...tools, ...frontend].map(tool => [tool.id, tool]));
  for (const [id, reason] of unavailable) if (!merged.has(id)) merged.set(id, { id, readOnly: true, surfaces: [], unavailable: reason });
  return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function addBundledToolRegistrations({ deps, registry }: {
  deps: ReturnType<typeof createRouteDeps>; registry: ReturnType<typeof buildEvalToolRegistry>;
}): Promise<Map<string, string>> {
  const { bundledAgentPluginsDir } = await import("../../apps/website/src/server/runtime/composition/site-paths.js");
  const { seedBundledAgentPlugins, listInstalledPlugins } = await import("../../apps/website/src/features/agent-plugins/lifecycle.js");
  const { isAgentPluginEnabled } = await import("../../apps/website/src/features/agent-plugins/activation-effects.js");
  const { toAgentPluginToolId } = await import("../../apps/website/src/features/agent-plugins/bundled-catalog.js");
  const { createAutomaticPluginRuns } = await import("../../apps/website/src/features/agent-plugins/automatic-agent-plugins.js");
  const { registerInstalledExtensionTools } = await import("../../apps/website/src/server/runtime/composition/installed-extension-tools.js");
  const { createSurfaceExchangeStore } = await import("@jini-ai/daemon/surface-exchanges");
  const { createTimeoutScheduler } = await import("@jini-ai/daemon/scheduler");
  const { createRandomUuidGenerator, createSystemClock } = await import("@jini-ai/platform/system");
  const { assertIsolatedCatalogPath } = await import("../../apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.js");
  assertIsolatedCatalogPath({ root: deps.siteBinding.dir });
  const fixture = { layout: deps.agentPluginLayout, workspaceId: deps.workspaceId };
  const seeded = await seedBundledAgentPlugins({ ...fixture, sourceRoot: bundledAgentPluginsDir() });
  const failed = seeded.outcomes.filter(outcome => outcome.status === "failed");
  if (failed.length) throw new Error(`Bundled tool fixture could not seed: ${failed.map(outcome => outcome.pluginId).join(", ")}`);
  await deps.pluginRuntimeReady;
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" as const }) };
  const setupErrors: unknown[] = [];
  await registerInstalledExtensionTools({ registry, deps: { ...deps, surfaces, executablePluginToolRegistry: registry },
    log: "[tool coverage catalog]", reporter: { record: ({ error }) => { setupErrors.push(error); return { errorId: "tool-coverage-fixture" }; } } });
  if (setupErrors.length) throw new AggregateError(setupErrors, "Could not register bundled tool fixture");
  registry.register(createAutomaticPluginRuns({ deps, surfaces: { ...surfaces, assertAccessApprover: () => { throw new Error("Catalog cannot approve runs"); } },
    askAgentPluginChoice: async () => { throw new Error("Catalog cannot run add-ons"); } }).loadRegistration);
  const workspaceRoot = fixture.layout.forWorkspace({ workspaceId: fixture.workspaceId }).root;
  const installed = await listInstalledPlugins({ workspaceRoot });
  const unavailable = new Map<string, string>();
  for (const { pluginId, skills } of installed) {
    if (skills.length && !(await isAgentPluginEnabled({ workspaceRoot, pluginId }))) {
      unavailable.set(toAgentPluginToolId({ pluginId }), "bundled add-on disabled by default");
    }
  }
  // The site-runtime registrar omits inactive capabilities entirely. Ask its real catalog loader
  // which IDs could appear, with activation rows that exist only in this throwaway in-memory view.
  const { pluginCapabilityTools } = await import("../../apps/website/src/features/plugin-runtime/capability-tool-registrations.js");
  const { InMemoryPluginActivationRepo } = await import("@jini-ai/plugins/host");
  const discovery = await deps.discoverPlugins();
  const pluginActivationRepo = new InMemoryPluginActivationRepo({ initialRows: discovery.map(({ id: pluginId, version }) => ({
    pluginId, version, workspaceId: deps.workspaceId, enabled: true, updatedAt: new Date(0).toISOString(),
  })) });
  for (const { id } of await pluginCapabilityTools.loadSources({ workspaceId: deps.workspaceId, discoverPlugins: async () => discovery, pluginActivationRepo })) {
    if (!registry.has({ toolId: id })) unavailable.set(id, "site-runtime capability disabled by default");
  }
  return unavailable;
}

const ADMIN = "apps/admin/src";
const SOURCE_EXT = /\.[cm]?[jt]sx?$/;
const TEST_EXT = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
const readSource = ({ file }: { file: string }): string => readFileSync(path.join(repoRoot, file), "utf8");
const hooks = readSource({ file: `${ADMIN}/App.hooks.ts` });
const chrome = readSource({ file: `${ADMIN}/App.chrome.tsx` });
const liveContent = readSource({ file: `${ADMIN}/lib/admin-live-content.ts` });

function frontendExecutorIsWired({ id }: { id: string }, _optional = {}): boolean {
  if (id.startsWith("page.")) return /page:\s*createDriverPagePort\(\{ driver: pageDriver \}\)/.test(hooks);
  if (id.startsWith("chat.")) return /createBridge\s*=\s*createFrontendSessionBridge/.test(hooks)
    && /agentBridge=\{agentBridge\}/.test(chrome);
  if (id === "admin.publish_content") return hooks.includes("capabilityId === PUBLISH_CONTENT_CAPABILITY.id");
  if (id === "admin.capture_screenshot") return hooks.includes("capabilityId !== ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID");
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
  const panels = readSource({ file: `${ADMIN}/panels.tsx` });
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

function liveControls({ tools }: { tools: readonly LiveTool[] }, _optional = {}) {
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
  return { sources, invokeIds, contexts, discoveryProblems, tools: new Map(tools.map(tool => [tool.id, tool])) };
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

const tools = await liveTools({ coverage: args["tool-coverage"] });
const routes = adminRoutes();
let file = readParityFile();
if (args.seed) {
  file = seedParity({ routes, tools, file: { ...file, _about: file._about ?? ABOUT } });
  mkdirSync(path.dirname(parityFile), { recursive: true });
  writeFileSync(parityFile, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`seeded ${path.relative(repoRoot, parityFile)}`);
}
const input = { routes, toolIds: new Set(tools.map((t) => t.id)), file, controls: liveControls({ tools }) };
const { report, problems } = base
  ? checkStrictParity({ ...input, base: base.data })
  : { report: classifyParity(input), problems: [] };
if (args["tool-coverage"]) {
  const unavailable = new Set(tools.filter(tool => tool.unavailable).map(tool => tool.id));
  const routeGaps = new Set([...report.gaps, ...report.untriaged, ...report.unknownRoutes]);
  const gaps = Object.entries(file.controls ?? {}).flatMap(([id, control]) => {
    const routes = control.routes?.filter(route => routeGaps.has(route));
    const issue = control.gap ?? (control.toolId && unavailable.has(control.toolId) ? `unavailable tool ${control.toolId}` : undefined)
      ?? (routes?.length ? routes.join(", ") : undefined);
    return issue ? [`${control.action ?? id} — ${issue}`] : [];
  });
  for (const item of [...gaps, ...routeGaps, ...report.controlProblems, ...report.unknownToolIds.map(entry => `${entry.route}: missing ${entry.toolId}`)]) {
    console.warn(`Admin control parity (warning): ${item}`);
  }
  const failures = checkToolOutcomeCoverage({ root: repoRoot, tools, baseRef: args.base ?? "refs/remotes/origin/main", seed: !!args["seed-tool-exceptions"] });
  for (const failure of failures) console.error(failure);
  await Promise.all([process.stdout, process.stderr].map(stream => new Promise<void>(resolve => stream.write("", () => resolve()))));
  process.exit(failures.length ? 1 : 0);
}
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
