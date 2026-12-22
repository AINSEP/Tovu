import assert from "node:assert/strict";
import test from "node:test";
import { createNoopObservabilityPort, type ErrorReport, type OperationTracker } from "@jini-ai/core/contracts/observability";
import type { Tracker, TrackerErrorContext } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { createTovuErrorReporter, trackerReportPort } from "../error-reporter.js";
import { runWithRequestOccurrence } from "#src/platform/observability/request-occurrence";

// Public key ID stays visible by policy; only the tail after the dot is the secret the Tovu shape blanks.
const TOVU_KEY_SECRET = "Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2";
const TOVU_KEY = `tovu_ak_0123456789ab.${TOVU_KEY_SECRET}`;
const CANARY = "canary-secret";
const VERSIONS = { app: "1.2.3", jini: "0.7.3" };
const CLOCK = { nowMs: () => Date.UTC(2026, 10, 25) };

/** Everything an error carries that a provider SDK could serialize: own props (enumerable or not), cause, name. */
function errorDump(value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const own = Object.fromEntries(Object.getOwnPropertyNames(value).map(key => [key, (value as unknown as Record<string, unknown>)[key]]));
  return { ...own, name: value.name, message: value.message, stack: value.stack, cause: errorDump(value.cause) };
}

/** A provider below the real Jini tracker facade: the actual site-provider payload, not a mock of the tracker. */
function recordingProvider(): { reports: ErrorReport[]; tracker: Tracker; dump: () => string } {
  const reports: ErrorReport[] = [];
  const port = { ...createNoopObservabilityPort({}), reportError: (report: ErrorReport) => { reports.push(report); } };
  const tracker = createTracker({ observability: port });
  return { reports, tracker, dump: () => JSON.stringify(reports.map(report => ({ ...report, error: errorDump(report.error) }))) };
}

function recordingLogger(): { calls: unknown[][]; logger: { warn: (...args: unknown[]) => void; error: (...args: unknown[]) => void } } {
  const calls: unknown[][] = [];
  return { calls, logger: { warn: (...args) => { calls.push(["warn", ...args]); }, error: (...args) => { calls.push(["error", ...args]); } } };
}

function recordingTracker(): { calls: Array<{ error: Error; context: TrackerErrorContext | undefined }>; tracker: Pick<Tracker, "error"> } {
  const calls: Array<{ error: Error; context: TrackerErrorContext | undefined }> = [];
  return { calls, tracker: { error: ({ error }, options) => { calls.push({ error, context: options?.context }); } } };
}

const OPERATION_TRACKER: OperationTracker = { end: () => {}, run: <T>(work: () => T): T => work() };

test("record with exactSecrets ['canary-secret'] never reaches the provider", () => {
  const provider = recordingProvider();
  const host = recordingLogger();
  const reporter = createTovuErrorReporter({ logger: host.logger, tracker: provider.tracker, clock: CLOCK, versions: VERSIONS });
  const error = new Error(`upstream rejected ${CANARY}`);
  error.stack = `${error.stack}\n    at handler (${CANARY}.js:1:1)`;
  assert.ok(error.message.includes(CANARY) && error.stack.includes(CANARY), "precondition: message and stack carry the canary");

  const { errorId } = reporter.record({ error, step: "Run nightly job", operation: "http.route" }, { exactSecrets: [CANARY] });

  assert.equal(provider.reports.length, 1);
  const sent = provider.reports[0]!;
  assert.ok(sent.error instanceof Error);
  assert.ok(!sent.error.message.includes(CANARY), "message redacted");
  assert.ok(!(sent.error.stack ?? "").includes(CANARY), "stack redacted");
  assert.ok(!provider.dump().includes(CANARY), "canary absent from everything the provider received");
  assert.ok(!("exactSecrets" in sent.context), "the private redaction input is never forwarded");
  assert.equal(sent.context.attributes?.incidentId, errorId);
  assert.ok(!JSON.stringify(host.calls).includes(CANARY), "host record lacks the canary");
});

