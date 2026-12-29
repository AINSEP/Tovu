import Ajv from "ajv";
import { createHash } from "node:crypto";
import type { ControlSourceKind, UiControl } from "./route-tool-control-sources.js";

/**
 * route-tool-parity.ts — pure classifier behind `check-route-tool-parity.ts`.
 *
 * WHY (2026-10-05): the owner found the admin chat could not publish live or delete a form, though
 * the admin UI could, because nothing compared the admin HTTP routes with the chat tool catalog.
 * This module takes the live route list, the live tool ids and the hand-kept mapping file
 * (`development/parity/route-tool-parity.json`) and says which routes are covered by a tool, which
 * are chatless on purpose, which are known gaps, and which nobody has classified yet.
 *
 * The mapping lives in the data file, not in tool metadata: 240+ registrations would churn, and a
 * reviewable JSON diff is what the gate reads.
 *
 * Pure (no app, registry or fs imports) so the unit test drives it with a fake route list and a fake
 * tool list. Generic for any router + tool-registry app; belongs in Jini once extracted.
 */

export interface ParityTool {
  readonly id: string;
  readonly readOnly: boolean;
}

/**
 * One route's classification. Exactly one of the shapes:
 * - `{ tools: ["id", ...] }` (non-empty): covered by those chat tools.
 * - `{ chatless: "<reason>" }`: no chat tool on purpose; the reason comes from {@link CHATLESS_REASONS}.
 * - `{ chatless: "human-act", reason: "<why>", assistedBy: ["id", ...] }`: an authenticated human action.
 * - `{ gap: "<note>" }`: a confirmed gap: the chat should do this but cannot yet.
 * - `{ tools: [] }`: not triaged yet; `--seed` adds `suggested` / `suggestedChatless` hints.
 */
export type ParityEntry = ParityHints & (HumanActParityEntry | OtherParityEntry);

interface ParityHints {
  readonly suggested?: readonly string[];
  readonly suggestedChatless?: string;
  readonly note?: string;
}

interface HumanActParityEntry {
  readonly chatless: "human-act";
  readonly reason: string;
  readonly assistedBy: readonly [string, ...string[]];
  readonly tools?: never;
  readonly gap?: never;
}

interface OtherParityEntry {
  readonly tools?: readonly string[];
  readonly chatless?: Exclude<(typeof CHATLESS_REASONS)[number], "human-act"> | `${(typeof CHATLESS_REASON_PREFIXES)[number]}${string}`;
  readonly gap?: string;
  readonly issue?: string;
  readonly reason?: never;
  readonly assistedBy?: never;
}

export interface ParityFile {
  readonly _about?: string;
  readonly routes: Record<string, ParityEntry>;
  readonly controls?: Record<string, ControlEntry>;
  readonly uiControls?: Record<string, string>;
  readonly knownGaps?: Record<string, string>;
}

/** Fixed reason vocabulary; the last two take a `:<detail>` suffix. */
export const CHATLESS_REASONS = ["auth-session", "ui-only-asset", "streaming-transport", "internal-health", "human-act",
  "binary-ingress", "bytes-download", "inbound-callback", "secret-once"] as const;
export const CHATLESS_REASON_PREFIXES = ["covered-by-generic:", "intentional:"] as const;
const [GENERIC_REASON, INTENTIONAL_REASON] = CHATLESS_REASON_PREFIXES;
const ROUTE_ID = /^[A-Z][A-Z-]* \/\S*$/;

export interface ParityReport {
  readonly routes: number;
  readonly covered: string[];
  readonly chatless: string[];
  readonly gaps: string[];
  readonly untriaged: string[];
  /** Live routes the file does not mention at all (new, unclassified). */
  readonly unknownRoutes: string[];
  /** File entries whose route no longer exists. */
  readonly staleEntries: string[];
  readonly unknownToolIds: { route: string; toolId: string }[];
  readonly badReasons: { route: string; reason: string }[];
  readonly malformed: { route: string; why: string }[];
  readonly controlProblems: string[];
}

export function routeKey(route: { method: string; path: string }): string {
  return `${route.method} ${route.path}`;
}

export function isValidChatlessReason(reason: string): boolean {
  if ((CHATLESS_REASONS as readonly string[]).includes(reason)) return true;
  return CHATLESS_REASON_PREFIXES.some((prefix) => reason.startsWith(prefix) && reason.slice(prefix.length).trim().length > 0);
}

