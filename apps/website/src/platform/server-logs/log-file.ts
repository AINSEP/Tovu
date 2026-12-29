/**
 * @file Persisted tail of the server log buffer: one JSON entry per line in `<file>`, rotated to
 * `<file>.1` at a size cap, so recent errors survive a crash/restart and so a SECOND process (the
 * agent daemon, where the daemon-path chat tool runs) can read what the main process captured. The
 * writing and reading are the engine's (`@jini-ai/observability/log-file`); this file pins Tovu's
 * retention in one place, because a reader must use the same retention as the writer.
 *
 * One writer per file: only the process that owns the console tee writes; readers only read. Entries
 * arrive already redacted from the buffer, and the sink masks them again with the same redactor, so
 * nothing unredacted ever reaches disk.
 *
 * Writes are synchronous, like `console.*` itself to a file or pipe, so a crash right after an error
 * line still leaves that line on disk. A write failure (disk full, permissions) silently disables
 * the sink: it must never log about itself, because its own log line would come straight back here.
 */
import type { ServerLogEntry } from "@jini-ai/core/contracts/site/platform-server-logs";
import { createRotatingLogFileSink, readLogFileEntries, type LogFileSink } from "@jini-ai/observability/log-file";

import { DEFAULT_MAX_ENTRIES, redactServerLogText } from "./log-buffer.js";

/** `<file>` and `<file>.1`: at most about 2 x the file cap on disk. */
const KEEP_FILES = 2;
const DEFAULT_LOG_FILE_MAX_BYTES = 5_000_000;
const LOG_TAIL_BYTES = 2_000_000;

/**
 * Appends entries as JSON lines, rotating `<file>` to `<file>.1` (replacing any older `.1`) before a
 * write would push it past the cap.
 * @param required The log file path.
 * @param optional The size cap of one file.
 * @returns The sink; `write` never throws and an unhealthy sink drops everything.
 */
export function createServerLogFileSink({ filePath }: { filePath: string }, { maxBytes = DEFAULT_LOG_FILE_MAX_BYTES }: { maxBytes?: number } = {}): LogFileSink {
  return createRotatingLogFileSink({ filePath }, { maxBytes, keepFiles: KEEP_FILES, redact: redactServerLogText });
}

/**
 * Reads the newest whole entries from `<file>.1` then `<file>`, at most 2 MB in total.
 * @param required The log file path.
 * @returns Up to the buffer's own cap of entries, oldest first, or null when neither file exists.
 */
export function readServerLogFile({ filePath }: { filePath: string }): ServerLogEntry[] | null {
  // The engine types a line's source as plain text; Tovu only ever writes `server` or `daemon`.
  return readLogFileEntries({ filePath }, { maxLines: DEFAULT_MAX_ENTRIES, keepFiles: KEEP_FILES, maxBytes: LOG_TAIL_BYTES }) as ServerLogEntry[] | null;
}
