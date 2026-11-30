import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

test("the site-backup service receives host composition through ports, never server imports", async () => {
  const sourceUrl = new URL("../backup-service.ts", import.meta.url);
  const serverUrl = new URL("../../server/", sourceUrl);
  const source = await readFile(sourceUrl, "utf8");
  // Parse imports rather than matching comments that document the legitimate composition callers.
  const imports = ts.preProcessFile(source, true, true).importedFiles;
  const backEdges = imports.filter(({ fileName }) => {
    if (fileName.startsWith("#src/server/")) return true;
    return fileName.startsWith(".") && new URL(fileName, sourceUrl).href.startsWith(serverUrl.href);
  });
  assert.deepEqual(backEdges.map(({ fileName }) => fileName), [], "the trusted sanitizer belongs to the requesting site's composition, not a feature import");
});