type EntryKind = "covered" | "chatless" | "gap" | "untriaged" | "malformed";

function kindOf(entry: ParityEntry): EntryKind {
  const shapes = [entry.chatless, entry.gap, entry.tools].filter((value) => value !== undefined);
  if (shapes.length !== 1) return "malformed";
  if (entry.chatless !== undefined) return "chatless";
  if (entry.gap !== undefined) return "gap";
  return entry.tools?.length ? "covered" : "untriaged";
}

function emptyReport(routes: number): ParityReport {
  return { routes, covered: [], chatless: [], gaps: [], untriaged: [], unknownRoutes: [], staleEntries: [], unknownToolIds: [], badReasons: [], malformed: [], controlProblems: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isEntryField({ name, value }: { name: string; value: unknown }): boolean {
  switch (name) {
    case "tools":
    case "suggested":
      return Array.isArray(value) && value.every(isNonBlankString);
    case "assistedBy":
      return Array.isArray(value) && value.length > 0 && value.every(isNonBlankString);
    case "issue":
      return isIssue(value);
    case "reason":
    case "gap":
      return isNonBlankString(value);
    case "chatless":
    case "suggestedChatless":
    case "note":
      return typeof value === "string";
    default:
      return false;
  }
}

function isParityEntry(entry: unknown): entry is ParityEntry {
  if (!isRecord(entry) || !Object.entries(entry).every(([name, value]) => isEntryField({ name, value }))) return false;
  if (entry.issue !== undefined && entry.gap === undefined) return false;
  return entry.chatless === "human-act"
    ? entry.reason !== undefined && entry.assistedBy !== undefined
    : entry.reason === undefined && entry.assistedBy === undefined;
}

function parityRoutes(file: unknown): Record<string, unknown> | undefined {
  if (isRecord(file) && isRecord(file.routes)) return file.routes;
  return undefined;
}

function checkEntry({ report, key, entry, toolIds }: {
  report: ParityReport; key: string; entry: unknown; toolIds: ReadonlySet<string>;
}): void {
  if (!isParityEntry(entry)) {
    report.malformed.push({ route: key, why: "expected an entry object with valid parity fields" });
    return;
  }
  const kind = kindOf(entry);
  if (kind === "malformed") {
    report.malformed.push({ route: key, why: "expected exactly one of tools, chatless, or gap" });
    return;
  }
  checkReferences({ report, key, entry, toolIds });
  const bucket = { covered: report.covered, chatless: report.chatless, gap: report.gaps, untriaged: report.untriaged }[kind];
  bucket.push(key);
}

function checkReferences({ report, key, entry, toolIds }: {
  report: ParityReport; key: string; entry: ParityEntry; toolIds: ReadonlySet<string>;
}): void {
  const reason = entry.chatless;
  if (reason !== undefined && !isValidChatlessReason(reason)) {
    report.badReasons.push({ route: key, reason });
    return;
  }
  const generic = reason?.startsWith(GENERIC_REASON) ? [reason.slice(GENERIC_REASON.length)] : [];
  for (const toolId of entry.tools ?? entry.assistedBy ?? generic) {
    if (!toolIds.has(toolId)) report.unknownToolIds.push({ route: key, toolId });
  }
}

interface ParityInput {
  readonly routes: readonly { method: string; path: string }[];
  readonly toolIds: ReadonlySet<string>;
  readonly file: unknown;
  readonly controls?: ControlInput;
}

/**
 * Classifies every live route against the mapping file.
 *
 * @complexity O(r + e·t) for r routes, e entries, t tools per entry.
 */
export function classifyParity(required: ParityInput): ParityReport {
  const live = new Set(required.routes.map(routeKey));
  const report = emptyReport(live.size);
  const entries = parityRoutes(required.file);
  if (!entries) {
    report.malformed.push({ route: "routes", why: "expected a routes object" });
    return report;
  }
  for (const key of live) {
    if (!Object.hasOwn(entries, key)) report.unknownRoutes.push(key);
    else checkEntry({ report, key, entry: entries[key], toolIds: required.toolIds });
  }
  for (const key of Object.keys(entries)) {
    if (!live.has(key)) report.staleEntries.push(key);
  }
  if (required.controls) report.controlProblems.push(...controlProblems({ ...required.controls, file: required.file, routes: entries }));
  return report;
}

/** True when the existing report flags mapping errors. Strict mode also blocks untriaged routes and new debt. */
export function hasProblems(report: ParityReport): boolean {
  return report.unknownRoutes.length + report.staleEntries.length + report.unknownToolIds.length + report.badReasons.length + report.malformed.length + report.controlProblems.length > 0;
}

function isBaseEntry(entry: unknown): entry is ParityEntry {
  return isParityEntry(entry) && kindOf(entry) !== "malformed"
    && (entry.chatless === undefined || isValidChatlessReason(entry.chatless));
}

function baseDebt(base: unknown): { gaps: Set<string>; intentional: Set<string>; problems: string[] } {
  const debt: ReturnType<typeof baseDebt> = { gaps: new Set(), intentional: new Set(), problems: [] };
  const entries = parityRoutes(base);
  if (!entries) {
    debt.problems.push("Base parity file must contain a routes object");
    return debt;
  }
  // Base routes and tools can disappear in the candidate, so validate the base without the live catalog.
  for (const [key, entry] of Object.entries(entries)) {
    if (!ROUTE_ID.test(key) || !isBaseEntry(entry)) {
      debt.problems.push(`Invalid base parity entry: ${key}`);
      continue;
    }
    if (entry.gap !== undefined) debt.gaps.add(key);
    if (entry.chatless?.startsWith(INTENTIONAL_REASON)) debt.intentional.add(key);
  }
  return debt;
}

function liveProblems(report: ParityReport): string[] {
  return [
    ...report.controlProblems,
    ...report.unknownRoutes.map((key) => `unclassified route: ${key}`),
    ...report.untriaged.map((key) => `untriaged route: ${key}`),
    ...report.staleEntries.map((key) => `stale entry: ${key}`),
    ...report.unknownToolIds.map(({ route, toolId }) => `unknown tool ID: ${route} -> ${toolId}`),
    ...report.badReasons.map(({ route, reason }) => `invalid chatless reason: ${route}: ${reason}`),
    ...report.malformed.map(({ route, why }) => `malformed entry: ${route}: ${why}`),
  ];
}

function isIntentionalExemption(entry: unknown): boolean {
  return isRecord(entry) && typeof entry.chatless === "string"
    && entry.chatless.startsWith(INTENTIONAL_REASON) && isValidChatlessReason(entry.chatless);
}

/** Each debt bucket is a subset of the corresponding exact route IDs at the trusted base. */
export function checkStrictParity(required: ParityInput & { readonly base: unknown }): { report: ParityReport; problems: string[] } {
  const report = classifyParity(required);
  const debt = baseDebt(required.base);
  const problems = [...liveProblems(report), ...debt.problems];
  if (debt.problems.length) return { report, problems };

  const entries = parityRoutes(required.file);
  for (const key of report.gaps) {
    const entry = entries?.[key];
    if (debt.gaps.has(key) && routeIssueUnchanged({ entry, base: parityRoutes(required.base)?.[key] })) continue;
    if (debt.intentional.has(key) && isRecord(entry) && isIssue(entry.issue)) continue;
    problems.push(`new gap: ${key}`);
  }
  for (const key of report.chatless) {
    if (!debt.intentional.has(key) && isIntentionalExemption(entries?.[key])) {
      problems.push(`new intentional exemption: ${key}`);
    }
  }
  if (required.controls?.ui) problems.push(...uiDebtProblems(required));
  if (required.controls) problems.push(...controlDebtProblems({ file: required.file, base: required.base }));
  return { report, problems };
}

function routeIssueUnchanged({ entry, base }: { entry: unknown; base: unknown }, _optional = {}): boolean {
  return !isRecord(base) || base.issue === undefined || (isRecord(entry) && entry.issue === base.issue);
}

// ---------------------------------------------------------------------------------------------
// Seeding: heuristic suggestions for untriaged routes. A suggestion is a triage hint only; it never
// counts as coverage until a human (or the P2 triage job) moves it into `tools`.

// `system` is a namespace, not a feature: `/system/sites/...` belongs to the `sites_*` tools.
const ROUTE_NOISE = new Set(["api", "admin", "v1", "workspaces", "system"]);
const DELETE_WORDS = new Set(["delete", "trash", "purge", "remove", "tombstone", "uninstall", "archive", "disconnect", "revoke"]);
const UPDATE_WORDS = new Set(["update", "set", "edit", "write", "rename"]);
const CREATE_WORDS = new Set(["create", "upload", "install", "import", "save", "define"]);

export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith("ses") && w.length > 4) return w.slice(0, -2);
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);
  return w;
}

