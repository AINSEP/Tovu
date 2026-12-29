import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

import { adminPanelsLiteral, unwrap } from "./admin-panels-literal.js";

/** What a journey needs to know about one panel. */
export interface PanelDeclaration { id: string; label: string; soon: boolean }

/** `panels.tsx` plus the two modules its spreads take panels or a flag from. */
export interface PanelSources { panels: ts.SourceFile; commerce: ts.SourceFile; routines: ts.SourceFile }

const squeeze = (node: ts.Node | undefined) => node?.getText().replace(/\s/g, "");

function property(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const member = object.properties.find((candidate) => ts.isPropertyAssignment(candidate) && candidate.name.getText() === name);
  return member && ts.isPropertyAssignment(member) ? member.initializer : undefined;
}

function fromObject(element: ts.Expression): PanelDeclaration {
  if (!ts.isObjectLiteralExpression(element)) throw new Error("Unrecognized panel declaration; refusing to silently lose coverage.");
  const id = property(element, "id");
  if (!id || !ts.isStringLiteral(id)) throw new Error("Panel id must be a string literal.");
  const nav = property(element, "nav");
  const label = nav && ts.isObjectLiteralExpression(nav) ? property(nav, "label") : undefined;
  const soon = nav && ts.isObjectLiteralExpression(nav) ? property(nav, "soon") : undefined;
  return { id: id.text, label: label && ts.isStringLiteral(label) ? label.text : id.text, soon: soon?.kind === ts.SyntaxKind.TrueKeyword };
}

function topLevelValue(source: ts.SourceFile, name: string): ts.Expression {
  const declaration = source.statements.filter(ts.isVariableStatement).flatMap((statement) => [...statement.declarationList.declarations])
    .find((candidate) => candidate.name.getText() === name);
  if (!declaration?.initializer) throw new Error(`${name} not found in ${source.fileName}; update the admin panel manifest reader.`);
  return unwrap(declaration.initializer);
}

/** What `routinesPanelsFor` returns when on; its body must be the off guard and one literal array. */
function routinePanels({ panels, routines }: PanelSources): PanelDeclaration[] {
  const factory = panels.statements.filter(ts.isFunctionDeclaration).find((candidate) => candidate.name?.text === "routinesPanelsFor");
  const [gate, result, ...rest] = factory?.body?.statements ?? [];
  if (squeeze(gate) !== "if(!enabled)return[];" || rest.length || !result || !ts.isReturnStatement(result) || !result.expression
    || !ts.isArrayLiteralExpression(result.expression)) {
    throw new Error(`routinesPanelsFor in ${panels.fileName} changed shape; update the admin panel manifest reader.`);
  }
  const flag = topLevelValue(routines, "ROUTINES_RELEASE_ENABLED").kind;
  if (flag !== ts.SyntaxKind.TrueKeyword && flag !== ts.SyntaxKind.FalseKeyword) throw new Error("ROUTINES_RELEASE_ENABLED must be a literal boolean.");
  return flag === ts.SyntaxKind.TrueKeyword ? result.expression.elements.map(fromObject) : [];
}

function commercePanels({ commerce }: PanelSources): PanelDeclaration[] {
  const list = topLevelValue(commerce, "COMMERCE_PANELS");
  if (!ts.isArrayLiteralExpression(list)) throw new Error("COMMERCE_PANELS must be a literal array.");
  return list.elements.map(fromObject);
}

/** The redirect aliases: a literal `[id, …]` table mapped to panels that keep the id and have no nav. */
function aliasPanels(spread: ts.Expression): PanelDeclaration[] {
  const fail = () => new Error(`Unrecognized panel spread ${spread.getText().slice(0, 80)}; refusing to silently lose coverage.`);
  if (!ts.isCallExpression(spread) || !ts.isPropertyAccessExpression(spread.expression) || spread.expression.name.text !== "map") throw fail();
  const table = unwrap(spread.expression.expression);
  const [callback] = spread.arguments;
  if (!ts.isArrayLiteralExpression(table) || !callback || !ts.isArrowFunction(callback) || ts.isBlock(callback.body)) throw fail();
  const body = unwrap(callback.body);
  if (!squeeze(callback.parameters[0]?.name)?.startsWith("[id,") || !ts.isObjectLiteralExpression(body)) throw fail();
  const [first, ...rest] = body.properties;
  const keepsId = rest.every((member) => member.name && ts.isIdentifier(member.name) && member.name.text !== "id" && member.name.text !== "nav");
  if (!first || !ts.isShorthandPropertyAssignment(first) || first.name.text !== "id" || !keepsId) throw fail();
  return table.elements.map((row) => {
    const id = ts.isArrayLiteralExpression(row) ? row.elements[0] : undefined;
    if (!id || !ts.isStringLiteral(id)) throw fail();
    return { id: id.text, label: id.text, soon: false };
  });
}

function spreadPanels(spread: ts.Expression, sources: PanelSources): PanelDeclaration[] {
  if (squeeze(spread) === "routinesPanelsFor({enabled:ROUTINES_RELEASE_ENABLED})") return routinePanels(sources);
  if (squeeze(spread) === "COMMERCE_PANELS") return commercePanels(sources);
  return aliasPanels(spread);
}

/**
 * Every panel the shipped `ADMIN_PANELS` holds. The three spreads it uses today are resolved from
 * source; any other shape throws, so a source change cannot silently drop panels from a journey.
 */
export function readPanelDeclarations({ sources }: { sources: PanelSources }, _optional: Record<string, never> = {}): PanelDeclaration[] {
  return adminPanelsLiteral(sources.panels).elements.flatMap((element) =>
    ts.isSpreadElement(element) ? spreadPanels(element.expression, sources) : [fromObject(element)]);
}

/** The panels this checkout ships: the one list of source files every admin journey reads. */
export function readShippedPanelDeclarations({ repoRoot }: { repoRoot: string }, _optional: Record<string, never> = {}): PanelDeclaration[] {
  const parse = (file: string) => {
    const filename = path.join(repoRoot, file);
    return ts.createSourceFile(filename, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true, filename.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  };
  const panels = readPanelDeclarations({ sources: {
    panels: parse("apps/admin/src/panels.tsx"), commerce: parse("apps/admin/src/panels-commerce.tsx"), routines: parse("packages/contracts/src/routines.ts"),
  } });
  if (panels.length === 0 || new Set(panels.map((panel) => panel.id)).size !== panels.length) throw new Error("Empty/duplicate admin panel manifest.");
  return panels;
}
