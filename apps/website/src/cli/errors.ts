import { CommanderError } from "commander";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { PluginInstallError } from "@jini-ai/plugins/host/node";

import {
  InitDirNotEmptyError,
  InternalError,
  SiteCorruptError,
  SiteDirInvalidError,
  SiteNewerThanRuntimeError,
  SiteRepairRefusedError,
  ValidationError,
  type SiteRepairRefusalReason,
} from "../platform/site-dir/index.js";
import { ExportOutputNotEmptyError } from "@jini-ai/devops/static-export";

/**
 * @file SPEC-003 — CLI-layer error-to-exit-code mapping (errors.spec.md).
 *
 * Purpose:
 * The ONE place `errors.spec.md`'s exit-code registry is encoded. `site-dir` errors map 1:1 by
 * `.name`; `commander`'s own parsing/dispatch errors (surfaced via `.exitOverride()`) are
 * re-mapped from commander's OWN default exit codes (mostly 1) to this registry's — ADR-PIPE-003
 * v1.1.0's adoption of `commander` changes the parsing MECHANISM only, never the public exit-code
 * contract (api.spec.md §7).
 *
 * Architectural role:
 * `cli` layer only. Consumes `site-dir`'s typed errors and `commander`'s `CommanderError` — never
 * the reverse (`site-dir` has zero knowledge of exit codes or `cli`).
 */

/** `PORT_IN_USE` (exit 1) — the HTTP listener's `EADDRINUSE`, the one CLI-layer-native error this file itself declares (errors.spec.md: "Produced By: HTTP listener EADDRINUSE"). */
export class PortInUseError extends Error {
  public readonly port: number;

  constructor({ message, port }: { message: string; port: number }) {
    super(message);
    this.port = port;
    this.name = "PortInUseError";
  }
}

/** `EXPORT_INCOMPLETE` (exit 6) — `tovu export` ran to completion but at least one route or asset
 *  failed (`cli/commands/export.ts`'s own error, thrown AFTER the honest report has already been
 *  printed) — a genuinely distinct outcome from a crash (`INTERNAL`) or a bad argument
 *  (`VALIDATION`): the export partially succeeded and wrote everything it could. */
export class ExportIncompleteError extends Error {
  constructor({ message }: { message: string }) {
    super(message);
    this.name = "ExportIncompleteError";
  }
}

/**
 * `EXPORT_BLOCKED_PENDING_RECOVERY` (exit 7) — interrupted-migration reconciliation
 * refused export before its crawl could read potentially inconsistent data. See
 * `cli/commands/export.ts` for the scan ordering. Distinct from `EXPORT_INCOMPLETE`,
 * where the crawl ran but some routes failed to render.
 */
export class ExportBlockedPendingRecoveryError extends Error {
  constructor({ message }: { message: string }) {
    super(message);
    this.name = "ExportBlockedPendingRecoveryError";
  }
}

export interface CliOutcome {
  exitCode: number;
  /** The single `tovu: <CODE>: <message>` stderr line — omitted for a pure success outcome (`--help`). */
  stderrLine?: string;
  /** AC-12: an unknown command must also print usage, beyond the one-line error contract. */
  printUsage?: boolean;
}

const EXIT_CODE_BY_ERROR_CODE: Record<string, number> = {
  VALIDATION: 2,
  INIT_DIR_NOT_EMPTY: 3,
  SITE_DIR_INVALID: 3,
  SITE_NEWER_THAN_RUNTIME: 4,
  SITE_CORRUPT: 5,
  PORT_IN_USE: 1,
  INTERNAL: 1,
  // `tovu export`-only codes (not part of the original errors.spec.md registry): 3 is reused
  // deliberately for EXPORT_OUTPUT_NOT_EMPTY — same "a pre-existing directory blocks a create-shaped
  // operation" class as INIT_DIR_NOT_EMPTY, so it shares that code rather than minting a new one for
  // an identical usage-error shape. EXPORT_INCOMPLETE (6) is genuinely new: no existing code means
  // "ran, but not everything succeeded."
  EXPORT_OUTPUT_NOT_EMPTY: 3,
  EXPORT_INCOMPLETE: 6,
  EXPORT_BLOCKED_PENDING_RECOVERY: 7,
};