test("a Tovu key in message, stack, attribute, custom field and cause never reaches the provider", () => {
  const provider = recordingProvider();
  const port = trackerReportPort({ tracker: provider.tracker });
  const cause = new Error(`inner ${TOVU_KEY}`);
  const error = Object.assign(new Error(`request with ${TOVU_KEY} failed`, { cause }), { detail: TOVU_KEY, requestBody: { key: TOVU_KEY } });
  error.stack = `${error.stack}\n    at sign (${TOVU_KEY}:2:2)`;

  const accepted = port.reportError({ error, context: { operation: "routes/system/site-key", level: "error", incidentId: "ERR-AAAA-BBBB-CCCC-DDDD", label: "Error",
    attributes: { query: `key=${TOVU_KEY}`, route: "/admin/keys", status: 500 }, trace: { traceId: "0".repeat(31) + "1", spanId: "0".repeat(15) + "1" } } });

  assert.equal(accepted, true);
  assert.equal(provider.reports.length, 1);
  const sent = provider.reports[0]!;
  const sentError = sent.error as Error;
  assert.ok(!provider.dump().includes(TOVU_KEY_SECRET), "Tovu key secret absent at the provider");
  assert.equal(sentError.cause, undefined, "no raw cause crosses");
  assert.deepEqual(Object.keys(sentError), [], "no enumerable custom fields cross");
  assert.ok(sentError.message.includes("tovu_ak_0123456789ab."), "public key ID stays visible for debugging");
  assert.deepEqual(sent.context.attributes, { route: "/admin/keys", status: 500, incidentId: "ERR-AAAA-BBBB-CCCC-DDDD", errorLabel: "Error", traceId: "0".repeat(31) + "1", spanId: "0".repeat(15) + "1" });
});

test("a clean message does not let a secret ride out on the cause or a custom field", () => {
  // redactedError returns the original object when message and stack needed no change; the clean view must still apply.
  const provider = recordingProvider();
  const error = Object.assign(new Error("plain failure", { cause: new Error(`inner ${TOVU_KEY}`) }), { detail: TOVU_KEY });
  trackerReportPort({ tracker: provider.tracker }).reportError({ error, context: { operation: "routes/system/site-key" } });
  assert.equal(provider.reports.length, 1);
  const sentError = provider.reports[0]!.error as Error;
  assert.notEqual(sentError, error);
  assert.equal(sentError.cause, undefined);
  assert.deepEqual(Object.keys(sentError), []);
  assert.ok(!provider.dump().includes(TOVU_KEY_SECRET));
});

test("an attribute carrying an exact secret is dropped and the secret list itself never crosses", () => {
  const recorded = recordingTracker();
  const port = trackerReportPort({ tracker: recorded.tracker });
  port.reportError({ error: new Error("plain"), context: { operation: "http.route", attributes: { header: `Bearer ${CANARY}`, method: "GET" }, exactSecrets: [CANARY] } });
  assert.equal(recorded.calls.length, 1);
  assert.deepEqual(recorded.calls[0]!.context, { operation: "http.route", attributes: { method: "GET" } });
  assert.ok(!JSON.stringify(recorded.calls[0]!.context).includes(CANARY));
});

