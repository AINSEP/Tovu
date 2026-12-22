import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "../../..");

// Typechecking accepts `__dirname` in an ES module (Node's ambient types), so lint is the only
// gate that stops it before the module throws on import.
test("lint rejects an undeclared __dirname in ESM source and allows it in CommonJS", (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), "oxlint-esm-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  copyFileSync(path.join(root, ".oxlintrc.json"), path.join(scratch, ".oxlintrc.json"));
  const src = path.join(scratch, "apps/website/src");
  mkdirSync(src, { recursive: true });
  const lint = (name: string, source: string) => {
    writeFileSync(path.join(src, name), source);
    return spawnSync(process.execPath, [path.join(root, "node_modules/oxlint/bin/oxlint"),
      "--quiet", "-c", ".oxlintrc.json", path.join("apps/website/src", name)], { cwd: scratch, encoding: "utf8" });
  };

  const esm = lint("bad.ts", "export const here = __dirname;\n");
  assert.notEqual(esm.status, 0, esm.stdout);
  assert.match(esm.stdout, /import\.meta\.dirname/);
  const declared = lint("ok.ts", 'const __dirname = "x";\nexport const here = __dirname;\n');
  assert.equal(declared.status, 0, declared.stdout);
  const cjs = lint("ok.cjs", "module.exports = __dirname;\n");
  assert.equal(cjs.status, 0, cjs.stdout);
});
