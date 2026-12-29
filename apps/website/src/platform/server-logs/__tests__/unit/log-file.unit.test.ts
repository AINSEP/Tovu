import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { attachServerLogFile, getServerLogBuffer, installServerLogCapture, readProcessServerLogs, serverLogFilePaths, setServerLogTraceReader } from "../../index.js";
import type { ServerLogEntry } from "@jini-ai/core/contracts/site/platform-server-logs";
import { createServerLogBuffer } from "../../log-buffer.js";
import { createServerLogFileSink, readServerLogFile } from "../../log-file.js";

/** A fresh folder per test, removed afterwards. The engine does the file work, so these run on the real disk. */
function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-server-logs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const entry = (seq: number, message = `line ${seq}`): ServerLogEntry => ({ seq, at: "2026-10-05T12:00:00.000Z", level: "error", source: "server", message });
const lineBytes = Buffer.byteLength(`${JSON.stringify(entry(1))}\n`);
const seqsOf = (filePath: string) => fs.readFileSync(filePath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line).seq);

test('each persisted record retains release/environment and its own active trace IDs', t => {
  const filePath = path.join(tempDir(t), 'daemon.log');
  let trace: { traceId: string; spanId: string } | undefined;
  const logs = createServerLogBuffer({ metadata: () => ({ release: 'tovu@1.2.3+abcdef0', environment: 'desktop', ...trace }) });
  const sink = createServerLogFileSink({ filePath });
  logs.subscribe({ listener: value => sink.write({ entry: value }) });
  logs.append({ level: 'info', source: 'daemon', message: 'boot' });
  trace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  logs.append({ level: 'error', source: 'daemon', message: 'active' });
  trace = undefined;
  logs.append({ level: 'info', source: 'daemon', message: 'outside' });
  const records = readServerLogFile({ filePath })!;
  assert.deepEqual(records.map(value => value.message), ['boot', 'active', 'outside']);
  assert.deepEqual(records.map(value => [value.release, value.environment]), [
    ['tovu@1.2.3+abcdef0', 'desktop'], ['tovu@1.2.3+abcdef0', 'desktop'], ['tovu@1.2.3+abcdef0', 'desktop'],
  ]);
  assert.equal(records[0]!.traceId, undefined);
  assert.equal(records[1]!.traceId, 'a'.repeat(32));
  assert.equal(records[1]!.spanId, 'b'.repeat(16));
  assert.equal(records[2]!.traceId, undefined);
  assert.equal(records[2]!.spanId, undefined);
});

test("the sink writes JSON lines, creates the log directory first, and keeps both owner-only", t => {
  const filePath = path.join(tempDir(t), "ops", "logs", "server.log");
  const sink = createServerLogFileSink({ filePath });
  assert.equal(sink.write({ entry: entry(1) }), true);
  sink.write({ entry: entry(2) });
  assert.deepEqual(seqsOf(filePath), [1, 2]);
  assert.equal((fs.statSync(path.dirname(filePath)).mode & 0o777).toString(8), "700");
  assert.equal((fs.statSync(filePath).mode & 0o777).toString(8), "600");
});

test("the sink masks secrets in what it writes, even for an entry that was not redacted", t => {
  const filePath = path.join(tempDir(t), "server.log");
  const secret = "ghp_" + "a1".repeat(18);
  createServerLogFileSink({ filePath }).write({ entry: entry(1, `token ${secret}`) });
  const text = fs.readFileSync(filePath, "utf8");
  assert.ok(!text.includes(secret), text);
  assert.match(text, /\[REDACTED:[a-z_]+\]/);
});

test("rotation moves the full file to .1 (replacing the older .1) before exceeding the cap, and keeps no .2", t => {
  const file = path.join(tempDir(t), "server.log");
  const sink = createServerLogFileSink({ filePath: file }, { maxBytes: lineBytes * 2 });
  for (let seq = 1; seq <= 5; seq += 1) sink.write({ entry: entry(seq) });
  assert.deepEqual(seqsOf(`${file}.1`), [3, 4]);
  assert.deepEqual(seqsOf(file), [5]);
  for (let seq = 6; seq <= 9; seq += 1) sink.write({ entry: entry(seq) });
  assert.deepEqual({ rotated: seqsOf(`${file}.1`), current: seqsOf(file) }, { rotated: [7, 8], current: [9] });
  assert.equal(fs.existsSync(`${file}.2`), false, "two files are kept: the current one and .1");
});

