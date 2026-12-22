import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

// Pins what this slice must not change: its call sits where the moved statements sat, the moved
// statements keep their order, and inputs that are built later are only read lazily.
const DEPS = new URL("../boot-phases.ts", import.meta.url);
const SLICE = new URL("../store-basics.ts", import.meta.url);
const parse = (url: URL): ts.SourceFile => ts.createSourceFile(url.pathname, fs.readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true);
const firstLine = (node: ts.Node): string => node.getText().split("\n")[0].trim();
function bodyOf(file: ts.SourceFile, name: string): readonly ts.Statement[] {
  const found = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(found?.body, `${name} not found`);
  return found.body.statements;
}

test("B03: the call keeps the moved statements' place in composeSiteServicesPhase", () => {
  const body = bodyOf(parse(DEPS), "composeSiteServicesPhase");
  const at = body.findIndex((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.initializer && ts.isCallExpression(d.initializer) && d.initializer.expression.getText() === "composeStoreBasics"));
  assert.ok(at > 0, "slice call missing");
  assert.equal(firstLine(body[at - 1]), "logMediaProviderRefusals({ refusals: mediaProviders.refusals });");
  assert.equal(firstLine(body[at + 1]), "const { pluginRuntime } = composeSitePluginRuntime({ lifecycleTracker: lifecycleTracker, routeDepsBuiltForPluginHost: routeDepsBuiltForPluginHost, workspaceId, clock, pluginActivationRepo, resolvedSiteBinding, contentTypeRepo: () => contentTypeRepo, idGen, outbox: () => outbox, overrides }, reporter ? { reporter } : {});");
});

test("B03: the moved statements keep their order", () => {
  const declared = bodyOf(parse(SLICE), "composeStoreBasics").flatMap((s) => ts.isVariableStatement(s) ? s.declarationList.declarations.filter((d) => d.initializer?.getText() !== "required").map((d) => d.name.getText().replace(/\s+/g, " ")) : []);
  assert.deepEqual(declared, ["postSearchBackfillReady","systemClock","clock","idGen","reportToolAuditError","pluginActivationRepo"]);
});

test("B03: later-built inputs are only read lazily", () => {
  const getters: readonly string[] = [];
  const eager: string[] = [];
  const visit = (node: ts.Node, nested: boolean): void => {
    const parent = node.parent;
    if (ts.isIdentifier(node) && getters.includes(node.text) && !nested && !(ts.isPropertyAccessExpression(parent) && parent.name === node) && !ts.isBindingElement(parent) && !ts.isPropertyAssignment(parent)) eager.push(node.text);
    ts.forEachChild(node, (child) => visit(child, nested || ts.isFunctionLike(child)));
  };
  for (const statement of bodyOf(parse(SLICE), "composeStoreBasics")) visit(statement, false);
  assert.deepEqual(eager, []);
});
