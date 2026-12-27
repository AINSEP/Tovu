import assert from "node:assert/strict";
import { connect } from "node:net";
import test from "node:test";
import express from "express";
import type { MailFeedbackRequest, MailFeedbackRoute } from "@jini-ai/platform/mail";
import { parsePublicJsonBody } from "../../../shared/json-body-parsers.js";
import { startTestServer } from "../../../../__tests__/helpers/http-test-server.js";
import { mailFeedbackRoute } from "@jini-ai/user-management/public-http/routes/mail/feedback";
import { registerMailFeedbackRoute } from "../mail-feedback.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * @file The Express mount of `POST /hooks/mail/:providerId`: the handler sees the exact request
 * bytes even with the app's public JSON parser behind it, any content type is read raw, the body cap
 * answers JSON 413, an unreadable body 400, and a handler failure a redacted 500.
 */

function fakeRoute(handle: (input: MailFeedbackRequest) => Promise<{ status: 200 | 401; body: { ok: boolean } }>, maxBodyBytes = 64): MailFeedbackRoute & { seen: MailFeedbackRequest[] } {
  const seen: MailFeedbackRequest[] = [];
  return { maxBodyBytes, seen, handle: async (input) => { seen.push(input); return handle(input); } };
}

async function serve(t: test.TestContext, route: MailFeedbackRoute, { errors } = createRouteIncidentReporter()): Promise<string> {
  const app = express();
  registerMailFeedbackRoute({ errors, app, route });
  app.use(parsePublicJsonBody);
  return startTestServer(app, t);
}

test("the route path is the documented webhook path", () => {
  assert.equal(mailFeedbackRoute.path, "/hooks/mail/:providerId");
});

test("the handler gets the raw bytes, provider id and headers, and its status/body are returned", async (t) => {
  const route = fakeRoute(async () => ({ status: 401, body: { ok: false } }));
  const base = await serve(t, route);
  const body = '{ "type":  "email.bounced" }';
  const response = await fetch(`${base}/hooks/mail/resend`, { method: "POST", headers: { "content-type": "application/json", "svix-id": "msg_1" }, body });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false });
  const [seen] = route.seen;
  assert.equal(seen!.providerId, "resend");
  assert.equal(new TextDecoder().decode(seen!.rawBody), body, "whitespace intact: the JSON parser never ran first");
  assert.equal(seen!.headers["svix-id"], "msg_1");
});

test("a request with no body reaches the handler as empty bytes", async (t) => {
  const route = fakeRoute(async () => ({ status: 200, body: { ok: true } }));
  const base = await serve(t, route);
  assert.equal((await fetch(`${base}/hooks/mail/resend`, { method: "POST" })).status, 200);
  assert.equal(route.seen[0]!.rawBody.byteLength, 0);
});

test("a request with no length and no transfer encoding (no parsed body) reaches the handler as empty bytes", async (t) => {
  const route = fakeRoute(async () => ({ status: 200, body: { ok: true } }));
  const { port } = new URL(await serve(t, route));
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(Number(port), "127.0.0.1", () => socket.end("POST /hooks/mail/resend HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
    let text = "";
    socket.on("data", (chunk) => { text += chunk; }).on("end", () => resolve(text)).on("error", reject);
  });
  assert.match(reply, /^HTTP\/1\.1 200/);
  assert.equal(route.seen[0]!.rawBody.byteLength, 0);
});

test("an oversized body is a JSON 413 and never reaches the handler", async (t) => {
  const route = fakeRoute(async () => ({ status: 200, body: { ok: true } }), 8);
  const base = await serve(t, route);
  const response = await fetch(`${base}/hooks/mail/resend`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x".repeat(100) });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: { code: "PAYLOAD_TOO_LARGE", message: "body too large" } });
  assert.equal(route.seen.length, 0);
});

test("an undecodable body is a 400", async (t) => {
  const route = fakeRoute(async () => ({ status: 200, body: { ok: true } }));
  const base = await serve(t, route);
  const response = await fetch(`${base}/hooks/mail/resend`, { method: "POST", headers: { "content-type": "text/plain", "content-encoding": "gzip" }, body: "not gzip" });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: { code: "BAD_REQUEST", message: "unreadable body" } });
});