test("rotation counts an existing file's size from before this process started", t => {
  const file = path.join(tempDir(t), "server.log");
  fs.writeFileSync(file, `${JSON.stringify(entry(1))}\n`);
  createServerLogFileSink({ filePath: file }, { maxBytes: lineBytes }).write({ entry: entry(2) });
  assert.equal(JSON.parse(fs.readFileSync(`${file}.1`, "utf8")).seq, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).seq, 2);
});

/** A log folder that cannot be created: its parent is a plain file. */
function unwritableLogPath(dir: string): { blocker: string; filePath: string } {
  const blocker = path.join(dir, "blocker");
  fs.writeFileSync(blocker, "not a folder");
  return { blocker, filePath: path.join(blocker, "server.log") };
}

test("a failed write disables the sink silently instead of throwing", t => {
  const sink = createServerLogFileSink({ filePath: unwritableLogPath(tempDir(t)).filePath });
  assert.doesNotThrow(() => sink.write({ entry: entry(1) }));
  assert.equal(sink.write({ entry: entry(2) }), false);
  assert.equal(sink.isHealthy(), false);
});

test("a disabled sink drops later entries even if the filesystem recovers", t => {
  const { blocker, filePath } = unwritableLogPath(tempDir(t));
  const sink = createServerLogFileSink({ filePath });
  sink.write({ entry: entry(1) });
  fs.rmSync(blocker);
  sink.write({ entry: entry(2) });
  assert.equal(sink.isHealthy(), false);
  assert.equal(fs.existsSync(blocker), false, "the recovered path was not written to");
});

test("the reader joins .1 then the current file, oldest first, and skips a torn last line", t => {
  const file = path.join(tempDir(t), "server.log");
  fs.writeFileSync(`${file}.1`, `${JSON.stringify(entry(1))}\n${JSON.stringify(entry(2))}\n`);
  fs.writeFileSync(file, `${JSON.stringify(entry(3))}\n{"seq":4,"at":"2026`);
  assert.deepEqual(readServerLogFile({ filePath: file })!.map(e => e.seq), [1, 2, 3]);
});

test("the reader uses the writer's retention: a stray .2 file is never read", t => {
  const file = path.join(tempDir(t), "server.log");
  fs.writeFileSync(`${file}.2`, `${JSON.stringify(entry(1))}\n`);
  fs.writeFileSync(`${file}.1`, `${JSON.stringify(entry(2))}\n`);
  fs.writeFileSync(file, `${JSON.stringify(entry(3))}\n`);
  assert.deepEqual(readServerLogFile({ filePath: file })!.map(e => e.seq), [2, 3]);
});

test("the reader ignores non-entries without losing valid adjacent entries", t => {
  const file = path.join(tempDir(t), "server.log");
  const invalid = [null, 7, { ...entry(2), seq: "2" }, { ...entry(3), at: 3 },
    { ...entry(4), level: false }, { ...entry(5), source: null }, { ...entry(6), message: [] }];
  fs.writeFileSync(file, [entry(1), ...invalid, entry(7)].map(value => JSON.stringify(value)).join("\n"));
  assert.deepEqual(readServerLogFile({ filePath: file }), [entry(1), entry(7)]);
});

test("the reader can recover a rotated file when the current file is absent", t => {
  const file = path.join(tempDir(t), "server.log");
  fs.writeFileSync(`${file}.1`, `${JSON.stringify(entry(1))}\n`);
  assert.deepEqual(readServerLogFile({ filePath: file }), [entry(1)]);
});

test("the reader returns null when no log file exists", t => {
  assert.equal(readServerLogFile({ filePath: path.join(tempDir(t), "missing.log") }), null);
});

