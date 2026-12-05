/** Text scan of repository-owned request expressions. Package-owned mutations stay in route parity. */
import { createHash } from "node:crypto";
import ts from "typescript";

export type ControlSourceKind = "request" | "adapter" | "invoke" | "frontend" | "context";
export type RequestSource = { id: string; kind: "request" | "adapter" | "invoke"; expression: string; toolId?: string };

const CALL = /\b(createHttp\w*Api|invoke\w*|\w*[rR]equest(?:Once)?|fetch|post)\s*(?:<[\s\S]{1,450}?>\s*)?\(/g;
const METHOD = /\bmethod\s*:\s*["'`](POST|PUT|PATCH|DELETE|CONNECT|OPTIONS|TRACE)["'`]/gi;
const TOOL = /\btoolId\s*:\s*["']([\w.-]+)["']/;
const PATH = /\b(?:path|basePath)\s*:\s*(`[^`]*`|"[^"]*"|'[^']*'|[\w.]+(?:\([^)]*\))?)/;
const BODY = /\bbody\s*:/;
const QUOTED = /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/;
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

function objectLiteral({ value }: { value: ts.Expression | undefined }, _optional = {}): ts.ObjectLiteralExpression | undefined {
  return value && ts.isObjectLiteralExpression(value) ? value : undefined;
}

function literalKey({ name }: { name: ts.PropertyName | undefined }, _optional = {}): string | undefined {
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))) return name.text;
}

function propertyValue({ object, key }: { object: ts.ObjectLiteralExpression | undefined; key: string }, _optional = {}): ts.Expression | undefined {
  const property = object?.properties.find(prop => literalKey({ name: prop.name }) === key);
  return property && ts.isPropertyAssignment(property) ? property.initializer : undefined;
}

function unwrapJsonBody({ body }: { body: ts.Expression }, _optional = {}): ts.Expression | undefined {
  if (!ts.isCallExpression(body) || !ts.isPropertyAccessExpression(body.expression)) return body;
  const { expression, name } = body.expression;
  return ts.isIdentifier(expression) && expression.text === "JSON" && name.text === "stringify" ? body.arguments[0] : body;
}

function bodyKeys({ args }: { args: string }, _optional = {}): string[] {
  // Parse only the arguments so nested values and headers cannot contribute body keys.
  const [statement] = ts.createSourceFile("request.ts", `request${args}`, ts.ScriptTarget.Latest).statements;
  if (!statement || !ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return [];
  for (const arg of statement.expression.arguments) {
    const object = objectLiteral({ value: arg });
    const init = objectLiteral({ value: propertyValue({ object, key: "init" }) });
    const body = propertyValue({ object, key: "body" }) ?? propertyValue({ object: init, key: "body" });
    if (!body) continue;
    const literal = objectLiteral({ value: unwrapJsonBody({ body }) });
    const keys = literal?.properties.flatMap(prop => literalKey({ name: prop.name }) ?? []) ?? [];
    return [...new Set(keys)].sort();
  }
  return [];
}

/**
 * The variant hash changes when a call reuses an endpoint with a different body or operation.
 * Only literal body keys or the operation name count, so edits to values and transport options don't reset debt.
 */
function variantOf({ args, operation }: { args: string; operation: string | undefined }, _optional = {}): string {
  return createHash("sha256").update(JSON.stringify(operation ?? bodyKeys({ args }))).digest("hex").slice(0, 12);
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
  const variant = variantOf({ args, operation: kind === "adapter" ? name : toolId });
  return {
    kind, expression,
    id: `${kind}:${file}|${method ?? (kind === "adapter" ? "BIND" : "POST")}|${target}|${variant}`,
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
  if (method || (name === "post" && BODY.test(args))) return "request";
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
    sites.push({ kind: "request", expression, id: `request:${file}|${match[1]!.toUpperCase()}|unresolved|unresolved` });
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