/** Path segments that are neither params nor noise, in order. */
function literalSegments(path: string): string[] {
  return path.split("/").filter((seg) => seg !== "" && !seg.startsWith(":") && !ROUTE_NOISE.has(seg));
}

function segmentWords(seg: string): string[] {
  return seg.split(/[-_.]/).filter((w) => w !== "").map(stem);
}

/** Literal path words, params and noise dropped, kebab segments split, stemmed. */
export function routeTokens(path: string): string[] {
  return literalSegments(path).flatMap(segmentWords);
}

/**
 * Route features whose tools carry another name (`/integrations/subscriptions` is `webhooks_*`,
 * `/recovery/restore/*` is `backup_*`). Extend when a seed shows a whole feature with no hint.
 */
const FEATURE_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ["integration", ["webhook"]],
  ["recovery", ["backup"]],
]);

export function toolTokens(toolId: string): Set<string> {
  return new Set(toolId.split(/[_.]/).filter((w) => w !== "").map(stem));
}

function intersects(tokens: ReadonlySet<string>, words: ReadonlySet<string>): boolean {
  for (const t of tokens) if (words.has(t)) return true;
  return false;
}

function verbBonus(method: string, lastWord: string, tool: ParityTool, tokens: ReadonlySet<string>): number {
  if (method === "GET") return tool.readOnly ? 2 : -2;
  if (tool.readOnly) return -2;
  // A delete with no delete-word tool is a gap, not a near-miss: never suggest `create` for it.
  if (method === "DELETE" || DELETE_WORDS.has(lastWord)) return intersects(tokens, DELETE_WORDS) ? 2 : -2;
  return writeVerbBonus({ method, tokens });
}

