/** Text scan of repository-owned request expressions. Package-owned mutations stay in route parity. */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export type ControlSourceKind = "request" | "adapter" | "invoke" | "frontend" | "context";
export type RequestSource = { id: string; kind: "request" | "adapter" | "invoke"; expression: string; toolId?: string };

const CALL = /\b(createHttp\w*Api|invoke\w*|\w*[rR]equest\w*|fetch|post)\s*(?:<[\s\S]{1,450}?>\s*)?\(/g;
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

/**
 * A query string is not part of an endpoint's identity: `/x?id=${id}` is the endpoint `/x`, so adding
 * a query to an existing call keeps its reviewed control. Only a `?` outside every `${...}` starts the
 * query; a conditional inside an interpolation stays part of the path text.
 */
export function withoutQueryString({ target }: { target: string }, _optional = {}): string {
  let depth = 0;
  for (let index = 0; index < target.length; index += 1) {
    const char = target[index];
    if (depth === 0 && char === "?") return target.slice(0, index);
    // `${` opens an interpolation; inside one, braces nest and `}` closes the innermost.
    if (char === "{" && (depth > 0 || target[index - 1] === "$")) depth += 1;
    if (char === "}" && depth > 0) depth -= 1;
  }
  return target;
}

function readCall({ file, name, expression, args }: { file: string; name: string; expression: string; args: string }, _optional = {}): RequestSource | undefined {
  const method = [...args.matchAll(METHOD)][0]?.[1]?.toUpperCase();
  const toolId = invokedTool({ method, name, args });
  const kind = requestKind({ name, method, toolId, args });
  if (!kind) return undefined;
  const target = (toolId ?? withoutQueryString({ target: locationFor({ expression: args, name }) })).replaceAll("#", "%23");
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
const FOREIGN = /plugin|mcp|frontend[-./]|agentic|\/chat\b|admin-command-surface/i;
const IMPORT = /\b(?:from\s*|import\s*(?:\(\s*)?|require\(\s*)["']([^"']+)["']/g;

/** The browser bridge must not gain a direct tool-dispatch dependency, including side-effect imports. */
export function checkToolInvokeImports({ file, source }: { file: string; source: string }, _optional = {}): string[] {
  const imports = [...source.matchAll(IMPORT)].map(match => match[1]!);
  return imports.filter(name => (ISOLATED.test(file) && FOREIGN.test(name))
    || (CAPABILITY.test(file) && name.includes("tool-invoke")))
    .map(name => `forbidden tool-invoke dependency: ${file} -> ${name}`);
}

const CONTROL_TAG = /^(?:button|input|textarea|select|summary|a|form)$|(?:Button|Input|Select|Toggle|Checkbox|Switch|Radio|Slider|Link|Dropzone|DragHandle|EditorContent|ChatPane|ChatFab|Stepper|Picker|FindBar|Controls?|InfoTip|Menu|MenuItem|TabBar)$/;
const HOST_CONTROLS = new Set([
  "ChatCleanupPanel", "ChatCleanupSelectionActions", "ExecutionTab", "AssistantDaemonRestart", "AdminSubagents",
  "AdminPermanentDeletes", "VisitorAssistantPanel", "VisitorToolsPanel", "ContentAnalysisCard", "PostEditorActions",
  "PostCoverImage", "PostSettingsDialog", "PostEditorViewBar", "LoginScreen", "OwnerRecoverySignInScreen",
  "PasskeySignIn", "TotpSettings", "PasskeySettings", "RecoveryCodesCard", "JiniRecoveryCodesCard", "DockShell", "Media", "MediaProvidersTab", "ExternalProvidersPanel",
  "SiteListToolbar", "AllSitesTabScreen", "SiteTrashTabScreen", "ScrollJumpButtons", "PostEditorNotices",
]);
const CONTROL_ROLE = /^(?:button|checkbox|combobox|link|menuitem|option|radio|slider|switch|tab|textbox|treeitem)$/;
const ACTIONS = new Set([
  "click", "onClick", "onDoubleClick", "onChange", "onInput", "onSubmit", "onSelect", "onToggle", "onDrop",
  "onDragStart", "onKeyDown", "onPointerDown", "onMouseDown", "onPress", "onAction", "onConfirm", "onCancel",
  "onReset", "onClose", "onSave", "onDelete", "onRemove", "onAdd", "onOpen", "onEdit", "onRetry", "onRefresh",
  "onCreate", "onImport", "onExport", "onSend", "onStop", "onUpload", "onDownload", "onConfigChange",
  "onTestConnection", "onDismiss", "onDropCapture", "onCreateWebsite", "onOpenAppearance", "onSelectTab",
  "onCloseTab", "onSelectSection", "onOpenDetails", "onUseExisting", "onPublish", "onDeleteClick",
  "onOpenSettings", "onFiles", "onPlanned",
]);
type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
export type UiControl = { id: string; line: number };

function inert(tag: string, attrs: ts.JsxAttribute[]): boolean {
  if (attrs.some(a => a.name.getText() === "disabled" && !a.initializer)) return true;
  if (tag === "input" && attrs.some(a => a.name.getText() === "readOnly" && !a.initializer) && !attrs.some(a => a.name.getText() === "value")) return true;
  if (tag === "input" && attrs.some(a => a.name.getText() === "type" && a.initializer?.getText().slice(1, -1) === "hidden")) return true;
  return false;
}

function jsxActions(node: Opening): string[] {
  const tag = node.tagName.getText();
  const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
  if (inert(tag, attrs)) return [];
  const hasControlRole = attrs.some(a => a.name.getText() === "role" && a.initializer
    && ts.isStringLiteral(a.initializer) && CONTROL_ROLE.test(a.initializer.text));
  const actions = attrs.filter(a => /^on[A-Z]/.test(a.name.getText())
    && !/^on(?:Error|SiteUpdated|Started|SitesHome|MessagesChange|FolderDropCaptureReady|PageOpen|Refuse|Resolved|Transcript)$/.test(a.name.getText()));
  const interactive = CONTROL_TAG.test(tag) || HOST_CONTROLS.has(tag) || hasControlRole || attrs.some(a => a.name.getText() === "contentEditable");
  if (!interactive && !actions.length) {
    // Tovu owns the mount, even when the controls themselves render in a shared package.
    if (isPanelRegistry(node.getSourceFile().fileName) && /^[A-Z]/.test(tag)
      && !/^(Placeholder|Suspense|SelectedAdminPanel|PanelRouteLoading|IntegrationsRedirect)$/.test(tag)) return [tag];
    return [];
  }
  if (!interactive && actions.every(a => a.initializer?.getText().endsWith("=> event.stopPropagation()}"))) return [];
  // A package component can expose several independent controls through its host callbacks.
  if (/^[A-Z]/.test(tag) && actions.length) return actions.map(a => tag + "." + a.getText());
  const label = ts.isJsxElement(node.parent) ? node.parent.children.filter(ts.isJsxText).map(c => c.text).join("") : "";
  return [node.getText() + label];
}

/** The admin panel registry: `panels.tsx` and the groups split out of it (`panels-commerce.tsx`). */
function isPanelRegistry(file: string): boolean {
  return /\/panels(?:-[\w-]+)?\.tsx$/.test(file);
}

function propertyActions(node: ts.PropertyAssignment, file: string): string[] {
  const key = literalKey({ name: node.name });
  if (file.endsWith("/authentication/model/provider-schemas.ts") && key === "key") return [node.getText()];
  if (key && ACTIONS.has(key)) {
    const owner = node.parent.parent;
    if (ts.isCallExpression(owner) && /^(useContentRefreshSubscription|.*\.subscribe)$/.test(owner.expression.getText())) return [];
    return [node.getText()];
  }
  if (key === "suggestions" && file.startsWith("apps/site-chat/")) return [node.getText()];
  if (isPanelRegistry(file) && key === "id" && ts.isStringLiteral(node.initializer)) return [node.getText()];
  if (file.startsWith("apps/desktop/") && key === "role" && /Menu|close/.test(node.initializer.getText())) return [node.getText()];
  return [];
}

function actionSource(node: ts.Node, file: string): string[] {
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) return jsxActions(node);
  if (ts.isShorthandPropertyAssignment(node) && node.name.text === "ChatPane") return ["ChatPane"];
  if (ts.isPropertyAssignment(node)) return propertyActions(node, file);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    && /\.on(?:click|change|submit|keydown)$/.test(node.left.getText())) return [node.getText()];
  if (!ts.isCallExpression(node)) return [];
  const name = node.expression.getText().split(".").at(-1);
  const [first] = node.arguments;
  if (name && /^(automaticUpdatesMenu|productTelemetryMenu|maximumLiveSiteViewsMenu)$/.test(name)) return [name];
  if (name === "createElement" && first) {
    const tag = ts.isStringLiteral(first) ? first.text : first.getText();
    if (CONTROL_TAG.test(tag) || HOST_CONTROLS.has(tag)) return [node.getText()];
  }
  if (name === "addEventListener" && first && ts.isStringLiteral(first) && /^(click|keydown|drop|submit|hashchange)$/.test(first.text)) return [node.getText()];
  return [];
}

/** Line numbers are diagnostics only. A second identical control must still earn its own mapping. */
export function scanUiControls({ file, source }: { file: string; source: string }, _optional = {}): UiControl[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const seen = new Map<string, number>();
  const controls: UiControl[] = [];
  function visit(node: ts.Node): void {
    for (const action of actionSource(node, file)) {
      const hint = action.match(/^<?[\w.]+/)?.[0].replace("<", "") ?? "control";
      const key = hint + ":" + createHash("sha256").update(action.replace(/\s+/g, " ")).digest("hex").slice(0, 12);
      const index = (seen.get(key) ?? 0) + 1;
      seen.set(key, index);
      const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      controls.push({ id: `${file}#${key}${index > 1 ? "." + index : ""}`, line });
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return controls;
}

export function discoverUiControls({ root }: { root: string }, _optional = {}): UiControl[] {
  const controls: UiControl[] = [];
  for (const app of ["admin", "site-chat", "desktop"]) {
    const folder = `apps/${app}/src`;
    for (const relative of readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })) {
      const file = `${folder}/${relative.split(path.sep).join("/")}`;
      if (!/\.[cm]?[tj]sx?$/.test(file) || /\/__(tests|measurements|fixtures|mocks)__\/|\.(test|spec|stories|d)\./.test(file)) continue;
      const source = readFileSync(path.join(root, file), "utf8");
      controls.push(...scanUiControls({ file, source }));
    }
  }
  return controls;
}
