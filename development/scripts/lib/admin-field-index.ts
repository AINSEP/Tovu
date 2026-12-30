import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validatePageLink } from "@jini-ai/agentic";
import type { AgentNavigationScreen } from "@jini-ai/core/contracts/site/agentic";
import ts from "typescript";
import { locateAdminFieldComponent } from "./admin-field-destinations.js";

type Field = { handle: string; label: string };
type FieldDestination = { screenId: string; path: string; fields: Field[] };
const FIELD_LITERAL = /(["'`])field\1/;
const SOURCE_PATH = /\.(?:js|jsx|ts|tsx)$/;
const FIXTURE_PATH = /(?:^|[/\\])(?:__tests__|__fixtures__|testing)(?:[/\\]|\.)|\.d\.ts$/;

function fieldSourceFiles({ root }: { root: string }, _optional = {}): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" }).filter(file => SOURCE_PATH.test(file) && !FIXTURE_PATH.test(file));
}

function fieldRoots({ repoDir }: { repoDir: string }, _optional = {}) {
  const admin = join(repoDir, "apps/admin");
  const packages = join(admin, "node_modules/@jini-ai");
  return [
    { module: "host", root: join(admin, "src") },
    ...readdirSync(packages, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => ({
      module: name, root: join(packages, name, "dist"),
    })),
  ];
}

function property({ object, name }: { object: ts.Node | undefined; name: string }, _optional = {}): ts.Expression | undefined {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  const found = object.properties.find(prop => prop.name?.getText().replace(/^["']|["']$/g, "") === name);
  if (found && ts.isPropertyAssignment(found)) return found.initializer;
  if (found && ts.isShorthandPropertyAssignment(found)) return found.name;
}

/** Static labels are exact. Dynamic expressions retain their static words and their handle stem. */
function expressionText({ node }: { node?: ts.Expression | undefined }, _optional = {}): string {
  if (!node) return "";
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(" ");
  if (ts.isCallExpression(node)) {
    const [arg] = node.arguments;
    return expressionText({ node: property({ object: arg, name: "key" }) ?? arg });
  }
  if (ts.isBinaryExpression(node)) {
    return [expressionText({ node: node.left }), expressionText({ node: node.right })].filter(Boolean).join(" ");
  }
  if (ts.isIdentifier(node)) return node.text.replace(/([a-z])([A-Z])/g, "$1 $2");
  if (ts.isPropertyAccessExpression(node)) return expressionText({ node: node.name });
  return "";
}

function isFieldRole({ node }: { node: ts.Expression | undefined }): boolean {
  if (!node) return false;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return isFieldRole({ node: node.expression });
  }
  return ts.isStringLiteralLike(node) && node.text === "field";
}

function declaration({ node }: { node: ts.Node }, _optional = {}): Field | undefined {
  if (!ts.isObjectLiteralExpression(node)) return;
  const role = property({ object: node, name: "role" }) ?? property({ object: node, name: "data-agent-role" });
  if (!isFieldRole({ node: role })) return;
  const options = ts.isCallExpression(node.parent) ? node.parent.arguments[0] : undefined;
  const explicit = property({ object: options, name: "handle" }) ?? property({ object: node, name: "data-agent-element" });
  const handle = (expressionText({ node: explicit }) || [property({ object: node, name: "base" }), property({ object: node, name: "action" })]
    .map(part => expressionText({ node: part })).filter(Boolean).join("-")).trim();
  const label = expressionText({ node: property({ object: node, name: "label" }) ?? property({ object: node, name: "data-agent-label" }) }).trim();
  // Controls with runtime-only data still name their owning screen through the component placement.
  return { handle, label };
}

function jsxField({ node }: { node: ts.Node }, _optional = {}): Field | undefined {
  if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
  const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
  const value = (name: string): ts.Expression | undefined => {
    const attr = attributes.find(item => item.name.getText() === name)?.initializer;
    return attr && ts.isJsxExpression(attr) ? attr.expression : attr;
  };
  if (!isFieldRole({ node: value("data-agent-role") })) return;
  const text = (name: string) => expressionText({ node: value(name) });
  return { handle: text("data-agent-element"), label: text("data-agent-label") || text("aria-label") };
}

function extractFields({ name, source }: { name: string; source: string }, _optional = {}): Field[] {
  if (!FIELD_LITERAL.test(source)) return [];
  const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const fields: Field[] = [];
  function visit(node: ts.Node): void {
    const field = declaration({ node }) ?? jsxField({ node });
    if (field) fields.push(field);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return fields;
}

function publishedPath({ screens, screenId, tab }: {
  screens: readonly AgentNavigationScreen[]; screenId: string; tab?: string;
}, _optional = {}): string {
  const screen = screens.find(item => item.id === screenId);
  if (!screen) throw new Error(`The field destination ${screenId} is absent from the admin panel list.`);
  if (tab === undefined) return screen.path;
  return validatePageLink({ screens, path: screen.path, query: { tab } });
}

function addFieldDestinations({ byPath, screens, file, fields }: {
  byPath: Map<string, FieldDestination>; screens: readonly AgentNavigationScreen[]; file: string; fields: Field[];
}, _optional = {}) {
  for (const { screenId, tab } of locateAdminFieldComponent({ file })) {
    const path = publishedPath({ screens, screenId, tab });
    const existing = byPath.get(path);
    if (existing) existing.fields.push(...fields);
    else byPath.set(path, { path, screenId, fields: [...fields] });
  }
}

/** Scans shipped field declarations in the Admin source and pinned UI packages. */
export function buildAdminFieldIndex({ repoDir, screens }: {
  repoDir: string; screens: readonly AgentNavigationScreen[];
}, _optional = {}): FieldDestination[] {
  const byPath = new Map<string, FieldDestination>(screens.map(({ id, path }) => [path, { path, screenId: id, fields: [] }]));
  for (const { module, root } of fieldRoots({ repoDir })) {
    for (const file of fieldSourceFiles({ root })) {
      const fields = extractFields({ name: file, source: readFileSync(join(root, file), "utf8") });
      if (fields.length) addFieldDestinations({ byPath, screens, file: `${module}/${file.replaceAll("\\", "/")}`, fields });
    }
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

export function renderAdminFieldIndex({ repoDir, screens }: Parameters<typeof buildAdminFieldIndex>[0], _optional = {}): string {
  const rows = buildAdminFieldIndex({ repoDir, screens }).map(row => {
    const fields = [...new Map(row.fields.map(field => [JSON.stringify(field), field])).values()]
      .filter(({ label, handle }) => label || handle)
      .sort((a, b) => a.label.localeCompare(b.label) || a.handle.localeCompare(b.handle));
    return [
      `  { screenId: ${JSON.stringify(row.screenId)}, path: ${JSON.stringify(row.path)}, fields: [`,
      ...fields.map(field => `    ${JSON.stringify(field)},`),
      "  ] },",
    ].join("\n");
  });
  return [
    "// Generated by development/scripts/generate-admin-field-index.ts. Do not edit.",
    "export const ADMIN_SCREEN_FIELDS: readonly { screenId: string; path: string; fields: readonly { label: string; handle: string }[] }[] = [",
    ...rows,
    "];",
    "",
  ].join("\n");
}