function writeVerbBonus({ method, tokens }: { method: string; tokens: ReadonlySet<string> }, _options = {}): number {
  const words = method === "PUT" || method === "PATCH" ? UPDATE_WORDS : CREATE_WORDS;
  return intersects(tokens, words) ? 1 : 0;
}

/**
 * Scores one tool for one route. 0 unless the tool id names the route's feature (a word of its first
 * literal segment, or an alias), so a suggestion never crosses features; and 0 unless it also shares
 * a word with the rest of the path when there is one, so `/forms/:id/schema` is not offered every
 * `forms_*` tool.
 */
export function scoreTool(route: { method: string; path: string }, tool: ParityTool): number {
  const tokens = toolTokens(tool.id);
  const [feature = "", ...rest] = literalSegments(route.path);
  const featureWords = segmentWords(feature).flatMap((w) => [w, ...(FEATURE_ALIASES.get(w) ?? [])]);
  if (!featureWords.some((w) => tokens.has(w))) return 0;
  const restWords = rest.flatMap(segmentWords);
  const restOverlap = new Set(restWords.filter((w) => tokens.has(w))).size;
  if (restWords.length > 0 && restOverlap === 0) return 0;
  const lastWord = restWords[restWords.length - 1] ?? "";
  // A literal last segment is usually the action verb (`.../revert`, `.../approve`): weigh it up.
  const lastIsAction = !route.path.split("/").pop()!.startsWith(":") && tokens.has(lastWord);
  return 1 + restOverlap + verbBonus(route.method, lastWord, tool, tokens) + (lastIsAction ? 2 : 0);
}

/** Up to `limit` tool ids, best first, each scoring at least 2. */
export function suggestTools(route: { method: string; path: string }, tools: readonly ParityTool[], limit = 3): string[] {
  return tools
    .map((tool) => ({ id: tool.id, score: scoreTool(route, tool) }))
    .filter((s) => s.score >= 2)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((s) => s.id);
}

/** A chatless reason only for shapes that are never a site-owner action. */
export function suggestChatless(route: { method: string; path: string }): string | undefined {
  if (/\/auth\/|\/session(s)?(\/|$)|\/boot-session/.test(route.path)) return "auth-session";
  if (/\/(stream|events)(\/|$)/.test(route.path)) return "streaming-transport";
  return undefined;
}

function seedEntry(route: { method: string; path: string }, tools: readonly ParityTool[]): ParityEntry {
  const suggested = suggestTools(route, tools);
  const suggestedChatless = suggestChatless(route);
  return { tools: [], ...(suggested.length > 0 ? { suggested } : {}), ...(suggestedChatless ? { suggestedChatless } : {}) };
}

