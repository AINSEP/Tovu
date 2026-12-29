import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createSiteLog } from "../../site-log.js";
import { readServerLogFile } from "../../log-file.js";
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

    const firstEntries = readServerLogFile({ filePath: first.filePath }) ?? [];
    assert.equal(firstEntries.length, 1);
    assert.equal(firstEntries[0]?.level, "error");
    assert.equal(firstEntries[0]?.source, "daemon");
    assert.match(firstEntries[0]?.message ?? "", /^first failed /);
    assert.doesNotMatch(fs.readFileSync(first.filePath, "utf8"), /hunter2|second ok/);
    assert.deepEqual((readServerLogFile({ filePath: second.filePath }) ?? []).map(entry => [entry.level, entry.message]), [["info", "second ok"]]);
    assert.equal(output.printed.length, 2);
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
    const [entry] = readServerLogFile({ filePath: site.filePath }) ?? [];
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
    assert.deepEqual(output.printed, [["still printed"]]);
  } finally { fs.rmSync(site.siteDir, { recursive: true, force: true }); }
});
