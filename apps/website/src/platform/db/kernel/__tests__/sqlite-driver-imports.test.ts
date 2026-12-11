import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import ts from "typescript";
import { stripComments } from "./raw-sqlite-scan.js";

const root = resolve(import.meta.dirname, "../../../..");
const driver = "platform/db/kernel/drivers/sqlite-driver.ts";

function importsDriver(file: string, source: string) {
  if (!/node:sqlite|better-sqlite3/.test(source)) return false;
  const code = stripComments(file, source);
  return ts.preProcessFile(code, true, true).importedFiles.some(({ fileName }) =>
    fileName === "node:sqlite" || fileName === "better-sqlite3"
  ) || /\bgetBuiltinModule\s*\(\s*["'`]node:sqlite["'`]/.test(code);
}

test("only the driver module loads SQLite in website production code", () => {
  const matches = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map(file => file.split(sep).join("/"))
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/__(tests|fixtures)__\/|\.(test|spec)\./.test(file))
    .filter(file => importsDriver(file, readFileSync(join(root, file), "utf8")));
  assert.deepEqual(matches, [driver]);
});

test("the guard covers static, dynamic, CommonJS and builtin loads without flagging ORM adapters", () => {
  for (const code of [
    'import Database from "better-sqlite3"', "import 'node:sqlite'", "export * from 'node:sqlite'",
    "import('better-sqlite3')", "require('better-sqlite3')", 'process.getBuiltinModule("node:sqlite")',
  ]) assert.ok(importsDriver("probe.ts", code), code);
  assert.equal(importsDriver("probe.ts", 'import { drizzle } from "drizzle-orm/better-sqlite3"; // require("better-sqlite3")'), false);
});
