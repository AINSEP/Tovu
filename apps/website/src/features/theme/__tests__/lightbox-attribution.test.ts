import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../../../../../..");
const REVISION = "c6c3c3dceffd830b71158737a00ab484f989c71d";
// Reset/reinstall must carry the notice too; checking only the live seed misses that path.
const THEMES = ["content/themes/static/tovu-starter", "content/themes/__original-themes__/static/tovu-starter"];

function gitBlobHash({ text }: { text: string }, _optional = {}): string {
  // Match the LF upstream blobs even when Git converts checkout files to CRLF on Windows.
  const bytes = Buffer.from(text.replaceAll("\r\n", "\n"));
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

test("starter lightbox ships the authoritative MIT notice beside both vendored copies", () => {
  for (const theme of THEMES) {
    const license = readFileSync(path.join(ROOT, theme, "scripts/vendor/lightbox-LICENSE.txt"), "utf8");
    assert.equal(gitBlobHash({ text: license }), "0ff365391ac5b9fd58b988f02eb551114765ac87", theme);
  }
});

test("starter lightbox attribution pins its historical source and preserves the upstream script", () => {
  for (const theme of THEMES) {
    const script = readFileSync(path.join(ROOT, theme, "scripts/vendor/lightbox.js"), "utf8").replaceAll("\r\n", "\n");
    const notice = readFileSync(path.join(ROOT, theme, "NOTICE.md"), "utf8");
    const upstreamStart = script.indexOf("/**\n * lightbox.js");
    assert.ok(upstreamStart >= 0, `${theme}: keep the upstream description and body`);
    assert.equal(gitBlobHash({ text: script.slice(upstreamStart) }), "29850039963fddfee863b10ebd80110ae86d8a4f", theme);
    assert.ok(script.includes("Copyright (c) 2026 AINSEP"), `${theme}: identify the copyright holder`);
    assert.ok(script.includes("lightbox-LICENSE.txt"), `${theme}: point to the sibling permission notice`);
    assert.ok(notice.includes(`https://github.com/AINSEP/kuinetic/blob/${REVISION}/demo/lightbox.js`), `${theme}: pin the matched source`);
    assert.ok(notice.includes(`https://github.com/AINSEP/kuinetic/blob/${REVISION}/LICENSE`), `${theme}: pin the licence source`);
    assert.ok(notice.includes("scripts/vendor/lightbox-LICENSE.txt"), `${theme}: locate the shipped licence`);
  }
});
