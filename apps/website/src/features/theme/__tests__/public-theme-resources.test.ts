import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readPublicThemeResources } from "../public-theme-resources.js";

test("the resource reader parses the requested product file through its injected text port", () => {
  const reads: string[] = [];
  const result = readPublicThemeResources({ resourceFile: "/product/themes/resources.json" }, {
    readText: file => {
      reads.push(file);
      assert.equal(file, "/product/themes/resources.json");
      return '{"scripts":["https://cdn.example.test/theme.js"],"styles":["/theme.css"],"fonts":[],"fontPreconnects":{}}';
    },
  });
  assert.deepEqual(reads, ["/product/themes/resources.json"]);
  assert.deepEqual(result, {
    scripts: ["https://cdn.example.test/theme.js"], styles: ["/theme.css"], fonts: [], fontPreconnects: {},
  });
});

test("the resource reader propagates port failures and malformed JSON instead of returning permissive defaults", () => {
  const fault = new Error("resource reader unavailable");
  assert.throws(() => readPublicThemeResources({ resourceFile: "/missing.json" }, {
    readText: file => { assert.equal(file, "/missing.json"); throw fault; },
  }), error => error === fault);
  assert.throws(() => readPublicThemeResources({ resourceFile: "/invalid.json" }, {
    readText: file => { assert.equal(file, "/invalid.json"); return "{invalid"; },
  }), SyntaxError);
});

test("the default text adapter reads UTF-8 resource data and exposes missing files", t => {
  const dir = mkdtempSync(join(tmpdir(), "theme-resources-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const resourceFile = join(dir, "resources.json");
  writeFileSync(resourceFile, '{"scripts":[],"styles":["/café.css"],"fonts":[],"fontPreconnects":{}}', "utf8");
  assert.deepEqual(readPublicThemeResources({ resourceFile }), {
    scripts: [], styles: ["/café.css"], fonts: [], fontPreconnects: {},
  });
  assert.throws(() => readPublicThemeResources({ resourceFile: join(dir, "missing.json") }), { code: "ENOENT" });
});
