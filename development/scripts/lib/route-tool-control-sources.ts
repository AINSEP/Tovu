/** Text scan of repository-owned request expressions. Package-owned mutations stay in route parity. */
import { createHash } from "node:crypto";

export type ControlSourceKind = "request" | "adapter" | "invoke" | "frontend" | "context";
export type RequestSource = { id: string; kind: "request" | "adapter" | "invoke"; expression: string; toolId?: string };

const CALL = /\b(createHttp\w*Api|invoke\w*|\w*[rR]equest(?:Once)?|fetch|post)\s*(?:<[\s\S]{1,450}?>\s*)?\(/g;
const METHOD = /\bmethod\s*:\s*["'`](POST|PUT|PATCH|DELETE|CONNECT|OPTIONS|TRACE)["'`]/gi;
const TOOL = /\btoolId\s*:\s*["']([\w.-]+)["']/;
const PATH = /\b(?:path|basePath)\s*:\s*(`[^`]*`|"[^"]*"|'[^']*'|[\w.]+(?:\([^)]*\))?)/;
const QUOTED = /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/;
const SPACE_OR_QUOTED = new RegExp(`(${QUOTED.source})|\\s+`, "g");
const TOKEN = new RegExp(`${QUOTED.source}|/\\*[\\s\\S]*?\\*/|//[^\\n]*|[()]`, "g");

function callEnd({ source, start }: { source: string; start: number }, _optional = {}): number {
  TOKEN.lastIndex = start;
  let depth = 1;
  for (let match = TOKEN.exec(source); match; match = TOKEN.exec(source)) {
    if (match[0] === "(") depth += 1;
    if (match[0] === ")") depth -= 1;
    if (depth === 0) return TOKEN.lastIndex;
  }
  return start;
}

/** The variant hash changes when a call reuses an endpoint with a different body or operation. */
function variantOf({ expression }: { expression: string }, _optional = {}): string {
  const compact = expression.replace(SPACE_OR_QUOTED, (_match, quoted: string | undefined) => quoted ?? "");
  return createHash("sha256").update(compact).digest("hex").slice(0, 12);
}

function locationFor({ expression, name }: { expression: string; name: string }, _optional = {}): string {
  const configured = PATH.exec(expression)?.[1];
  const firstArg = /\(\s*([`"'])/.exec(expression);
  if (configured !== undefined) return configured.replace(/^[`"']|[`"']$/g, "");
  if (firstArg) return QUOTED.exec(expression.slice(firstArg.index + 1))?.[0].slice(1, -1) ?? name;
  return name;
}

function readCall({ file, name, expression, args }: { file: string; name: string; expression: string; args: string }, _optional = {}): RequestSource | undefined {
  const method = [...args.matchAll(METHOD)][0]?.[1]?.toUpperCase();
  const toolId = invokedTool({ method, name, args });
  const kind = requestKind({ name, method, toolId, args });
  if (!kind) return undefined;
  const target = (toolId ?? locationFor({ expression: args, name })).replaceAll("#", "%23");
  return {
    kind, expression,
    id: `${kind}:${file}|${method ?? (kind === "adapter" ? "BIND" : "POST")}|${target}|${variantOf({ expression })}`,
    ...(toolId ? { toolId } : {}),
  };
}

function invokedTool({ method, name, args }: { method: string | undefined; name: string; args: string }, _optional = {}): string | undefined {
  if (method || !name.startsWith("invoke")) return undefined;
  return TOOL.exec(args)?.[1];
}

function requestKind({ name, method, toolId, args }: {
  name: string; method: string | undefined; toolId: string | undefined; args: string;
}, _optional = {}): RequestSource["kind"] | undefined {
  if (name.startsWith("createHttp")) return "adapter";
  if (toolId) return "invoke";
  if (method || (name === "post" && args.includes("body:"))) return "request";
}

/** Grep literal write methods, adapter bindings and literal invoke IDs, ignoring line movement. */
export function scanAdminRequestSites({ file, source }: { file: string; source: string }, _optional = {}): RequestSource[] {
  const sites: RequestSource[] = [];
  const covered = new Set<number>();
  for (const match of source.matchAll(CALL)) {
    if (/\bfunction\s*$/.test(source.slice(Math.max(0, match.index - 16), match.index))) continue;
    const start = match.index + match[0].length;
    const end = callEnd({ source, start });
    const expression = source.slice(match.index, end);
    const site = readCall({ file, name: match[1]!, expression, args: source.slice(start - 1, end) });
    if (!site) continue;
    sites.push(site);
    for (const method of expression.matchAll(METHOD)) covered.add(match.index + method.index);
  }
  // Fail for a literal write in a new wrapper even when its name isn't recognized above.
  for (const match of source.matchAll(METHOD)) {
    if (covered.has(match.index)) continue;
    const expression = source.slice(match.index, source.indexOf("\n", match.index + 1) >>> 0);
    sites.push({ kind: "request", expression, id: `request:${file}|${match[1]!.toUpperCase()}|unresolved|${variantOf({ expression })}` });
  }
  return sites;
}

const ISOLATED = /(?:routes\/tools\/call|lib\/admin-http\/tool-invoke)\.ts$/;
const CAPABILITY = /(?:App\.hooks|admin-live-content|[^/]*(?:frontend-capabilit|capability-executor|frontend-session|agent-page|agent-screenshot)[^/]*)\.[jt]sx?$/i;
const FOREIGN = /plugin|mcp|frontend[-./]|agentic|\/chat\b|byok-tool-surface/i;
const IMPORT = /\b(?:from\s*|import\s*(?:\(\s*)?|require\(\s*)["']([^"']+)["']/g;

/** The browser bridge must not gain a direct tool-dispatch dependency, including side-effect imports. */
export function checkToolInvokeImports({ file, source }: { file: string; source: string }, _optional = {}): string[] {
  const imports = [...source.matchAll(IMPORT)].map(match => match[1]!);
  return imports.filter(name => (ISOLATED.test(file) && FOREIGN.test(name))
    || (CAPABILITY.test(file) && name.includes("tool-invoke")))
    .map(name => `forbidden tool-invoke dependency: ${file} -> ${name}`);
}
