import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkCitations } from "../check-architecture-citations.js";

test("architecture citations distinguish missing paths and missing exports from real references", (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "architecture-citations-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const doc = path.join(directory, "architecture.md");
  writeFileSync(path.join(directory, "implementation.ts"), "export const original = 1;");
  writeFileSync(path.join(directory, "entry.ts"), 'export { original as publicName } from "./implementation.js"; export { deleted } from "./implementation.js"; const privateName = 2;');
  writeFileSync(doc, [
    "[file](entry.ts)",
    "[export](entry.ts#export-publicName)",
    "[private](entry.ts#export-privateName)",
    "[deleted export](entry.ts#export-deleted)",
    "[deleted path](deleted.ts)",
    "[external](https://example.org/overview)",
  ].join("\n"));
  assert.deepEqual(checkCitations([doc]), [
    `${doc}: missing export entry.ts#export-privateName`,
    `${doc}: missing export entry.ts#export-deleted`,
    `${doc}: missing path deleted.ts`,
  ]);
});
