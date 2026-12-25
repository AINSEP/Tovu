import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../check-embed-marker-drift.ts", import.meta.url));

for (const fixture of [
  {
    name: "a retired attribute",
    markup: '<div data-embed-type="content"></div>',
    message: /retired attribute "data-embed-type"/,
  },
  {
    name: "a marker without a type",
    markup: "<div data-embed-config='{}'></div>",
    message: /data-embed-config is missing a "type"/,
  },
]) {
  test(`the embed marker check rejects ${fixture.name}`, (context) => {
    const directory = mkdtempSync(path.join(tmpdir(), "embed-marker-"));
    context.after(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(path.join(directory, "fixture.html"), fixture.markup);

    const result = spawnSync(process.execPath, ["--import", "tsx", checker, "--dir", directory, "--no-db"], { encoding: "utf8" });

    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /fixture\.html:1:/);
    assert.match(result.stderr, fixture.message);
  });
}