/**
 * Returns the file with every live route present: classified entries are kept untouched, untriaged
 * ones get fresh suggestions, missing routes are added untriaged. Stale entries are kept (and
 * reported by {@link classifyParity}) so a removed route is a reviewed deletion, not a silent one.
 * Keys are sorted for stable diffs.
 */
export function seedParity(required: { routes: readonly { method: string; path: string }[]; tools: readonly ParityTool[]; file: ParityFile }): ParityFile {
  const next: Record<string, ParityEntry> = { ...required.file.routes };
  for (const route of required.routes) {
    const key = routeKey(route);
    const existing = next[key];
    if (existing === undefined || (isParityEntry(existing) && kindOf(existing) === "untriaged")) {
      next[key] = { ...seedEntry(route, required.tools), ...(existing?.note ? { note: existing.note } : {}) };
    }
  }
  const sorted: Record<string, ParityEntry> = {};
  for (const key of Object.keys(next).sort(compareKeys)) sorted[key] = next[key]!;
  return { ...required.file, routes: sorted };
}

/** Path first, then method, so all verbs of one path sit together. */
function compareKeys(a: string, b: string): number {
  const [ma, pa] = splitKey(a);
  const [mb, pb] = splitKey(b);
  return pa.localeCompare(pb) || ma.localeCompare(mb);
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf(" ");
  return [key.slice(0, i), key.slice(i + 1)];
}

type ControlSurface = "server" | "frontend";
type ContextCoverage = "route" | "entity" | "selection";
type Watch = "ineligible" | "needs-binding" | "protected-needs-binding";
type Transport = "legacy" | "exempt" | "invoke";
type ControlEntry = {
  action?: string;
  review?: string;
  watch: Watch;
  transport?: Transport;
  context?: ContextCoverage;
  toolId?: string;
  input?: Record<string, unknown>;
  surface?: ControlSurface;
  issue?: string;
  gap?: string;
  chatless?: string;
  reason?: string;
  assistedBy?: readonly string[];
  routes?: readonly string[];
};
type ControlTool = { surfaces: readonly string[]; inputSchema?: unknown };
type ControlInput = {
  ui?: {
    controls: readonly UiControl[];
    audit: string;
    desktopTools: ReadonlySet<string>;
  };
  sources: ReadonlyMap<string, ControlSourceKind>;
  tools: ReadonlyMap<string, ControlTool>;
  contexts?: ReadonlyMap<string, ContextCoverage>;
  invokeIds?: ReadonlyMap<string, string>;
  discoveryProblems?: readonly string[];
};

const ISSUE = /^TOVU-PARITY-[A-Z0-9-]+$/;
const WATCH = new Set(["ineligible", "needs-binding", "protected-needs-binding"]);
const TRANSPORT = new Set(["legacy", "exempt", "invoke"]);
const TRANSPORT_EXEMPTIONS = new Set(["auth-session", "internal-health", "streaming-transport",
  "binary-ingress", "bytes-download", "inbound-callback", "secret-once", "human-act"]);

function isIssue(value: unknown): value is string {
  return typeof value === "string" && ISSUE.test(value);
}

function parityControls(file: unknown): Record<string, unknown> | undefined {
  return isRecord(file) && isRecord(file.controls) ? file.controls : undefined;
}

function sourceIdOf(id: string): string {
  return id.split("#", 1)[0]!;
}

function controlProblems({ file, routes, sources, ...input }: ControlInput & {
  file: unknown; routes: Record<string, unknown>;
}, _optional = {}): string[] {
  const controls = parityControls(file);
  if (!controls) return ["Expected a controls object in the parity file"];
  const problems = [...(input.discoveryProblems ?? [])];
  if (input.ui) problems.push(...uiProblems({ file, ui: input.ui, tools: input.tools }));
  const recorded = new Set(Object.keys(controls).map(sourceIdOf));
  for (const source of sources.keys()) if (!recorded.has(source)) problems.push(`missing control: ${source}`);
  for (const [id, entry] of Object.entries(controls)) {
    const source = sourceIdOf(id);
    const kind = sources.get(source);
    if (!kind) { problems.push(`stale control: ${id}`); continue; }
    if (!isRecord(entry)) { problems.push(`invalid control: ${id}`); continue; }
    for (const problem of controlEntryProblems({ entry, source, kind, routes, ...input })) {
      problems.push(`${problem}: ${id}`);
    }
  }
  return problems;
}

