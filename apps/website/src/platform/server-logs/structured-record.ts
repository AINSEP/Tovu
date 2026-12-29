import type { ServerLogLevel } from "@jini-ai/core/contracts/site/platform-server-logs";

export interface ServerLogFields {
  readonly event: string;
  readonly errorCode: string | null;
}

type CapturedRecord = ServerLogFields & { readonly message: string };

function isErrorCode(value: unknown): value is string | null {
  return value === null || typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
}

function isRecord(value: unknown, level: ServerLogLevel): value is ServerLogFields & {
  level: ServerLogLevel;
  message: string;
  meta?: unknown;
  error?: string;
} {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  // Admit only the host's envelope shape. The captured console method remains the level authority.
  return record.level === level && typeof record.event === "string" && /^[a-z][a-z0-9.]{0,63}$/.test(record.event)
    && typeof record.message === "string"
    && isErrorCode(record.errorCode)
    && (record.error === undefined || typeof record.error === "string");
}

function parseJson(message: string): unknown {
  try {
    return JSON.parse(message) as unknown;
  } catch {
    // Console output can contain partial JSON, especially from a child process that just exited.
    return undefined;
  }
}

/** Keep older console messages readable and promote captured logger fields before writing the file. */
export function readStructuredRecord(
  { message, level }: { message: string; level: ServerLogLevel },
  _optional: Record<string, never> = {},
): CapturedRecord | undefined {
  // Ordinary console output is common, and unusually large lines should go straight to the cap.
  if (!message.startsWith('{"level":') || message.length > 65_536) return undefined;
  const record = parseJson(message);
  if (!isRecord(record, level)) return undefined;
  try {
    const details = [record.message, record.meta === undefined ? undefined : JSON.stringify(record.meta), record.error];
    return { event: record.event, errorCode: record.errorCode, message: details.filter(Boolean).join(" ") };
  } catch (error) {
    // Deeply nested meta parses but overflows the stringifier; keep such a line as plain text.
    if (!(error instanceof RangeError)) throw error;
    return undefined;
  }
}