test("one incident writes one host record and one tracker report with the same ERR- id as describe's requestId", () => {
  const provider = recordingProvider();
  const host = recordingLogger();
  const reporter = createTovuErrorReporter({ logger: host.logger, tracker: provider.tracker, clock: CLOCK, versions: VERSIONS });

  const described = reporter.describe({ error: new Error("boom"), step: "Save settings", scope: "admin", fallback: { message: "Settings could not be saved.", action: "Try again." },
    operation: "routes/settings", tracker: OPERATION_TRACKER }, { audience: "signed-in" });

  assert.equal(described.kind, "incident");
  const id = described.error.requestId;
  assert.match(id ?? "", /^ERR-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(host.calls.length, 1);
  assert.equal((host.calls[0] as [string, unknown, { meta: { errorId: string } }])[2].meta.errorId, id);
  assert.equal(provider.reports.length, 1);
  assert.equal(provider.reports[0]!.context.attributes?.incidentId, id);
});

test("two layers of one request reporting the same error share one incident; other requests and work outside a request do not", async () => {
  const host = recordingLogger();
  const reporter = createTovuErrorReporter({ logger: host.logger, tracker: recordingTracker().tracker, clock: CLOCK, versions: VERSIONS });
  const error = new Error("boom");
  const report = () => reporter.record({ error, step: "Handle HTTP route error", operation: "http.route" }).errorId;
  const request = () => runWithRequestOccurrence({ occurrence: {}, work: async () => {
    const first = report();
    await Promise.resolve();
    return [first, report()];
  } });

  const [first, again] = await request();
  assert.equal(again, first, "the second layer reuses the first layer's incident");
  assert.equal(host.calls.length, 1);
  const [later] = await request();
  assert.notEqual(later, first, "a later request with the same error object is a new incident");
  assert.notEqual(report(), report(), "outside a request nothing is merged");
  assert.equal(host.calls.length, 4);
});

test("a throwing tracker never replaces the failure: record still returns the id", () => {
  const host = recordingLogger();
  const tracker: Pick<Tracker, "error"> = { error: () => { throw new Error("provider down"); } };
  assert.equal(trackerReportPort({ tracker }).reportError({ error: new Error("x"), context: { operation: "http.route" } }), false);
  const reporter = createTovuErrorReporter({ logger: host.logger, tracker, clock: CLOCK, versions: VERSIONS });
  const { errorId } = reporter.record({ error: new Error("job failed"), step: "Run job", operation: "http.route" });
  assert.match(errorId, /^ERR-/);
  // Jini 0.7.43 also tells the operator the report was lost (a warn naming the same id), so the
  // dropped tracker report is visible instead of silent: the incident record plus that notice.
  assert.equal(host.calls.length, 2, "the host record is still written, followed by the lost-report notice");
  const [record, lost] = host.calls as [[string, { message?: string }], ["warn", { message?: string }]];
  assert.equal(record[1].message, `[incident] Run job failed (error ${errorId})`, "the incident record comes first");
  assert.equal(lost[0], "warn");
  assert.equal(lost[1].message, `[incident] the tracker did not accept the report for error ${errorId}`);
});

test("unrecognized tracker dimensions cannot override the incident identity", () => {
  const { tracker, calls } = recordingTracker();
  const accepted = trackerReportPort({ tracker }).reportError({ error: new TypeError("could not save"), context: {
    operation: "routes/settings", incidentId: "ERR-1234-5678-1234-5678",
    attributes: { incidentId: "ERR-AAAA-AAAA-AAAA-AAAA", atLimit: "x".repeat(256), oversized: "y".repeat(257),
      [CANARY]: "safe value", field_0: 42 }, exactSecrets: [CANARY],
  } });
  assert.equal(accepted, true);
  assert.deepEqual(calls.map(({ error, context }) => ({ name: error.name, message: error.message, context })), [{
    name: "TypeError", message: "could not save", context: { operation: "routes/settings", attributes: {
      incidentId: "ERR-1234-5678-1234-5678",
    } },
  }]);
});

test("a private operation label is replaced with the safe generic tracker operation", () => {
  const { tracker, calls } = recordingTracker();
  assert.equal(trackerReportPort({ tracker }).reportError({
    error: new Error("storage failed"), context: { operation: `uploads.${CANARY}`, exactSecrets: [CANARY] },
  }), true);
  assert.deepEqual(calls.map(({ error, context }) => ({ message: error.message, context })), [
    { message: "storage failed", context: { operation: "application.error" } },
  ]);
});

test("an error name carrying a secret is sent as plain Error, and a stackless error is sent without a stack", () => {
  const { tracker, calls } = recordingTracker();
  const error = new Error("lookup failed");
  error.name = `KeyError ${CANARY}`;
  error.stack = undefined;
  trackerReportPort({ tracker }).reportError({ error, context: { operation: "keys.lookup", exactSecrets: [CANARY] } });
  assert.equal(calls.length, 1);
  const sent = calls[0]!.error;
  assert.deepEqual({ name: sent.name, message: sent.message, hasStack: Object.prototype.hasOwnProperty.call(sent, "stack"), stack: sent.stack },
    { name: "Error", message: "lookup failed", hasStack: false, stack: undefined });
});

test("incident metadata admits the run coordinate and derives the incident identity for both sinks", () => {
  const provider = recordingProvider();
  const host = recordingLogger();
  const reporter = createTovuErrorReporter({ logger: host.logger, tracker: provider.tracker, clock: CLOCK, versions: VERSIONS });
  const runId = "f92bb76d-c17a-47f3-9324-28a3d489bdd6";
  const { errorId } = reporter.record({
    error: new Error("failed"), operation: "https://private-url.test", step: "private-filename.zip",
  }, { attributes: { runId, url: "https://private-url.test", filename: "private-filename.zip",
    principalId: "private-user-label", incidentId: "ERR-1111-2222-3333-4444" } });

  const record = (host.calls[0] as [string, unknown, { meta: { errorId: string; attributes: unknown } }])[2].meta;
  assert.deepEqual(record.attributes, { runId });
  assert.equal(record.errorId, errorId);
  assert.equal(provider.reports[0]?.context.operation, "application.error");
  assert.deepEqual(provider.reports[0]?.context.attributes, { runId, errorLabel: "Error", incidentId: errorId });
  assert.doesNotMatch(JSON.stringify(host.calls), /private-(url|filename|user)|ERR-1111/);
});