function controlEntryProblems({ entry, source, kind, routes, tools, contexts, invokeIds }: Omit<ControlInput, "sources"> & {
  entry: Record<string, unknown>; source: string; kind: ControlSourceKind; routes: Record<string, unknown>;
}, _optional = {}): string[] {
  const problems: string[] = [];
  if (!WATCH.has(entry.watch as string)) problems.push("missing or invalid watch classification");
  if (!transportMatches({ entry, kind })) problems.push("invalid write transport");
  if (kind === "context" && !contextMatches({ entry, expected: contexts?.get(source) })) problems.push("invalid context coverage");
  const shapes = [entry.toolId, entry.gap, entry.chatless, entry.routes].filter(value => value !== undefined);
  if (shapes.length !== 1) return [...problems, "expected one control classification"];
  const problem = controlCoverageProblem({ entry, kind, source, tools, routes, expectedToolId: invokeIds?.get(source) });
  return problem ? [...problems, problem] : problems;
}

function transportMatches({ entry, kind }: { entry: Record<string, unknown>; kind: ControlSourceKind }, _optional = {}): boolean {
  if (kind === "invoke") return entry.transport === "invoke" && entry.surface === "server";
  if (kind !== "request" && kind !== "adapter") return entry.transport === undefined;
  if (entry.transport === "legacy") return true;
  return kind === "request" && entry.transport === "exempt"
    && TRANSPORT_EXEMPTIONS.has(entry.chatless as string) && isIssue(entry.review);
}

function contextMatches({ entry, expected }: { entry: Record<string, unknown>; expected: ContextCoverage | undefined }, _optional = {}): boolean {
  return expected !== undefined && entry.context === expected
    && (entry.toolId === "get_page_context" || isIssue(entry.issue));
}

function controlCoverageProblem({ entry, kind, source, tools, routes, expectedToolId }: {
  entry: Record<string, unknown>; kind: ControlSourceKind; source: string;
  tools: ControlInput["tools"]; routes: Record<string, unknown>; expectedToolId: string | undefined;
}, _optional = {}): string | undefined {
  if (entry.toolId !== undefined) return callableProblem({ entry, tools, expectedToolId: expectedToolId ?? (kind === "frontend" ? source.slice("frontend:".length) : undefined) });
  if (kind === "invoke" || kind === "frontend") return "expected a callable tool variant";
  if (entry.gap !== undefined) return isNonBlankString(entry.gap) && isIssue(entry.issue) ? undefined : "control gap needs an issue ID and reason";
  if (entry.routes !== undefined) return routeCoverageProblem({ entry, kind, routes });
  return exemptionProblem({ entry, tools });
}

function routeCoverageProblem({ entry, kind, routes }: {
  entry: Record<string, unknown>; kind: ControlSourceKind; routes: Record<string, unknown>;
}, _optional = {}): string | undefined {
  if (kind === "adapter" && Array.isArray(entry.routes) && entry.routes.length
    && entry.routes.every(id => typeof id === "string" && liveRouteReference({ entry: routes[id] }))) return undefined;
  return "adapter needs live route parity references";
}

function liveRouteReference({ entry }: { entry: unknown }, _optional = {}): boolean {
  return isBaseEntry(entry) && kindOf(entry) !== "untriaged";
}

function exemptionProblem({ entry, tools }: { entry: Record<string, unknown>; tools: ControlInput["tools"] }, _optional = {}): string | undefined {
  const chatless = entry.chatless;
  if (typeof chatless !== "string" || !isValidChatlessReason(chatless) || chatless.startsWith(INTENTIONAL_REASON)
    || !isNonBlankString(entry.reason)) return "invalid control exemption";
  if (chatless.startsWith(GENERIC_REASON) && !tools.has(chatless.slice(GENERIC_REASON.length))) return "unknown exemption tool";
  const links = entry.assistedBy;
  if (links === undefined && chatless !== "human-act") return undefined;
  if (!Array.isArray(links) || links.length === 0 || !links.every(id => typeof id === "string" && tools.has(id))) {
    return "invalid assistedBy tools";
  }
}

const schemaValidator = new Ajv({ validateSchema: false });

function callableProblem({ entry, tools, expectedToolId }: {
  entry: Record<string, unknown>; tools: ControlInput["tools"]; expectedToolId: string | undefined;
}, _optional = {}): string | undefined {
  if (typeof entry.toolId !== "string" || (expectedToolId && entry.toolId !== expectedToolId)) return "wrong callable tool";
  const descriptor = tools.get(entry.toolId);
  if (!descriptor?.surfaces.includes(entry.surface as string)) return "tool not exposed on intended surface";
  if (!matchesDescriptor({ schema: descriptor.inputSchema, input: entry.input })) return "unsupported input variant";
}

