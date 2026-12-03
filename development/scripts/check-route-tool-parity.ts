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
 * `--strict` requires every route to be triaged and forbids additions to the gap and legacy exemption sets
 * against the reviewed commit. Supply `--base <ref>` locally to compare against a branch or commit.
 *
 * Usage:
 *   npm run check:route-tool-parity -- [--seed] [--strict] [--base <ref>] [--json]
 *   --seed    write every live route into the file: missing routes are added untriaged
 *             (`tools: []` + heuristic `suggested` ids), untriaged ones get fresh suggestions,
 *             classified entries are kept as they are.
 *   --json    print the full report as JSON (for triage tooling) instead of the summary.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createApp, createRouteDeps } from "../../apps/website/src/server/runtime/composition/app.js";
import { FRONTEND_CONTROL_CAPABILITIES } from "../../apps/website/src/assistant/frontend-control-capabilities.js";
import { buildEvalToolRegistry } from "../evals/tool-search-eval-registry.js";
import { listRoutes, type RouterLayer } from "./lib/admin-route-walk.js";
import { debtAtBase } from "./lib/debt-base.mjs";
import {
  CHATLESS_REASONS, classifyParity, hasProblems, seedParity, validateParityFile, type ParityReport, type ParityTool,
} from "./lib/route-tool-parity.js";

const ABOUT =
  "Route <-> chat-tool parity map, read by development/scripts/check-route-tool-parity.ts. Each admin route is " +
  "{tools:[ids]} (including generic tool coverage), {chatless:'<reason>'} (" + CHATLESS_REASONS.join(" | ") + "), " +
  "{gap:'<note>'} (existing gap), or {tools:[]} (untriaged, fails strict mode). Legacy intentional:<why> " +
  "exemptions require the exact route and reason from the base. Suggestions are triage hints.";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const parityRelative = "development/parity/route-tool-parity.json";
const parityFile = path.join(repoRoot, parityRelative);
const { values: args } = parseArgs({ options: {
  seed: { type: "boolean" }, strict: { type: "boolean" }, json: { type: "boolean" }, base: { type: "string" },
} });

function readParityFile(): unknown {
  if (!args.strict && !existsSync(parityFile)) return { _about: ABOUT, routes: {} };
  return JSON.parse(readFileSync(parityFile, "utf8"));
}

async function liveTools(): Promise<ParityTool[]> {
  const deps = createRouteDeps();
  await deps.identityReady;
  const registry = buildEvalToolRegistry(deps as unknown as Parameters<typeof buildEvalToolRegistry>[0]);
  const tools = registry.list({}).map((d) => ({ id: d.id, readOnly: d.readOnly === true }));
  const frontend = FRONTEND_CONTROL_CAPABILITIES.map((c) => ({ id: c.id, readOnly: false }));
  return [...tools, ...frontend];
}

function adminRoutes(): { method: string; path: string }[] {
  const app = createApp(createRouteDeps()) as unknown as { _router: { stack: RouterLayer[] } };
  return listRoutes(app._router.stack).filter((r) => r.path.startsWith("/api/admin/"));
}

function list({ title, items }: { title: string; items: readonly string[] }): void {
  if (items.length === 0) return;
  console.log(`\n${title} (${items.length}):`);
  for (const item of items) console.log(`  ${item}`);
}

function printSummary({ report, toolCount }: { report: ParityReport; toolCount: number }): void {
  console.log(`admin routes: ${report.routes}   tools: ${toolCount}`);
  console.log(`covered: ${report.covered.length}   chatless: ${report.chatless.length}   gap: ${report.gaps.length}   untriaged: ${report.untriaged.length}   unclassified (not in file): ${report.unknownRoutes.length}`);
  list({ title: "UNCLASSIFIED: live routes missing from the file (run --seed)", items: report.unknownRoutes });
  list({ title: "UNTRIAGED", items: report.untriaged });
  list({ title: "STALE: file entries whose route no longer exists", items: report.staleEntries });
  list({ title: "UNKNOWN TOOL IDS", items: report.unknownToolIds.map((u) => `${u.route} -> ${u.toolId}`) });
  list({ title: "BAD CHATLESS REASONS", items: report.badReasons.map((b) => `${b.route}: ${b.reason}`) });
  list({ title: "MALFORMED ENTRIES", items: report.malformed.map((m) => `${m.route}: ${m.why}`) });
  list({ title: "MALFORMED BASE ENTRIES", items: report.malformedBase.map((m) => `${m.route}: ${m.why}`) });
  list({ title: "NEW GAPS", items: report.newGaps });
  list({ title: "NEW OR CHANGED INTENTIONAL EXEMPTIONS", items: report.newIntentional });
  list({ title: "GAPS", items: report.gaps });
}

const baseFile = args.strict || args.base !== undefined
  ? debtAtBase({ root: repoRoot, file: parityRelative }, { baseRef: args.base ?? process.env.TOVU_DEBT_BASE_REF })
  : undefined;
let file = readParityFile();
const routes = adminRoutes();
const tools = await liveTools();
if (args.seed) {
  const validation = validateParityFile({ file });
  if (validation.malformed.length > 0) {
    list({ title: "FIX MALFORMED ENTRIES BEFORE SEEDING", items: validation.malformed.map((m) => `${m.route}: ${m.why}`) });
    process.exit(1);
  }
  file = seedParity({ routes, tools, file: { ...validation.file, _about: validation.file._about ?? ABOUT } });
  mkdirSync(path.dirname(parityFile), { recursive: true });
  writeFileSync(parityFile, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`seeded ${path.relative(repoRoot, parityFile)}`);
}
const report = classifyParity({ routes, toolIds: new Set(tools.map((t) => t.id)), file }, { baseFile });
if (args.json) console.log(JSON.stringify(report, null, 2));
else printSummary({ report, toolCount: tools.length });
process.exit(args.strict && hasProblems(report) ? 1 : 0);
