import type { ServerLogEntry, ServerLogLevel, ServerLogMetadata, ServerLogSource } from "@jini-ai/core/contracts/site/platform-server-logs";
import { createLogBuffer as createRing, readStructuredLogRecord, type LogBufferOptions, type LogRedactor } from "@jini-ai/observability/log-file";

interface ServerLogAppendInput {
  readonly level: ServerLogLevel;
  readonly source: ServerLogSource;
  readonly message: string;
}

export interface ServerLogBuffer {
  append(input: ServerLogAppendInput): ServerLogEntry;
  /** Oldest first. A copy: callers may not mutate the buffer through it. */
  entries(): readonly ServerLogEntry[];
  /** Called with each stored (redacted) entry; returns unsubscribe. A throwing listener is ignored. */
  subscribe(required: { listener: (entry: ServerLogEntry) => void }, optional?: Record<string, never>): () => void;
}

export const DEFAULT_MAX_ENTRIES = 2_000;

type Options = Pick<LogBufferOptions, "maxBytes" | "maxEntries" | "maxMessageLength" | "now"> & {
  readonly metadata?: () => ServerLogMetadata;
};

/** Capture host identity and live trace IDs at append time. Redaction must precede storage. */
export function createLogBuffer({ redact }: { redact: LogRedactor }, { metadata, ...limits }: Options = {}): ServerLogBuffer {
  const ring = createRing({
    maxEntries: DEFAULT_MAX_ENTRIES, maxBytes: 2_000_000, maxMessageLength: 8_000,
    ...limits, redact,
    decode: input => readStructuredLogRecord(input) ?? { message: input.message, event: "console", errorCode: null },
  });
  // Only the two site log sources can enter this ring. The engine also accepts other hosts' names.
  return {
    append: input => ring.append({ ...metadata?.(), ...input }) as ServerLogEntry,
    entries: () => ring.entries() as readonly ServerLogEntry[],
    subscribe: ({ listener }) => ring.subscribe({ listener: entry => listener(entry as ServerLogEntry) }),
  };
}
