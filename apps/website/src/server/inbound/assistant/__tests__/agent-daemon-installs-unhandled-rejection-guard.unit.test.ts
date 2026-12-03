import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const DAEMON_ENTRY_SOURCE = readFileSync(path.join(import.meta.dirname, "../agent-daemon-server.ts"), "utf8");

test("the daemon binds its process reporter before starting the listener", () => {
  const source = ts.createSourceFile("agent-daemon-server.ts", DAEMON_ENTRY_SOURCE, ts.ScriptTarget.Latest, true);
  const guard = source.statements.find(statement =>
    ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) &&
    statement.expression.expression.getText(source) === "installProcessErrorReporting",
  );
  assert.ok(guard);
  assert.match(guard.getText(source), /processRole: "daemon"/);
  assert.match(guard.getText(source), /reporter: processIncidents.reporter/);
  assert.ok(guard.getStart(source) < DAEMON_ENTRY_SOURCE.indexOf("const startup = start();"));
});
