import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { syncBuiltinESMExports } from "node:module";

import { attachServerLogFile, getServerLogBuffer, installServerLogCapture, readProcessServerLogs, serverLogFilePaths, setServerLogTraceReader } from "../../index.js";
import type { ServerLogEntry } from "@jini-ai/core/contracts/site/platform-server-logs";
import { createLogBuffer } from '../../log-buffer.js';
import { createRotatingLogFileSink, readLogFileTail } from "../../log-file.js";
import { readLogFileEntries } from "@jini-ai/observability/log-file";

// Original contract before shared log handling
/** In-memory files; `failAppend` simulates a full disk. */
// Engine filesystem calls use named imports. Restore those bindings after every injected fault.
function syncMocks(t: TestContext) {
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "logs", "server.log");
}

function failWrites(t: TestContext) {
  const failure = t.mock.method(fs, "appendFileSync", () => { throw new Error("ENOSPC"); });
  syncMocks(t);
  return failure;
}

const entry = (seq: number, message = `line ${seq}`): ServerLogEntry => ({ seq, at: "2026-10-05T12:00:00.000Z", level: "error", source: "server", message });
const lineBytes = Buffer.byteLength(`${JSON.stringify(entry(1))}\n`);

test('each rotated record retains release/environment and its own active trace IDs', (t) => {
  const file = fixture(t);
  const filePath = file;
  let trace: { traceId: string; spanId: string } | undefined;
  const logs = createLogBuffer({ redact: ({ text }) => text }, { metadata: () => ({ release: 'tovu@1.2.3+abcdef0', environment: 'desktop', ...trace }) });
  const sink = createRotatingLogFileSink({ filePath }, { maxBytes: 300 });
  logs.subscribe({ listener: value => sink.write({ entry: value }) });
  logs.append({ level: 'info', source: 'daemon', message: 'boot' });
  trace = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
  logs.append({ level: 'error', source: 'daemon', message: 'active' });
  trace = undefined;
  logs.append({ level: 'info', source: 'daemon', message: 'outside' });
  const records = readLogFileTail({ filePath })!;
  assert.deepEqual(records.map(value => value.message), ['active', 'outside']);
  assert.deepEqual(records.map(value => [value.release, value.environment]), [
    ['tovu@1.2.3+abcdef0', 'desktop'], ['tovu@1.2.3+abcdef0', 'desktop'],
  ]);
  assert.equal(records[0]!.traceId, 'a'.repeat(32));
  assert.equal(records[0]!.spanId, 'b'.repeat(16));
  assert.equal(records[1]!.traceId, undefined);
  assert.equal(records[1]!.spanId, undefined);
});

test("the sink writes JSON lines and creates the log directory first", (t) => {
  const file = fixture(t);
  const sink = createRotatingLogFileSink({ filePath: file });
  sink.write({ entry: entry(1) });
  sink.write({ entry: entry(2) });
  assert.deepEqual(fs.readdirSync(path.dirname(path.dirname(file))), ["logs"]);
  assert.deepEqual(fs.readFileSync(file, "utf8").trimEnd().split("\n").map(l => JSON.parse(l).seq), [1, 2]);
});

test("rotation moves the full file to .1 (replacing the older .1) before exceeding the cap", (t) => {
  const file = fixture(t);
  const sink = createRotatingLogFileSink({ filePath: file }, { maxBytes: lineBytes * 2 });
  for (let seq = 1; seq <= 5; seq += 1) sink.write({ entry: entry(seq) });
  const seqs = (p: string) => fs.readFileSync(p, "utf8").trimEnd().split("\n").map(l => JSON.parse(l).seq);
  assert.deepEqual(seqs(`${file}.1`), [3, 4]);
  assert.deepEqual(seqs(file), [5]);
});

