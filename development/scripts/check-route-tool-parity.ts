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
 *
 * Usage:
 *   npm run check:route-tool-parity -- [--seed] [--strict [--base <ref>]] [--json]
 *   --seed    write every live route into the file: missing routes are added untriaged
 *             (`tools: []` + heuristic `suggested` ids), untriaged ones get fresh suggestions,
 *             classified entries are kept as they are.
 *   --json    print the full report as JSON (for triage tooling) instead of the summary.
 *   --base    compare strict mode with this Git ref. Fetch first and use --strict --base origin/main.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createApp, createRouteDeps } from "../../apps/website/src/server/runtime/composition/app.js";
import { FRONTEND_CONTROL_CAPABILITIES } from "../../apps/website/src/assistant/frontend-control-capabilities.js";
import { ALL_CHAT_DELETE_TOOLS } from "../../apps/website/src/assistant/permanent-delete-tool-gate.js";
import { buildEvalToolRegistry } from "../evals/tool-search-eval-registry.js";
import { listRoutes, type RouterLayer } from "./lib/admin-route-walk.js";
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

async function liveTools(): Promise<ParityTool[]> {
  const deps = createRouteDeps();
  await deps.identityReady;
  // Compare against the same eligible handlers as production boot. Owner grants still gate use per run.
  const registry = buildEvalToolRegistry(deps as unknown as Parameters<typeof buildEvalToolRegistry>[0], undefined, {
    permanentDeletePolicy: ALL_CHAT_DELETE_TOOLS,
  });
  const tools = registry.list({}).map((d) => ({ id: d.id, readOnly: d.readOnly === true }));
  const frontend = FRONTEND_CONTROL_CAPABILITIES.map((c) => ({ id: c.id, readOnly: false }));
  return [...tools, ...frontend];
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
const input = { routes, toolIds: new Set(tools.map((t) => t.id)), file };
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
