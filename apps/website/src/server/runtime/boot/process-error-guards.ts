import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { formatErrorForLog } from "@jini-ai/core";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";

import { redactedTovuError } from "@tovu/contracts/diagnostics-redaction";
import { bindProcessIncidentReporter } from "#src/platform/observability/process-incident-reporter";

/**
 * @file Process-level safety net for an unhandled promise rejection escaping every route/middleware
 * layer beneath it — the systemic half of a live-found crash (2026-08-16): an admin route that
 * decrypts a stored secret (`publish-credentials.ts`'s `POST .../:id/verify`) threw on a missing
 * site key with no surrounding try/catch, Express 4 does not catch an async handler's own rejection
 * (that is an Express 5 behavior change, not available here — `package.json` pins `express` to
 * `^4.21.2`), and nothing anywhere in `src/` was listening for `unhandledRejection` either — so
 * Node's own default (`--unhandled-rejections=throw`, terminate the process when no listener is
 * registered) took down the ENTIRE server on one caller's bad request, not just that one request.
 *
 * The route/store-level fix (`publish-credentials/store.ts`'s `decryptRecord`, now converting a raw
 * keyring/sealer error into the typed `PublishCredentialSecretStoreUnconfiguredError` `publish-
 * credentials.ts`'s `sendStoreError` already knows how to map to a 503) closes THAT specific gap.
 * This module is the fleet-wide half: this codebase has no lint rule or type check that would catch
 * a missing try/catch around a decrypting call in some FUTURE route, so a single bug in one route
 * must not be able to repeat the same whole-server outage again.
 *
 * Deliberately logs and continues rather than logging and exiting: this is a multi-tenant,
 * multi-workspace server (`project_tovu_workspace_multitenancy`), not a single-request process — one
 * caller's bug ending every OTHER workspace's in-flight and future requests is a worse outcome than
 * the one request that actually failed underneath the rejection returning a 500/hanging. This is the
 * mirror image of `index.ts`'s OTHER fail-fast behavior (`process.exit(1)` when a CRITICAL boot
 * module never becomes ready): that one is a startup-time gate deciding whether to accept traffic AT
 * ALL; this one is a runtime guard deciding whether one bad REQUEST gets to end every other request
 * too. Different question, different answer — this file does not touch or weaken the boot gate.
 *
 * `uncaughtException` (a synchronous throw, not an async rejection) is deliberately NOT handled the
 * same way here: Node's own guidance is that resuming normal operation after a truly uncaught
 * synchronous exception is unsafe (the process may be in a corrupted state in a way an unhandled
 * promise rejection is not), and the concrete bug this file fixes is specifically the async-rejection
 * shape (Express 4 swallowing nothing, propagating a rejected promise nowhere). Node's fatal
 * behavior (log to stderr, exit) is retained, with a bounded telemetry drain before exiting
 * when the caller supplies a flush port. Without one, a monitor leaves Node's listeners intact.
 *
 * Architectural role:
 * Boot-time process wiring, `apps/website/src/server/runtime/boot/` sibling to `registerPluginSdkResolver()` (see that
 * file's own header for this directory's shared "one real top-level boot path, testable via an
 * injectable seam" shape, reused here). Called from `index.ts`'s `main()` — `index.ts` is that one
 * real top-level boot path (never imported by a test), so this file itself must expose the actual
 * `process.on()` registration as an exported, directly callable, directly testable unit rather than
 * an inline, untestable side effect of importing `index.ts`.
 */

interface InstallUnhandledRejectionGuardOptions {
  /** Test seam: defaults to `console.error`. Every unhandled rejection logs unconditionally,
   *  regardless of this override — logging is the whole point of this guard (a rejection that is
   *  caught here must still read as a real bug in whatever log this process writes to, never a
   *  silent drop), so a test can assert on a stub without needing to capture real stdout/stderr. */
  readonly log?: (message: string, reason: unknown) => void;
}

/**
 * Registers a process-wide `unhandledRejection` listener. Node only terminates the process on an
 * unhandled rejection when NO listener is registered at all — installing one, even one that only
 * logs, is itself the entire fix; multiple listeners (e.g. a second call, or a test's own scoped
 * registration) are harmless, Node simply invokes all of them, so this is deliberately NOT guarded
 * against being called more than once the way `registerPluginSdkResolver` is (that function's own
 * "exactly once" contract exists for a security-relevant module-resolution hook; a duplicate log
 * line here carries no equivalent risk).
 *
 * @returns An uninstall function that removes exactly this call's listener — production's one real
 *   caller (`index.ts`'s `main()`) never calls it (the guard should live for the process's entire
 *   life), but a test needs it to avoid leaking a listener into a later, unrelated test in the same
 *   process and eventually tripping Node's `MaxListenersExceededWarning`.
 * @complexity O(1) — one `process.on()` registration.
 * @overallScore 100
 */
export function installUnhandledRejectionGuard(options: InstallUnhandledRejectionGuardOptions = {}): () => void {
  const log =
    options.log ??
    ((message: string, reason: unknown) => {
      console.error(message, formatErrorForLog({ error: reason }, TOVU_ERROR_REDACTION_OPTIONS));
    });
  const handler = (reason: unknown): void => {
    log("[unhandledRejection] an async operation rejected with no catch anywhere in its chain — logged, not fatal:", reason);
  };
  process.on("unhandledRejection", handler);
  return () => process.off("unhandledRejection", handler);
}