test("rotation counts an existing file's size from before this process started", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(entry(1))}\n`);
  const sink = createRotatingLogFileSink({ filePath: file }, { maxBytes: lineBytes * 1 });
  sink.write({ entry: entry(2) });
  assert.equal(JSON.parse(fs.readFileSync(file + ".1", "utf8")).seq, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).seq, 2);
});

test("a failed write disables the sink silently instead of throwing", (t) => {
  const file = fixture(t);
  failWrites(t);
  const sink = createRotatingLogFileSink({ filePath: file });
  assert.doesNotThrow(() => sink.write({ entry: entry(1) }));
  assert.equal(sink.isHealthy(), false);
});

test("the tail reader joins .1 then the current file, oldest first, and skips torn lines", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file + ".1", `${JSON.stringify(entry(1))}\n${JSON.stringify(entry(2))}\n`);
  fs.writeFileSync(file, `${JSON.stringify(entry(3))}\n{"seq":4,"at":"2026`);
  assert.deepEqual(readLogFileTail({ filePath: file })!.map(e => e.seq), [1, 2, 3]);
  assert.deepEqual(readLogFileTail({ filePath: file }, { maxEntries: 2 })!.map(e => e.seq), [2, 3]);
});

test("the tail reader honors the byte budget and drops the partial first line", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file + ".1", [1, 2, 3].map(s => `${JSON.stringify(entry(s))}\n`).join(""));
  fs.writeFileSync(file, [4, 5].map(s => `${JSON.stringify(entry(s))}\n`).join(""));
  // Budget covers the 2 current lines plus 1.5 rotated lines: the half line is dropped.
  const result = readLogFileTail({ filePath: file }, { maxBytes: Math.floor(lineBytes * 3.5) });
  assert.deepEqual(result!.map(e => e.seq), [3, 4, 5]);
});

test("the tail reader returns null when no log file exists", (t) => {
  const file = fixture(t);
  assert.equal(readLogFileTail({ filePath: file }), null);
});

test("serverLogFilePaths puts both processes' logs under <site>/ops/logs", () => {
  assert.deepEqual(serverLogFilePaths({ siteDir: "/sites/acme" }), {
    server: path.join("/sites/acme", "ops", "logs", "server.log"),
    daemon: path.join("/sites/acme", "ops", "logs", "daemon.log"),
  });
});

test("attach flushes already-buffered lines, then persists new ones; reads merge both processes' files by time", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  const marker = `attach-${process.pid}`;
  getServerLogBuffer().append({ level: "warn", source: "server", message: `${marker} before attach` });
  fs.writeFileSync(path.join(path.dirname(file), "daemon.log"), `${JSON.stringify({ seq: 1, at: "2000-01-01T00:00:00.000Z", level: "error", source: "daemon", message: `${marker} from the daemon` })}\n`);
  const detach = attachServerLogFile({ filePath: file }, { alsoRead: [path.join(path.dirname(file), "daemon.log")] });
  try {
    getServerLogBuffer().append({ level: "error", source: "server", message: `${marker} after attach` });
    const written = fs.readFileSync(file, "utf8");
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

test("through the real filesystem: files are owner-only, and a missing pair of files reads as not capturing", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-server-logs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = serverLogFilePaths({ siteDir: dir });
  createRotatingLogFileSink({ filePath: files.daemon }).write({ entry: entry(7, "written by the daemon") });
  const detach = attachServerLogFile({ filePath: files.server }, { alsoRead: [files.daemon] });
  try {
    assert.ok(readProcessServerLogs().entries.some(e => e.message === "written by the daemon"));
    assert.equal((fs.statSync(files.daemon).mode & 0o777).toString(8), "600");
  } finally {
    detach();
  }
  fs.writeFileSync(path.join(dir, "none"), "blocks directory creation");
  const missing = attachServerLogFile({ filePath: path.join(dir, "none", "server.log") }, { alsoRead: [path.join(dir, "none", "daemon.log")] });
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

test("a disabled sink drops later entries even if the filesystem recovers", (t) => {
  const file = fixture(t);
  const failure = failWrites(t);
  const sink = createRotatingLogFileSink({ filePath: file });
  sink.write({ entry: entry(1) });
  failure.mock.restore();
  syncBuiltinESMExports();
  sink.write({ entry: entry(2) });
  assert.equal(sink.isHealthy(), false);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  assert.deepEqual(fs.readdirSync(path.dirname(path.dirname(file))), ["logs"]);
});

test("the tail reader ignores non-entries without losing valid adjacent entries", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  const invalid = [null, 7, { ...entry(2), seq: "2" }, { ...entry(3), at: 3 },
    { ...entry(4), level: false }, { ...entry(5), source: null }, { ...entry(6), message: [] }];
  fs.writeFileSync(file, [entry(1), ...invalid, entry(7)].map(value => JSON.stringify(value)).join("\n"));
  assert.deepEqual(readLogFileTail({ filePath: file }), [entry(1), entry(7)]);
});

test("the tail reader can recover a rotated file when the current file is absent", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file + ".1", `${JSON.stringify(entry(1))}\n`);
  assert.deepEqual(readLogFileTail({ filePath: file }), [entry(1)]);
});

