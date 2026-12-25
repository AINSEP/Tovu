import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../check-embed-marker-drift.ts", import.meta.url));

for (const { name, html, diagnostic } of [
  {
    name: "a retired embed attribute",
    html: '<div data-embed-type="form"></div>',
    diagnostic: /fixture\.html:1: retired attribute "data-embed-type"/,
  },
  {
    name: "a marker config without a type",
    html: `<div data-embed-config='{"id":"contact"}'></div>`,
    diagnostic: /fixture\.html:1: .*data-embed-config is missing a "type"/,
  },
]) {
  test(`the drift check rejects ${name} with a file and line`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "tovu-embed-marker-drift-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "fixture.html"), html);

    const result = spawnSync(process.execPath, ["--import", "tsx", checker, "--dir", dir, "--no-db"], { encoding: "utf8" });

    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
  });
}
