import { statSync } from "node:fs";
import { createRotatingLogFileSink as createSink, readLogFileEntries } from "@jini-ai/observability/log-file";
import type { ServerLogEntry } from "@jini-ai/core/contracts/site/platform-server-logs";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

/** Each process owns a separate JSONL file. Synchronous writes survive an immediate exit. */
export function createRotatingLogFileSink(required: { filePath: string }, { maxBytes = 5_000_000 } = {}) {
  return createSink(required, { keepFiles: 2, maxBytes, redact: ({ text }) => redactSecretShapes({ text }).text });
}

// Read generations separately so a denied file cannot hide a readable sibling or the other process.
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
      const lines = readLogFileEntries({ filePath: file }, { keepFiles: 1, maxBytes: maxBytes + 1, maxLines: maxBytes });
      entries.unshift(...(lines ?? []).slice(-maxEntries) as ServerLogEntry[]);
      maxBytes -= size;
    } catch {
      // A sibling process may rotate or remove its file during a read.
    }
  }
  return found ? entries.slice(-maxEntries) : null;
}