type ScheduleFatalExit = (required: { callback: () => void; delayMs: number }) => () => void;

const scheduleFatalExit: ScheduleFatalExit = ({ callback, delayMs }) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

function fatalDrain(
  { flush, exit }: { flush: () => Promise<void>; exit: (code: number) => void },
  { schedule = scheduleFatalExit, timeoutMs = 2_000 }: { schedule?: ScheduleFatalExit; timeoutMs?: number } = {},
): void {
  let exited = false;
  const finish = (): void => {
    if (exited) return;
    exited = true;
    cancel();
    exit(1);
  };
  const cancel = schedule({ callback: finish, delayMs: Math.min(timeoutMs, 2_000) });
  // Fatal shutdown still exits if the already-reported crash prevents telemetry flushing.
  void Promise.resolve().then(flush).then(finish, finish);
}

/** Own a process incident once. Without a drain, observe fatal events while the host owns exit. */
export function installProcessErrorReporting(
  required: { tracker: Pick<Tracker, "error">; processRole: "server" | "daemon" | "desktop-main" },
  optional: { target?: Pick<NodeJS.EventEmitter, "on" | "off">; flush?: () => Promise<void>;
    exit?: (code: number) => void; timeoutMs?: number; log?: (message: string, error: Error) => void;
    reporter?: Pick<ErrorReporter, "record">; schedule?: ScheduleFatalExit } = {},
): () => void {
  const { tracker, processRole } = required;
  const { reporter, flush } = optional;
  const target = optional.target ?? process;
  const exit = optional.exit ?? ((code: number) => process.exit(code));
  let crashing = false;
  const record = ({ error, operation }: { error: unknown; operation: string }): void => {
    try {
      const attributes = { process: processRole };
      if (reporter) { reporter.record({ error, operation, step: operation }, { attributes }); return; }
      tracker.error({ error: error instanceof Error ? error : redactedTovuError({ error }) }, { context: { operation, attributes } });
    } catch { /* A broken sink cannot interrupt the guard or fatal drain. */ }
  };
  const onRejection = (error: unknown): void => record({ error, operation: "process.unhandled_rejection" });
  const onUncaught = (error: unknown): void => {
    if (crashing) return;
    crashing = true;
    // The legacy host keeps its logger until it binds the reporter. Reporter mode has one sink.
    if (!reporter && flush) logLegacyFatal({ error }, { log: optional.log });
    record({ error, operation: "process.uncaught_exception" });
    if (flush) fatalDrain({ flush, exit }, optional);
  };
  const fatalEvent = flush ? "uncaughtException" : "uncaughtExceptionMonitor";
  target.on("unhandledRejection", onRejection);
  target.on(fatalEvent, onUncaught);
  // Bound here, not by each entry point: backup, import, trash and plugin bindings made at module load
  // drop their causes without it, and `tovu serve` and the daemon each forgot to bind it.
  const previous = reporter ? bindProcessIncidentReporter({ reporter }) : undefined;
  return () => {
    target.off("unhandledRejection", onRejection);
    target.off(fatalEvent, onUncaught);
    if (reporter) bindProcessIncidentReporter({ reporter: previous });
  };
}

function logLegacyFatal(
  { error }: { error: unknown },
  { log = (_message, failure) => console.error(failure) }: { log?: (message: string, error: Error) => void } = {},
): void {
  try {
    log("[uncaughtException] fatal; exiting after telemetry flush:", error instanceof Error ? error : redactedTovuError({ error }));
  } catch { /* A broken stderr must not skip the report, fatal drain and exit. */ }
}

/** Report a rejected Tovu boot and terminate, including when stderr itself fails.
 * A boot failure leaves index.ts's reserved listener serving 503 forever, so it cannot use the
 * request-time rejection guard's log-and-continue policy. Dependencies are injectable for unit tests.
 * The raw reason rides along so an unexpected composition failure keeps its stack in server.log.
 * @param error The rejected startup reason; Error messages and non-Error reasons are retained.
 * @returns Schedules exit after the bounded drain when the site has a reporter.
 * @complexity O(n) time/space in diagnostic length; one log and one exit.
 */
export function reportFatalBootFailure(
  { error }: { error: unknown },
  { incidents, log = console.error, exit = (code: number) => process.exit(code) }: {
    incidents?: { reporter: Pick<ErrorReporter, "record">; flush: () => Promise<void> };
    log?: (message: string, reason: unknown) => void; exit?: (code: number) => void;
  } = {},
): void {
  try {
    const reason = error instanceof Error ? error.message : String(error);
    log(`[boot] Tovu failed to start: ${reason.replace(/\s+/g, " ")}. Restart Tovu after resolving this error; if the site is running in another app, stop it there first.`, error);
  } finally {
    if (!incidents) exit(1);
    else {
      try { incidents.reporter.record({ error, operation: "server.boot", step: "Start the site" }); }
      catch (recordError) {
        /* The original diagnostic still owns stderr if recording fails. */
        console.debug("Could not record the boot failure", describeErrorForLog({ err: recordError }));
      } finally {
        fatalDrain({ flush: incidents.flush, exit });
      }
    }
  }
}
