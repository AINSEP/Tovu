/**
 * @file One site's durable log as written by the shared agent daemon. The daemon hosts several
 * sites, so a process-wide file would show one site's lines to another: each site scope writes here
 * only what it knows is its own site's. Process-wide lines stay on the process console.
 */
import { format } from "node:util";

import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { describeLogMeta, type LogDiagnosticsSink } from "@jini-ai/core/primitives";
import type { ServerLogLevel } from "@jini-ai/core/contracts/site/platform-server-logs";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

import { serverLogFilePaths } from "./index.js";
import { createLogBuffer } from "./log-buffer.js";
import { createRotatingLogFileSink } from "./log-file.js";

export type SiteConsole = Pick<Console, "error" | "warn" | "info" | "log">;

export interface SiteLog {
  /** Prints as the process console does, then files the line in this site's `daemon.log`. */
  readonly console: SiteConsole;
  /** For `createConsoleLogger`: files only, since the logger has already printed the line. */
  readonly diagnostics: LogDiagnosticsSink;
}

/**
 * @param required The site's directory.
 * @param optional Console to print through (tests); read per call, so a later capture still applies.
 * @returns The site's console and logger sink. A failed write never throws.
 * @complexity O(line length) per line.
 */
export function createSiteLog(required: { siteDir: string }, optional: { console?: SiteConsole } = {}): SiteLog {
  const sink = createRotatingLogFileSink({ filePath: serverLogFilePaths({ siteDir: required.siteDir }).daemon });
  // The buffer is only the existing redact-and-cap step in front of the file; it retains one line.
  const buffer = createLogBuffer({ redact: ({ text }) => redactSecretShapes({ text }).text }, { maxEntries: 1 });
  buffer.subscribe({ listener: entry => sink.write({ entry }) });
  const file = (level: ServerLogLevel, args: unknown[]) => {
    // A log line must never fail a run.
    orFallbackSync({ work: () => { buffer.append({ level, source: "daemon", message: format(...args) }); }, fallback: undefined, step: "Write a site log line" });
  };
  const print = (method: keyof SiteConsole, level: ServerLogLevel) => (...args: unknown[]) => {
    (optional.console ?? globalThis.console)[method](...args);
    file(level, args);
  };
  return {
    console: { error: print("error", "error"), warn: print("warn", "warn"), info: print("info", "info"), log: print("log", "info") },
    diagnostics: ({ level, message, meta, error }) => {
      const details = [meta && describeLogMeta({ meta }), error !== undefined && describeErrorForLog({ err: error })];
      file(level, [message, ...details.filter(Boolean)]);
    },
  };
}
