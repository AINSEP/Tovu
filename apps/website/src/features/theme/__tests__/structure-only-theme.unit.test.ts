import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { prepareStructureTheme } from "../structure-only-theme.js";

test("structure copies neutralize monospace tokens before generic fonts and preserve the union of palette keys", (t) => {
  const stagingDir = mkdtempSync(join(tmpdir(), "tovu-structure-tokens-"));
  t.after(() => rmSync(stagingDir, { recursive: true, force: true }));
  writeFileSync(join(stagingDir, "tokens.json"), JSON.stringify({
    "--font-mono": "Source Code Pro", "--font-body": "Source Sans Pro", "--container": "72rem",
    "--background": "#123456", "--accent": "orange", "--radius": "12px",
  }));
  writeFileSync(join(stagingDir, "tokens.light.json"), JSON.stringify({
    "--font-mono": "Light Code", "--surface": "pink", "--font-mono-caption": "Caption Code",
  }));

  prepareStructureTheme({ stagingDir, themeId: "fresh", files: [
    { relativePath: "tokens.json" }, { relativePath: "tokens.light.json" },
  ] });

  assert.deepEqual(JSON.parse(readFileSync(join(stagingDir, "tokens.json"), "utf8")), {
    "--font-mono": "ui-monospace, monospace", "--font-body": "system-ui, sans-serif", "--container": "100%",
    "--background": "Canvas", "--accent": "CanvasText", "--radius": "initial",
  });
  assert.deepEqual(JSON.parse(readFileSync(join(stagingDir, "tokens.light.json"), "utf8")), {
    "--font-mono": "ui-monospace, monospace", "--font-body": "system-ui, sans-serif", "--container": "100%",
    "--background": "Canvas", "--accent": "CanvasText", "--radius": "initial",
    "--surface": "Canvas", "--font-mono-caption": "ui-monospace, monospace",
  });
});