test("a handler failure is a redacted 500 whose error ID matches one redacted server log", async (t) => {
  const secret = "sk-ant-api03-" + "a".repeat(40);
  const route = fakeRoute(async () => { throw new Error(`store failed near ${secret}`); });
  const incidents = createRouteIncidentReporter();
  const base = await serve(t, route, incidents);
  const response = await fetch(`${base}/hooks/mail/resend`, { method: "POST", body: "{}" });
  assert.equal(response.status, 500);
  const body = await response.json() as { error: { code: string; message: string; details: { errorId: string } } };
  const { errorId } = body.error.details;
  assert.deepEqual(body, { error: { code: "INTERNAL_ERROR", message: "The mail provider's delivery report could not be recorded. The provider retries it.", details: { errorId } } });
  assert.match(errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
  // The caller is unauthenticated: the reply carries the ID only, never the cause.
  assert.doesNotMatch(JSON.stringify(body), /store failed/);
  assert.equal(incidents.entries.length, 1);
  const line = JSON.stringify(incidents.entries[0]);
  assert.match(line, /mail-feedback:record/);
  assert.ok(line.includes(errorId), "the log carries the same error ID");
  assert.match(line, /store failed near/, "the log keeps the message");
  assert.match(line, /mail-feedback\.unit\.test/, "the log keeps the stack");
  assert.ok(!line.includes(secret), "secrets are redacted from the log");
});

/** Codex FIX 4: the composed seam. With the site's reporter bound on the request, the reporter is the
 * only sink: one incident id in the reply, one host record, one tracker report, none carrying a secret
 * from the message, the `cause` or an own field, and the tracker never receives the original Error. */
test("a handler failure through the composed reporter is one incident id, one host record, no secret", async (t) => {
  const { createTovuErrorReporter } = await import("../../../../runtime/composition/error-reporter.js");
  const key = "tovu_ak_0123456789ab.Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2";
  const causeSecret = "cause-secret-Hh7Gg6Ff5";
  const fieldSecret = "field-secret-Jj9Kk8Ll7";
  const thrown = Object.assign(new Error(`store failed near ${key}`, { cause: new Error(`db said ${causeSecret}`) }), { requestBody: { token: fieldSecret } });
  const records: unknown[][] = [];
  const reports: Array<[{ error: Error }, unknown]> = [];
  const consoleLines: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { consoleLines.push(args); });
  const reporter = createTovuErrorReporter({ logger: { warn: (...a: unknown[]) => { records.push(a); }, error: (...a: unknown[]) => { records.push(a); } },
    tracker: { error: (...a: unknown[]) => { reports.push(a as never); } }, clock: { nowMs: () => 0 }, versions: { app: "1", jini: "1" } } as never);
  const app = express();
  registerMailFeedbackRoute({ errors: { ...createRouteIncidentReporter().errors, reporter }, app, route: fakeRoute(async () => { throw thrown; }) });
  const base = await startTestServer(app, t);
  const response = await fetch(`${base}/hooks/mail/resend`, { method: "POST", body: "{}" });
  assert.equal(response.status, 500);
  const { errorId } = (await response.json() as { error: { details: { errorId: string } } }).error.details;
  assert.equal(records.length, 1, "one host record");
  assert.equal(reports.length, 1, "one tracker report");
  assert.equal(consoleLines.length, 0, "no legacy console sink");
  const seenErr = reports[0]![0].error;
  assert.notEqual(seenErr, thrown, "the original Error is never forwarded");
  const serialize = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => x instanceof Error ? { ...Object.fromEntries(Object.getOwnPropertyNames(x).map((k) => [k, (x as never)[k]])), cause: x.cause } : x);
  const everything = serialize({ records, reports });
  assert.ok(everything.includes(errorId), "the host record and tracker carry the reply's id");
  assert.equal(new Set(everything.match(/ERR-[A-Z0-9-]+/g) ?? []).size, 1, "one incident id");
  for (const secret of ["Zq9Xw8Vu7Ts6Rq5Po4Nm3Lk2", causeSecret, fieldSecret]) assert.ok(!everything.includes(secret), `leaked ${secret}`);
});

for (const kind of ["Error", "non-Error"] as const) {
  test(`mail ingest ${kind} rejection uses the injected reporter and returns its exact incident ID`, async t => {
    const failure = kind === "Error" ? new Error("MAIL_STORE_PRIVATE_CAUSE") : "MAIL_STORE_PRIVATE_CAUSE";
    const records: unknown[] = [];
    const errors = createRouteIncidentReporter().errors;
    const route = fakeRoute(async () => { throw failure; });
    const app = express();
    registerMailFeedbackRoute({ app, route, errors: {
      ...errors,
      reporter: { ...errors.reporter, record: (required, optional) => {
        records.push({ required, optional });
        return errors.reporter.record(required, optional);
      } },
    } });
    const base = await startTestServer(app, t);
    const response = await fetch(`${base}/hooks/mail/resend`, { method: "POST", body: "{}" });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: { code: "INTERNAL_ERROR", message: "The mail provider's delivery report could not be recorded. The provider retries it.",
        details: { errorId: "ERR-7E57-0000-0000-0000" } },
    });
    assert.deepEqual(records, [{
      required: { error: failure, operation: "mail-feedback:record", step: "mail-feedback:record" },
      optional: {},
    }]);
    assert.equal(route.seen.length, 1);
    assert.equal(route.seen[0]!.providerId, "resend");
    assert.equal(new TextDecoder().decode(route.seen[0]!.rawBody), "{}");
  });
}
