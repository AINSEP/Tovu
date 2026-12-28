import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

test("the email-template catalog initializer is checked without a type assertion", () => {
  const file = new URL("../tool-registrations.ts", import.meta.url);
  const source = ts.createSourceFile(file.pathname, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const catalog = source.statements.filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .find((declaration) => declaration.name.getText(source) === "existingCatalog");

  assert.ok(catalog?.initializer, "the catalog source declares an initialized catalog constant");
  assert.equal(ts.isAsExpression(catalog.initializer) || ts.isTypeAssertionExpression(catalog.initializer), false);
});
