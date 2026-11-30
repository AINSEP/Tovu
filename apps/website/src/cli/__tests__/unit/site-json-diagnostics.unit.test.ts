import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { SiteDirInvalidError } from "../../../platform/site-dir/index.js";
import { readSiteConfig, readSiteDir } from "../../../platform/site-dir/read-site-dir.js";
import { mapErrorToCliOutcome } from "../../errors.js";

// SEC-003-05: V8 can quote malformed input, including a symlink target's private contents.
const PRIVATE_INPUT = "PRIVATE_SITE_SENTINEL=owner-secret-value";
const READERS = [
  { label: "readSiteConfig", read: readSiteConfig, fileName: "config.json" },
  { label: "readSiteDir/config", read: readSiteDir, fileName: "config.json" },
  { label: "readSiteDir/meta", read: readSiteDir, fileName: ".site-meta.json" },
] as const;

for (const { label, read, fileName } of READERS) {
  for (const source of ["regular file", "symlink"] as const) {
    test(`${label} redacts JSON parse input from a ${source} and preserves CLI exit 3`, (t) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cli-json-diagnostic-"));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const dir = path.join(root, "site");
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name: "Diagnostic fixture" }));
      const privateFile = path.join(root, "private-owner-data.txt");
      fs.writeFileSync(privateFile, PRIVATE_INPUT);
      const target = path.join(dir, fileName);
      fs.rmSync(target, { force: true });
      if (source === "symlink") fs.symlinkSync(privateFile, target, "file");
      else fs.writeFileSync(target, PRIVATE_INPUT);

      assert.throws(() => read({ dir }), (error: unknown) => {
        assert.ok(error instanceof SiteDirInvalidError);
        const message = `${fileName} is not valid JSON (SyntaxError; file contents redacted)`;
        assert.equal(error.message, message);
        assert.doesNotMatch(String(error), /PRIVATE|owner-secret-value/);
        assert.equal(error.cause, undefined, "a retained parser cause could disclose the same input");
        assert.deepEqual(mapErrorToCliOutcome({ err: error }), {
          exitCode: 3,
          stderrLine: `tovu: SITE_DIR_INVALID: ${message}`,
        });
        return true;
      });
      assert.equal(fs.readFileSync(privateFile, "utf8"), PRIVATE_INPUT);
      assert.equal(fs.readFileSync(target, "utf8"), PRIVATE_INPUT);
    });
  }
}