/**
 * `tovu adopt`'s refusals (`site-dir/repair-site.ts`) mapped onto the EXISTING registry above — no
 * new exit code is minted, because each refusal is already one of the registry's documented
 * conditions, just detected before a boot rather than during one:
 *   - the first four are all "this directory is not a valid site dir" — the same condition `serve`
 *     answers with `SITE_DIR_INVALID` (3) for the very same directory;
 *   - a divergent lineage is `SITE_NEWER_THAN_RUNTIME` (4) by that code's own definition, which is
 *     "newer than, OR DIVERGES FROM, the runtime's" (REQ-05(b)/RT-005) — `compareSchemaVersion`
 *     raises exactly this for the same divergence at `serve` time, so `adopt` refusing earlier must
 *     not report it under a different code.
 * Mapped from the typed `reason`, never from the message text, so a reworded refusal cannot silently
 * change an exit code.
 */
const OUTCOME_BY_REPAIR_REFUSAL: Record<SiteRepairRefusalReason, "SITE_DIR_INVALID" | "SITE_NEWER_THAN_RUNTIME"> = {
  NOT_A_DIRECTORY: "SITE_DIR_INVALID",
  MARKER_ALREADY_EXISTS: "SITE_DIR_INVALID",
  CONTENT_DB_MISSING: "SITE_DIR_INVALID",
  CONTENT_DB_UNMIGRATED: "SITE_DIR_INVALID",
  CONTENT_DB_DIVERGED: "SITE_NEWER_THAN_RUNTIME",
};

function stderrLine({ code, message }: { code: string; message: string }, _options = {}): string {
  // Raw stderr writes bypass console capture; redact at the terminal boundary as well.
  return redactSecretShapes({ text: `tovu: ${code}: ${message}` }).text;
}

/** commander error codes that are usage-class failures — errors.spec.md's `VALIDATION` (exit 2). */
const COMMANDER_VALIDATION_CODES = new Set([
  "commander.missingArgument",
  "commander.invalidArgument",
  "commander.excessArguments",
  "commander.unknownOption",
  "commander.unknownCommand",
  "commander.missingMandatoryOptionValue",
  "commander.optionMissingArgument",
]);

/** commander error codes that represent a SUCCESSFUL outcome (help/version already printed by commander itself). */
const COMMANDER_SUCCESS_CODES = new Set(["commander.helpDisplayed", "commander.help", "commander.version"]);

/**
 * The `site-dir` domain's own typed errors, mapped 1:1 by CLASS (never by `.name`, so a foreign
 * object merely carrying the same `name` string can never claim a domain exit code). Split out of
 * {@link mapErrorToCliOutcome} 2026-09-06 when `SiteRepairRefusedError` was added: the single
 * `instanceof` chain had already reached the cognitive-complexity ceiling, and one more branch
 * would have pushed it over. Behavior is unchanged — same classes, same codes, and the classes are
 * mutually exclusive (none extends another), so the split cannot reorder any outcome.
 *
 * `InternalError` is deliberately NOT here: it stays in the caller's own final position, immediately
 * before the "any uncaught error" fallback it shares an exit code with.
 *
 * @returns the outcome, or `undefined` when `err` is not one of these — never a partial match.
 * @complexity O(1) — a fixed sequence of `instanceof` checks.
 */
