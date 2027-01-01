/**
 * @file Persisted tail of the server log buffer: one JSON entry per line in
 * `<file>`, rotated to `<file>.1` at a size cap, so recent errors survive a crash/restart and so a
 * SECOND process (the agent daemon, where the daemon-path chat tool runs) can read what the main
 * process captured.
 *
 * One writer per file: only the process that owns the console tee writes; readers only read. Entries
 * arrive already redacted from the buffer, so nothing unredacted ever reaches disk.
 *
 * Writes are synchronous, like `console.*` itself to a file or pipe, so a crash right after an error
 * line still leaves that line on disk. A write failure (disk full, permissions) silently disables
 * the sink: it must never log about itself, because its own log line would come straight back here.
 */
import { statSync } from "node:fs";
import { createRotatingLogFileSink as createSink, readLogFileEntries } from "@jini-ai/observability/log-file";
import type { ServerLogEntry } from "@jini-ai/core/contracts/site/platform-server-logs";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

/**
 * Each process owns a separate JSONL file. Synchronous writes survive an immediate exit.
 * Appends entries as JSON lines, rotating `<file>` to `<file>.1` (replacing any older `.1`) before
 * a write would push it past `maxBytes`. At most about 2 x maxBytes on disk.
 * @param required The log file path.
 * @param optional Size cap.
 * @returns The sink.
 * @complexity O(entry size) per write; the first write initializes rotation state.
 */
export function createRotatingLogFileSink(required: { filePath: string }, { maxBytes = 5_000_000 } = {}) {
  // isHealthy() is false once a write has failed; the sink then drops everything.
  return createSink(required, { keepFiles: 2, maxBytes, redact: ({ text }) => redactSecretShapes({ text }).text });
}

// Read generations separately so a denied file cannot hide a readable sibling or the other process.
/**
 * Reads the newest entries from `<file>.1` then `<file>`, at most `maxBytes` in total.
 * @param required The log file path.
 * @param optional Byte budget and entry cap.
 * @returns Entries oldest first, or null when neither file exists.
 * @complexity O(maxBytes).
 */
export function readLogFileTail({ filePath }: { filePath: string }, { maxBytes = 2_000_000, maxEntries = 2_000 } = {}): ServerLogEntry[] | null {
  const entries: ServerLogEntry[] = [];
  let found = false;
  for (const file of [filePath, filePath + ".1"]) {
    if (maxBytes <= 0 || entries.length >= maxEntries) break;
    try {
      const size = statSync(file).size;
      found = true;
      // Include the preceding newline to prove a line exactly on the budget boundary is complete.
      // Count entries after parsing so torn lines do not consume the entry limit.
      // Parses complete log entries, ignoring malformed fragments and torn lines. O(text length).
      // A torn final line from a crash mid-write is skipped, not fatal.
      const lines = readLogFileEntries({ filePath: file }, { keepFiles: 1, maxBytes: maxBytes + 1, maxLines: maxBytes });
      entries.unshift(...(lines ?? []).slice(-maxEntries) as ServerLogEntry[]);
      maxBytes -= size;
    } catch {
      // A sibling process may rotate or remove its file during a read.
    }
  }
  return found ? entries.slice(-maxEntries) : null;
}