test("serverLogFilePaths puts both processes' logs under <site>/ops/logs", () => {
  assert.deepEqual(serverLogFilePaths({ siteDir: "/sites/acme" }), {
    server: path.join("/sites/acme", "ops", "logs", "server.log"),
    daemon: path.join("/sites/acme", "ops", "logs", "daemon.log"),
  });
});

test("attach flushes already-buffered lines, then persists new ones; reads merge both processes' files by time", t => {
  const files = serverLogFilePaths({ siteDir: tempDir(t) });
  const marker = `attach-${process.pid}`;
  getServerLogBuffer().append({ level: "warn", source: "server", message: `${marker} before attach` });
  createServerLogFileSink({ filePath: files.daemon }).write({
    entry: { seq: 1, at: "2000-01-01T00:00:00.000Z", level: "error", source: "daemon", message: `${marker} from the daemon` },
  });
  const detach = attachServerLogFile({ filePath: files.server }, { alsoRead: [files.daemon] });
  try {
    getServerLogBuffer().append({ level: "error", source: "server", message: `${marker} after attach` });
    const written = fs.readFileSync(files.server, "utf8");
    assert.ok(written.includes(`${marker} before attach`) && written.includes(`${marker} after attach`));
    const read = readProcessServerLogs();
    assert.equal(read.capturing, true);
    assert.deepEqual(read.entries.filter(e => e.message.startsWith(marker)).map(e => [e.source, e.message]), [
      ["daemon", `${marker} from the daemon`],
      ["server", `${marker} before attach`],
      ["server", `${marker} after attach`],
    ]);
  } finally {
    detach();
  }
  assert.deepEqual(readProcessServerLogs().entries, getServerLogBuffer().entries());
});

test("through the real filesystem: files are owner-only, and a pair of files that cannot exist reads as not capturing", t => {
  const dir = tempDir(t);
  const files = serverLogFilePaths({ siteDir: dir });
  createServerLogFileSink({ filePath: files.daemon }).write({ entry: entry(7, "written by the daemon") });
  const detach = attachServerLogFile({ filePath: files.server }, { alsoRead: [files.daemon] });
  try {
    assert.ok(readProcessServerLogs().entries.some(e => e.message === "written by the daemon"));
    assert.equal((fs.statSync(files.daemon).mode & 0o777).toString(8), "600");
  } finally {
    detach();
  }
  const { blocker } = unwritableLogPath(dir);
  const missing = attachServerLogFile({ filePath: path.join(blocker, "server.log") }, { alsoRead: [path.join(blocker, "daemon.log")] });
  try {
    assert.deepEqual(readProcessServerLogs(), { entries: [], capturing: false });
  } finally {
    missing();
  }
});

test("capture records a fatal uncaught exception without handling it, tagged with this process's source", () => {
  const listenersBefore = process.listenerCount("uncaughtExceptionMonitor");
  const trace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  setServerLogTraceReader({ traceIds: () => trace });
  const uninstall = installServerLogCapture({ source: "daemon", release: 'tovu@1.2.3+abcdef0', environment: 'desktop' });
  try {
    Reflect.apply(process.emit, process, ["uncaughtExceptionMonitor", new Error(`fatal-${process.pid}`), "uncaughtException"]);
  } finally {
    uninstall();
    setServerLogTraceReader({ traceIds: () => undefined });
  }
  const last = getServerLogBuffer().entries().at(-1)!;
  assert.equal(last.level, "error");
  assert.equal(last.source, "daemon");
  assert.equal(last.release, 'tovu@1.2.3+abcdef0');
  assert.equal(last.environment, 'desktop');
  assert.equal(last.traceId, trace.traceId);
  assert.equal(last.spanId, trace.spanId);
  assert.match(last.message, new RegExp(`^\\[uncaughtException\\] Error: fatal-${process.pid}`));
  assert.equal(process.listenerCount("uncaughtExceptionMonitor"), listenersBefore);
  getServerLogBuffer().append({ level: "info", source: "daemon", message: "outside the completed trace" });
  const outside = getServerLogBuffer().entries().at(-1)!;
  assert.equal(outside.message, "outside the completed trace");
  assert.equal(outside.traceId, undefined, "a later entry must not inherit the completed trace");
  assert.equal(outside.spanId, undefined);
});