function matchesDescriptor({ schema, input }: { schema: unknown; input: unknown }, _optional = {}): boolean {
  if (!isRecord(schema) || !isRecord(input)) return false;
  try {
    return schemaValidator.validate(schema, input) === true;
  } catch {
    return false;
  }
}

// SHA256 of the explicitly reviewed T2/T3 control snapshot (IDs from method + path + body keys).
const REVIEWED_INITIAL_CONTROLS = "1b3b6ba624aed8fb1341e67467653c98c566c8f49b4dc8892530792669a91ae2";

function controlDebtProblems({ file, base }: { file: unknown; base: unknown }, _optional = {}): string[] {
  const current = parityControls(file);
  if (!current) return [];
  const trusted = parityControls(base);
  if (!trusted) {
    // SHA256 of the explicitly reviewed T2/T3 snapshot, consulted only before controls land on base.
    // The first reviewed snapshot may introduce debt only once. Later runs use the trusted base.
    // Only the exact reviewed snapshot passes, and only while base has no controls; dead once controls are on main.
    const digest = createHash("sha256").update(JSON.stringify(current)).digest("hex");
    return digest === REVIEWED_INITIAL_CONTROLS && isRecord(base) && !Object.hasOwn(base, "controls")
      ? [] : ["Base parity file must contain reviewed controls"];
  }
  const problems = [...validateBaseControls({ trusted }), ...legacyTransportProblems({ current, trusted })];
  for (const [id, entry] of Object.entries(current)) {
    if (!isRecord(entry)) continue;
    const previous = trusted[id];
    if (entry.gap !== undefined && (!isRecord(previous) || previous.issue !== entry.issue)) problems.push(`new control gap: ${id}`);
  }
  return problems;
}

function validateBaseControls({ trusted }: { trusted: Record<string, unknown> }, _optional = {}): string[] {
  return Object.entries(trusted).flatMap(([id, entry]) => {
    if (!isRecord(entry) || !WATCH.has(entry.watch as string)) return [`Invalid base control entry: ${id}`];
    if (entry.gap !== undefined && !isIssue(entry.issue)) return [`Invalid base control issue: ${id}`];
    if (entry.transport !== undefined && !TRANSPORT.has(entry.transport as string)) return [`Invalid base control transport: ${id}`];
    return [];
  });
}

const EMPTY_BODY_KEY_HASH = createHash("sha256").update("[]").digest("hex").slice(0, 12);

function legacyTransportCounts({ controls }: { controls: Record<string, unknown> }, _optional = {}): Map<string, number> {
  const sourcesByGroup = new Map<string, Set<string>>();
  for (const [id, entry] of Object.entries(controls)) {
    if (!isRecord(entry) || entry.transport !== "legacy") continue;
    const source = sourceIdOf(id);
    // The trailing variant already fingerprints sorted literal body keys. File and path text can change independently.
    const [, method, ...targetAndVariant] = source.split("|");
    const variant = targetAndVariant.at(-1);
    // Bindings fingerprint their adapter operation instead, and unresolved calls have no discovered literal keys.
    const bodyKeyHash = id.startsWith("adapter:") || variant === "unresolved" ? EMPTY_BODY_KEY_HASH : variant;
    const group = `${method}|${bodyKeyHash}`;
    // Splitting or merging action rows must not change the legacy call count.
    const sources = sourcesByGroup.get(group) ?? new Set<string>();
    sources.add(source);
    sourcesByGroup.set(group, sources);
  }
  return new Map([...sourcesByGroup].map(([group, sources]) => [group, sources.size]));
}

function legacyTransportProblems({ current, trusted }: {
  current: Record<string, unknown>; trusted: Record<string, unknown>;
}, _optional = {}): string[] {
  const allowed = legacyTransportCounts({ controls: trusted });
  const problems: string[] = [];
  for (const [group, count] of legacyTransportCounts({ controls: current })) {
    const previous = allowed.get(group) ?? 0;
    if (count > previous) problems.push(`new legacy transport: ${group} (base ${previous}, live ${count})`);
  }
  return problems;
}

type UiInventory = NonNullable<ControlInput["ui"]>;
const HUMAN_ACT = /^chatless:(password|otp|credential|signature|permission|consent) .+\S$/;

