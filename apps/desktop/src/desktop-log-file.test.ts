import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installDesktopLogFile } from "./desktop-log-file.ts";
import { readMainSources } from "./test-support/main-source.test-support.ts";

function fakeConsole(printed: string[]): Console {
  const record = (message: string) => { printed.push(message); };
  return { debug: record, log: record, info: record, warn: record, error: record } as unknown as Console;
}

function lines(filePath: string): { level: string; source: string; message: string }[] {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, "utf8").trim().split("\n").map(line => JSON.parse(line));
}

// bug#7882: a packaged app has no terminal, so these lines were lost.
test("main-process lines, child output and window errors are kept in the desktop log, redacted", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tovu-desktop-log-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "logs", "main.log");
  const printed: string[] = [];
  const target = fakeConsole(printed);
  const log = installDesktopLogFile({ filePath }, { target });

  target.error("[tovu-desktop] boot failed password=hunter2hunter2");
  const child = new PassThrough();
  log.mirror({ source: "site", streams: { stdout: new PassThrough(), stderr: child } }).stderr.write("[site] could not open\n");
  const app = new EventEmitter();
  log.watchWindows({ app });
  const contents = new EventEmitter();
  app.emit("web-contents-created", {}, contents);
  contents.emit("console-message", { level: "info", message: "a routine line", sourceId: "", lineNumber: 1 });
  contents.emit("console-message", { level: "error", message: "Uncaught TypeError: broken", sourceId: "http://127.0.0.1:4000/admin/app.js?key=abc", lineNumber: 7 });

  const kept = lines(filePath);
  assert.deepEqual(kept.map(line => [line.source, line.level]), [["desktop", "error"], ["site", "warn"], ["desktop", "error"]]);
  assert.ok(!kept[0]!.message.includes("hunter2"), "secrets are hidden");
  assert.equal(kept[1]!.message, "[site] could not open");
  assert.match(kept[2]!.message, /window error \(http:\/\/127\.0\.0\.1:4000\/admin\/app\.js:7\): Uncaught TypeError: broken$/);
  assert.equal(String(child.read()), "[site] could not open\n", "the terminal mirror still receives child output");
  if (process.platform !== "win32") assert.equal(statSync(filePath).mode & 0o777, 0o600);
});

test("a log folder that cannot be written never throws", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tovu-desktop-log-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, "logs"), "a file where the folder should be");
  const printed: string[] = [];
  const target = fakeConsole(printed);
  installDesktopLogFile({ filePath: path.join(dir, "logs", "main.log") }, { target });
  assert.doesNotThrow(() => target.warn("still printed"));
  assert.deepEqual(printed, ["still printed"]);
});

test("the shell installs the log and gives it site and daemon output", () => {
  const source = readMainSources();
  assert.match(source, /installDesktopLogFile\(\{ filePath: path\.join\(app\.getPath\("userData"\), "logs", "main\.log"\) \}\)/);
  assert.match(source, /desktopLog\.watchWindows\(\{ app \}\)/);
  assert.match(source, /desktopLog\.mirror\(\{ source: "daemon" \}\)/);
  assert.match(source, /mirror: desktopLog\.mirror\(\{ source: "site" \}\)/);
});
