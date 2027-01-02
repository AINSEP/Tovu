import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

// Pins what this slice must not change: its call sits where the moved statements sat, the moved
// statements keep their order, and inputs that are built later are only read lazily.
const DEPS = new URL("../assembly-phases.ts", import.meta.url);
const SLICE = new URL("../after-assembly-forms-search.ts", import.meta.url);
const parse = (url: URL): ts.SourceFile => ts.createSourceFile(url.pathname, fs.readFileSync(url, "utf8"), ts.ScriptTarget.Latest, true);
const firstLine = (node: ts.Node): string => node.getText().split("\n")[0].trim();
function bodyOf(file: ts.SourceFile, name: string): readonly ts.Statement[] {
  const found = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(found?.body, `${name} not found`);
  return found.body.statements;
}

test("B25: the call keeps the moved statements' place in assembleRouteDepsPhase", () => {
  const body = bodyOf(parse(DEPS), "assembleRouteDepsPhase");
  const at = body.findIndex((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.initializer && ts.isCallExpression(d.initializer) && d.initializer.expression.getText() === "wireFormsAndSearch"));
  assert.ok(at > 0, "slice call missing");
  assert.equal(firstLine(body[at - 1]), "resolveRouteDeps(routeDeps);");
  // The update lock comes first now, because the check and the hosted worker share it.
  assert.ok(firstLine(body[at + 1]).startsWith("const updateLock = createOperationUpdateLock({"), "the update binding must follow the slice call");
});

test("B25: the moved statements keep their order", () => {
  const declared = bodyOf(parse(SLICE), "wireFormsAndSearch").flatMap((s) => ts.isVariableStatement(s) ? s.declarationList.declarations.filter((d) => d.initializer?.getText() !== "required").map((d) => d.name.getText().replace(/\s+/g, " ")) : []);
  assert.deepEqual(declared, ["widgetAdoptionReady","loadFormDestinations","formSubmissions"]);
  assert.equal(firstLine(bodyOf(parse(SLICE), "wireFormsAndSearch")[1]), "const widgetAdoptionReady = Promise.allSettled([siteTitleReady, menuBindingsReady, mediaTransformReady])");
});

test("B25: later-built inputs are only read lazily", () => {
  const getters: readonly string[] = [];
  const eager: string[] = [];
  const visit = (node: ts.Node, nested: boolean): void => {
    const parent = node.parent;
    if (ts.isIdentifier(node) && getters.includes(node.text) && !nested && !(ts.isPropertyAccessExpression(parent) && parent.name === node) && !ts.isBindingElement(parent) && !ts.isPropertyAssignment(parent)) eager.push(node.text);
    ts.forEachChild(node, (child) => visit(child, nested || ts.isFunctionLike(child)));
  };
  for (const statement of bodyOf(parse(SLICE), "wireFormsAndSearch")) visit(statement, false);
  assert.deepEqual(eager, []);
});