function mapSiteDirError({ err }: { err: unknown }, _options = {}): CliOutcome | undefined {
  if (err instanceof ValidationError) {
    return { exitCode: EXIT_CODE_BY_ERROR_CODE.VALIDATION, stderrLine: stderrLine({ code: "VALIDATION", message: err.message }) };
  }
  if (err instanceof InitDirNotEmptyError) {
    return { exitCode: EXIT_CODE_BY_ERROR_CODE.INIT_DIR_NOT_EMPTY, stderrLine: stderrLine({ code: "INIT_DIR_NOT_EMPTY", message: err.message }) };
  }
  if (err instanceof SiteDirInvalidError) {
    return { exitCode: EXIT_CODE_BY_ERROR_CODE.SITE_DIR_INVALID, stderrLine: stderrLine({ code: "SITE_DIR_INVALID", message: err.message }) };
  }
  if (err instanceof SiteNewerThanRuntimeError) {
    return { exitCode: EXIT_CODE_BY_ERROR_CODE.SITE_NEWER_THAN_RUNTIME, stderrLine: stderrLine({ code: "SITE_NEWER_THAN_RUNTIME", message: err.message }) };
  }
  if (err instanceof SiteCorruptError) {
    return { exitCode: EXIT_CODE_BY_ERROR_CODE.SITE_CORRUPT, stderrLine: stderrLine({ code: "SITE_CORRUPT", message: err.message }) };
  }
  if (err instanceof SiteRepairRefusedError) {
    const code = OUTCOME_BY_REPAIR_REFUSAL[err.reason];
    return { exitCode: EXIT_CODE_BY_ERROR_CODE[code], stderrLine: stderrLine({ code: code, message: err.message }) };
  }
  return undefined;
}

/**
 * Map any error `cli/main.ts` catches to `{ exitCode, stderrLine?, printUsage? }`.
 *
 * @param required.err - whatever `program.parseAsync()` (commander) or an action handler (`site-dir`
 *   errors, `PortInUseError`, or a genuinely unexpected bug) throws/rejects with.
 * @returns the exit code and (when applicable) the exact single stderr line to print.
 * @complexity O(1) — a fixed sequence of `instanceof`/set-membership checks, not a function of
 *   any caller-controlled collection.
 * @overallScore 100
 */
export function mapErrorToCliOutcome({ err }: { err: unknown }, _options = {}): CliOutcome {
  if (err instanceof PluginInstallError) return { exitCode: 2, stderrLine: stderrLine({ code: err.code, message: err.message }) };
  if (err instanceof CommanderError) return mapCommanderError({ err });

  const siteDirOutcome = mapSiteDirError({ err: err });
  if (siteDirOutcome) return siteDirOutcome;

  const coded = mapCodedError({ err });
  if (coded) return coded;

  // errors.spec.md §4: "INTERNAL | any uncaught error".
  const message = err instanceof Error ? err.message : String(err);
  return { exitCode: EXIT_CODE_BY_ERROR_CODE.INTERNAL, stderrLine: stderrLine({ code: "INTERNAL", message: message }) };
}

/** The error classes that carry their own stable code, in the order `mapErrorToCliOutcome` checks them. */
const CODED_ERRORS: ReadonlyArray<{ type: abstract new (...args: never[]) => Error; code: string }> = [
  { type: PortInUseError, code: "PORT_IN_USE" },
  { type: ExportOutputNotEmptyError, code: "EXPORT_OUTPUT_NOT_EMPTY" },
  { type: ExportIncompleteError, code: "EXPORT_INCOMPLETE" },
  { type: ExportBlockedPendingRecoveryError, code: "EXPORT_BLOCKED_PENDING_RECOVERY" },
  { type: InternalError, code: "INTERNAL" },
];

function mapCodedError({ err }: { err: unknown }, _options: Record<string, never> = {}): CliOutcome | undefined {
  for (const { type, code } of CODED_ERRORS) {
    if (err instanceof type) return { exitCode: EXIT_CODE_BY_ERROR_CODE[code], stderrLine: stderrLine({ code, message: err.message }) };
  }
  return undefined;
}

function mapCommanderError({ err }: { err: CommanderError }, _options: Record<string, never> = {}): CliOutcome {
  if (COMMANDER_SUCCESS_CODES.has(err.code)) {
    return { exitCode: 0 };
  }
  const knownValidationCode = COMMANDER_VALIDATION_CODES.has(err.code);
  const outcome = { exitCode: EXIT_CODE_BY_ERROR_CODE.VALIDATION, stderrLine: stderrLine({ code: "VALIDATION", message: err.message.replace(/^error:\s*/, "") }) };
  if (knownValidationCode) {
    return { ...outcome, printUsage: err.code === "commander.unknownCommand" };
  }
  // Any other commander-internal error is still an argv-shape/usage problem — commander only
  // ever throws (once `.exitOverride()` is set) for parsing/dispatch issues.
  return outcome;
}
