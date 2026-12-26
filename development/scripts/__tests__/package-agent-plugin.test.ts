import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import JSZip from "jszip";

const SCRIPT = fileURLToPath(new URL("../package-agent-plugin.ts", import.meta.url));

test("the packaged plugin leaves out its own __tests__ folders", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "package-agent-plugin-"));
  try {
    const source = path.join(root, "plugin");
    for (const file of ["plugin.json", "tools/run.mjs", "__tests__/plugin.test.mjs", "tools/__tests__/run.test.mjs"]) {
      mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
      writeFileSync(path.join(source, file), "{}");
    }
    const out = path.join(root, "plugin.zip");
    execFileSync(process.execPath, ["--import", "tsx", SCRIPT, source, "--out", out]);

    const zip = await JSZip.loadAsync(readFileSync(out));
    const files = Object.values(zip.files).filter(entry => !entry.dir).map(entry => entry.name).sort();
    assert.deepEqual(files, ["plugin.json", "tools/run.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
