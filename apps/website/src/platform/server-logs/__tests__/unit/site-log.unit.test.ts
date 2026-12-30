import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createSiteLog } from "../../site-log.js";
import { readLogFileTail } from "../../log-file.js";
import { serverLogFilePaths } from "../../index.js";

/** bug#7881: the shared agent daemon hosts several sites, so each keeps its own durable log. */
function quietConsole() {
  const printed: unknown[][] = [];
  const record = (...args: unknown[]) => { printed.push(args); };
  return { printed, console: { error: record, warn: record, info: record, log: record } };
}

function siteFixture() {
  const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "site-log-"));
  return { siteDir, filePath: serverLogFilePaths({ siteDir }).daemon };
}

test("each site's lines reach only its own daemon.log, redacted, and still reach the console", () => {
  const first = siteFixture();
  const second = siteFixture();
  const output = quietConsole();
  try {
    createSiteLog({ siteDir: first.siteDir }, { console: output.console }).console.error("first failed password=hunter2hunter2");
    createSiteLog({ siteDir: second.siteDir }, { console: output.console }).console.log("second ok");

    const firstEntries = readLogFileTail({ filePath: first.filePath }) ?? [];
    assert.equal(firstEntries.length, 1);
    assert.equal(firstEntries[0]?.level, "error");
    assert.equal(firstEntries[0]?.source, "daemon");
    assert.match(firstEntries[0]?.message ?? "", /^first failed /);
    assert.doesNotMatch(fs.readFileSync(first.filePath, "utf8"), /hunter2|second ok/);
    assert.deepEqual((readLogFileTail({ filePath: second.filePath }) ?? []).map(entry => [entry.level, entry.message]), [["info", "second ok"]]);
    assert.equal(output.printed.length, 2);
    assert.deepEqual(JSON.parse(String(output.printed[1]?.[0])), {
      level: "info", event: "assistant.scope", errorCode: null, message: "second ok",
    });
    assert.doesNotMatch(String(output.printed[0]?.[0]), /hunter2/);
    if (process.platform !== "win32") assert.equal(fs.statSync(first.filePath).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(first.siteDir, { recursive: true, force: true });
    fs.rmSync(second.siteDir, { recursive: true, force: true });
  }
});

test("a logger's diagnostics record is filed with its error described, without a second console line", () => {
  const site = siteFixture();
  const output = quietConsole();
  try {
    createSiteLog({ siteDir: site.siteDir }, { console: output.console }).diagnostics({
      level: "warn", message: "[scope] incident", meta: { runId: "run-1" }, error: Object.assign(new Error("boom"), { code: "EBUSY" }),
    });
    const [entry] = readLogFileTail({ filePath: site.filePath }) ?? [];
    assert.equal(entry?.level, "warn");
    const { event, errorCode } = JSON.parse(fs.readFileSync(site.filePath, "utf8"));
    assert.deepEqual({ event, errorCode }, { event: "assistant.scope", errorCode: "EBUSY" });
    assert.match(entry?.message ?? "", /\[scope\] incident .*run-1.*EBUSY/);
    assert.equal(output.printed.length, 0);
  } finally { fs.rmSync(site.siteDir, { recursive: true, force: true }); }
});

test("an unwritable site directory never makes a log call throw", () => {
  const site = siteFixture();
  const output = quietConsole();
  try {
    fs.writeFileSync(path.join(site.siteDir, "ops"), "a file where the logs folder belongs");
    const log = createSiteLog({ siteDir: site.siteDir }, { console: output.console });
    assert.doesNotThrow(() => log.console.warn("still printed"));
    assert.equal(output.printed.length, 1);
    assert.deepEqual(JSON.parse(String(output.printed[0]?.[0])), {
      level: "warn", event: "assistant.scope", errorCode: null, message: "still printed",
    });
  } finally { fs.rmSync(site.siteDir, { recursive: true, force: true }); }
});