function uiToolAvailable({ id, category, ui, tools }: {
  id: string; category: string; ui: UiInventory; tools: ControlInput["tools"];
}): boolean {
  const name = category.slice("tool:".length);
  if (id.startsWith("apps/desktop/")) return ui.desktopTools.has(name);
  // The public page channel explicitly excludes the private widget. Never borrow admin verbs.
  return id.startsWith("apps/admin/") && Boolean(tools.get(name)?.surfaces.length);
}

function matchesGapRow({ id, ref, rows }: { id: string; ref: unknown; rows: ReadonlyMap<string, string> }): boolean {
  const source = /^apps\/(admin|site-chat|desktop)\/src\/([^#]+)#/.exec(id);
  if (!source || typeof ref !== "string" || !ref.startsWith(source[1]![0]!.toUpperCase())) return false;
  const cells = rows.get(ref)?.split("|");
  return cells?.[2]?.trim() === "MISSING" && Boolean(cells[0]?.includes("`" + source[2] + ":"));
}

function uiProblems({ file, ui, tools }: { file: unknown; ui: UiInventory; tools: ControlInput["tools"] }): string[] {
  if (!isRecord(file) || !isRecord(file.uiControls) || !isRecord(file.knownGaps)) return ["Expected uiControls and knownGaps objects"];
  const { uiControls, knownGaps } = file;
  const live = new Set(ui.controls.map(item => item.id));
  const problems: string[] = [];
  for (const id of [...Object.keys(uiControls), ...Object.keys(knownGaps)]) {
    if (!live.has(id)) problems.push(`stale UI control: ${id}`);
  }
  const rows = new Map<string, string>();
  for (const [, ref, row] of ui.audit.matchAll(/^\| ([ASD]\d+) (.*)$/gm)) {
    if (rows.has(ref!)) problems.push(`duplicate audit row: ${ref}`);
    rows.set(ref!, row!);
  }
  for (const { id, line } of ui.controls) {
    const where = `${id} (line ${line})`;
    if (Object.hasOwn(knownGaps, id)) {
      if (!matchesGapRow({ id, ref: knownGaps[id], rows })) problems.push(`invalid audit row: ${where}`);
      if (Object.hasOwn(uiControls, id)) problems.push(`conflicting UI classifications: ${where}`);
      continue;
    }
    const category = uiControls[id];
    if (!isNonBlankString(category)) problems.push(`missing UI control: ${where}`);
    else if (category.startsWith("tool:")) {
      if (!uiToolAvailable({ id, category, ui, tools })) problems.push(`unavailable UI tool: ${where} -> ${category}`);
    } else if (!HUMAN_ACT.test(category)) problems.push(`invalid UI category or human reason: ${where}`);
  }
  return problems;
}

// Count legacy gaps by audit row on surfaces outside the admin.
// JSX edits change control fingerprints without necessarily adding an uncovered action.
function uiGapCounts(gaps: Record<string, unknown>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [id, ref] of Object.entries(gaps)) {
    // Admin debt is tracked by the discovered source fingerprint so it cannot fund a new control.
    if (id.startsWith("apps/admin/")) continue;
    if (typeof ref === "string") counts.set(ref, (counts.get(ref) ?? 0) + 1);
  }
  return counts;
}

function uiDebtProblems({ file, base }: { file: unknown; base: unknown }): string[] {
  if (!isRecord(file) || !isRecord(file.knownGaps)) return [];
  if (isRecord(base) && !Object.hasOwn(base, "knownGaps") && !Object.hasOwn(base, "uiControls")) return [];
  if (!isRecord(base) || !isRecord(base.knownGaps)) return ["Base parity file must contain reviewed UI gaps"];

  const allowed = uiGapCounts(base.knownGaps);
  const problems = adminUiGapProblems({ current: file.knownGaps, base: base.knownGaps });
  for (const [ref, count] of uiGapCounts(file.knownGaps)) {
    const previous = allowed.get(ref) ?? 0;
    if (count > previous) problems.push(`new UI gap: ${ref} (base ${previous}, live ${count})`);
  }
  return problems;
}

/** A new control cannot inherit the allowance of a different control in the same audit row. */
function adminUiGapProblems({ current, base }: { current: Record<string, unknown>; base: Record<string, unknown> }, _optional = {}): string[] {
  return Object.entries(current)
    .filter(([id, row]) => id.startsWith("apps/admin/") && base[id] !== row)
    .map(([id, row]) => `new UI gap: ${id} (audit row ${String(row)})`);
}
