/**
 * @file Compiles the real Swift speech helper from `@jini-ai/voice` and checks its `check` output.
 * Runs in the Mac release gate (`npm run smoke:speech-helper`), not in the desktop unit suite: a
 * cold `swiftc` took over 110 s on a busy machine and failed unrelated pushes (bug#1185).
 * A missing Swift compiler is a failure here, because the Mac runner must have one.
 */
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";

import { parseHelperJson, speechHelperSourcePath } from "@jini-ai/voice/macos";
import { macTranscriberMessages } from "../src/speech/speech-host-config.ts";

describe("the real Swift helper (darwin toolchain)", () => {
  let buildDir = "";
  let compiled: SpawnSyncReturns<string> | undefined;
  before(() => {
    buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-speech-contract-"));
    compiled = spawnSync("swiftc", ["-module-cache-path", path.join(buildDir, "cache"), speechHelperSourcePath(), "-o", path.join(buildDir, "helper")], { encoding: "utf8", timeout: 110000 });
  }, { timeout: 120000 });
  after(() => fs.rmSync(buildDir, { recursive: true, force: true }));

  test("the real Swift helper check command emits the availability JSON contract", { timeout: 30000 }, () => {
    assert.equal(compiled?.status, 0, compiled?.stderr || String(compiled?.error));
    const checked = spawnSync(path.join(buildDir, "helper"), ["check", "en-US"], { encoding: "utf8", timeout: 20000 });
    assert.equal(checked.status, 0, checked.stderr);
    const payload = parseHelperJson({ stdout: checked.stdout, invalidOutput: macTranscriberMessages.invalidOutput });
    assert.deepEqual(Object.keys(payload).sort(), ["available", "reason"]);
    assert.equal(typeof payload.available, "boolean");
    if (payload.available) assert.equal(payload.reason, null);
    else assert.equal(typeof payload.reason, "string");
  });
});