test("a current file that fills the byte budget excludes the rotated file and its own first fragment", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file + ".1", `${JSON.stringify(entry(1))}\n`);
  fs.writeFileSync(file, [2, 3, 4].map(seq => `${JSON.stringify(entry(seq))}\n`).join(""));
  assert.deepEqual(readLogFileTail({ filePath: file }, { maxBytes: Math.floor(lineBytes * 1.5) }), [entry(4)]);
});

test("files disappearing between stat and read are treated as empty tails", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(entry(2))}\n`);
  fs.writeFileSync(file + ".1", `${JSON.stringify(entry(1))}\n`);
  t.mock.method(fs, "openSync", () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); });
  syncMocks(t);
  assert.deepEqual(readLogFileTail({ filePath: file }), []);
});

test("the default filesystem reader returns null for an absent log pair", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-missing-logs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(readLogFileTail({ filePath: path.join(dir, "missing.log") }), null);
  assert.equal(readLogFileEntries({ filePath: path.join(dir, "missing.log") }, { maxBytes: 100 }), null);
});

test("through the real filesystem: rotation renames the full file to .1 and starts a fresh current file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-rotate-logs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "logs", "server.log");
  const sink = createRotatingLogFileSink({ filePath: file }, { maxBytes: lineBytes * 2 });
  for (let seq = 1; seq <= 3; seq += 1) sink.write({ entry: entry(seq) });
  const seqs = (p: string) => fs.readFileSync(p, "utf8").trimEnd().split("\n").map(l => JSON.parse(l).seq);
  assert.deepEqual({ rotated: seqs(`${file}.1`), current: seqs(file) }, { rotated: [1, 2], current: [3] });
});

test("an empty current file contributes nothing and leaves the whole byte budget to the rotated file", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file + ".1", [1, 2].map(seq => `${JSON.stringify(entry(seq))}\n`).join(""));
  fs.writeFileSync(file, "");
  assert.deepEqual(readLogFileTail({ filePath: file }, { maxBytes: lineBytes * 2 }), [entry(1), entry(2)]);
});

test("a byte budget that starts exactly on a line boundary retains that whole first line", (t) => {
  const file = fixture(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, [1, 2, 3].map(seq => `${JSON.stringify(entry(seq))}\n`).join(""));
  assert.deepEqual(readLogFileTail({ filePath: file }, { maxBytes: lineBytes * 2 }), [entry(2), entry(3)]);
});

test("a permission-denied daemon log leaves the rotated and server logs readable", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "server-log-permissions-"));
  const server = path.join(dir, "server.log");
  const daemon = path.join(dir, "daemon.log");
  fs.writeFileSync(server, `${JSON.stringify(entry(1, "readable server log"))}\n`);
  fs.writeFileSync(daemon, `${JSON.stringify(entry(2, "unreadable daemon log"))}\n`);
  fs.writeFileSync(`${daemon}.1`, `${JSON.stringify(entry(3, "readable rotated daemon log"))}\n`);
  const detach = attachServerLogFile({ filePath: server }, { alsoRead: [daemon] });
  t.after(() => { detach(); fs.rmSync(dir, { recursive: true, force: true }); });

  const open = fs.openSync;
  const denied = Object.assign(new Error("Permission denied"), { code: "EACCES" });
  const read = t.mock.method(fs, "openSync", (file: Parameters<typeof open>[0], flags: string | number, mode?: number) => {
    if (file === daemon && flags === "r") throw denied;
    return open(file, flags, mode);
  });

  syncMocks(t);
  const result = readProcessServerLogs();
  assert.ok(read.mock.calls.some(call => call.error === denied), "the active daemon log was refused");
  assert.equal(result.capturing, true, "the other logs are still being captured");
  const messages = result.entries.map(entry => entry.message);
  assert.ok(messages.includes("readable server log"), "the server log remains readable");
  assert.ok(messages.includes("readable rotated daemon log"), "the rotated daemon log remains readable");
  assert.ok(!messages.includes("unreadable daemon log"), "the file that could not be read is omitted");
});
