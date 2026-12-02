import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the backup service receives its sanitizer without importing the composition root", () => {
  const source = readFileSync(new URL("../backup-service.ts", import.meta.url), "utf8");
  const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map(match => match[1]!);
  assert.deepEqual(imports.filter(specifier => specifier.includes("server/")), []);
});
