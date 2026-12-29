import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../check-embed-marker-drift.ts", import.meta.url));

test("the drift checker reads HTML attribute names rather than their spelling or surrounding text", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "embed-attributes-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "fixture.html"), [
    '<p title="Example: data-embed-type=content">Example</p>',
    '<script>const example = " data-embed-id=example";</script>',
    '<template><div DATA-EMBED-TYPE="content"></div></template>',
  ].join("\n"));

  const result = spawnSync(process.execPath, ["--import", "tsx", checker, "--dir", directory, "--no-db"], { encoding: "utf8" });

  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stderr.split("\n").filter(line => line.includes("fixture.html")).map(
    line => line.slice(line.indexOf("fixture.html")),
  ), ['fixture.html:3: retired attribute "data-embed-type" is live in markup — the marker spine no longer reads it']);
});

test("the drift checker retains attributes on standalone table row partials", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "row-attributes-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "row.html"), [
    '<!-- <tr data-embed-type="example"> -->',
    '<tr',
    '  data-embed-id="entry"><td>Content</td></tr>',
  ].join("\n"));

  const result = spawnSync(process.execPath, ["--import", "tsx", checker, "--dir", directory, "--no-db"], { encoding: "utf8" });

  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /row\.html:3: retired attribute "data-embed-id"/);
  assert.doesNotMatch(result.stderr, /data-embed-type/);
});
