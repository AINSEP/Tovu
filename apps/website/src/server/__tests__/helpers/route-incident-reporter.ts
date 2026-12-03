/**
 * @file The one route-incident fixture for tests that call a Jini route's `handle` directly (P4-T3b).
 * A route's in-route incident goes through `reportInternalError`; in production that is the owning
 * site's reporter (`createReporterRouteInternalError`), so a test binds the same factory over a
 * recording reporter instead of the retired legacy sink. Each call builds a fresh reporter: no two
 * tests share incident memory, and a test that needs one ID across several boundaries passes the
 * same instance to each of them.
 */
import assert from "node:assert/strict";
import type { ReportRouteInternalError, RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { ErrorReport } from "@jini-ai/core/contracts/observability";
import type { TrackerErrorContext } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { createErrorReporter, NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { createRecordingLogger, createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { Clock } from "@jini-ai/core/primitives/time";
import { createReporterRouteInternalError } from "@jini-ai/http-kit";
import { createTovuErrorReporter } from "../../runtime/composition/error-reporter.js";

/** Fixed time of every fixture record. */
const FIXTURE_ISO = "2026-01-01T00:00:00.000Z";

/** Enough IDs for any single test. The `7E57` group keeps every ID non-numeric, so no PII pattern (card numbers) can rewrite it in a message. */
const FIXTURE_ERROR_IDS = Array.from({ length: 256 }, (_, index) => `ERR-7E57-0000-0000-${index.toString(16).toUpperCase().padStart(4, "0")}`);

/** What one fixture hands a test: the route port to bind, and the recorder behind it. */
export type RouteIncidentFixture = ReturnType<typeof createRecordingReporter> & {
  /** Bind as a route's `reportInternalError`; every call is one record through `reporter`. */
  readonly reportInternalError: ReportRouteInternalError;
  /** Bind as a route host's or mount's `errors`: the same reporter, with operation tracking off. */
  readonly errors: RouteErrorPorts;
};

/**
 * A fresh reporter-backed `reportInternalError` and the recording reporter it writes through.
 * @returns `reportInternalError` and `errors` plus `reporter`, `entries` (host records) and `reports` (tracker reports) of the same instance.
 */
export function createRouteIncidentReporter(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): RouteIncidentFixture {
  const recorded = createRecordingReporter({ ids: FIXTURE_ERROR_IDS, iso: FIXTURE_ISO });
  return {
    ...recorded,
    reportInternalError: createReporterRouteInternalError({ reporter: recorded.reporter }),
    errors: { reporter: recorded.reporter, observability: { trackOperation: () => NOOP_OPERATION_TRACKER } },
  };
}

/** Observe the same incident before and after the production tracker adapter redacts it. */
export function createComposedIncidentReporter({ clock }: { clock: Clock }, _optional = {}): RouteIncidentFixture & {
  readonly forwarded: { error: Error; context: TrackerErrorContext | undefined }[];
} {
  const { logger, entries } = createRecordingLogger();
  const reports: ErrorReport[] = [];
  const forwarded: { error: Error; context: TrackerErrorContext | undefined }[] = [];
  const reporter = createTovuErrorReporter({
    clock, logger, versions: { app: "0.0.0-test", jini: "0.0.0-test" },
    tracker: { error: ({ error }, options) => { forwarded.push({ error, context: options?.context }); } },
  }, {
    createReporter: (ports, options) => createErrorReporter({
      ...ports, observability: { reportError: report => {
        reports.push(report);
        return ports.observability.reportError(report);
      } },
    }, options),
  });
  return { reporter, reports, entries, forwarded,
    reportInternalError: createReporterRouteInternalError({ reporter }),
    errors: { reporter, observability: { trackOperation: () => NOOP_OPERATION_TRACKER } },
  };
}

export function assertRecordedIncidentId({ report }: { report: ErrorReport | undefined }, _optional = {}): string {
  const id = report?.context.incidentId;
  assert.ok(typeof id === "string");
  assert.match(id, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  return id;
}

/**
 * The reporter-backed twin of the retired console-line assertion: exactly one host record per expected
 * diagnostic, each under `step`, with a well-formed error ID and a (redacted) diagnostic matching the regex.
 * @returns the recorded error IDs, in order, so a test can compare them with the reply's `errorId` / `requestId`.
 */
export function assertIncidentDiagnostics(
  { incidents, step, diagnostics }: { incidents: Pick<RouteIncidentFixture, "entries">; step: string; diagnostics: readonly RegExp[] },
  _optional: Record<string, never> = {},
): string[] {
  assert.equal(incidents.entries.length, diagnostics.length);
  return incidents.entries.map((entry, index) => {
    const meta = entry.meta as { errorId: string; step: string; diagnostic: string };
    assert.match(meta.errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.equal(meta.step, step);
    assert.match(meta.diagnostic, diagnostics[index]!);
    return meta.errorId;
  });
}
