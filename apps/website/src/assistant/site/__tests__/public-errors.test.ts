/** visitorsafe: fixed public text, log correlation, and exact-secret redaction through DI. */
import assert from "node:assert/strict";
import test from "node:test";
import { redactSecrets } from "@jini-ai/core";
import { createSiteAssistantErrorReporter, siteAssistantIncident, VISITOR_TURN_DUPLICATE_CODE, type SiteAssistantErrorLogEntry } from "../public-errors.js";

test("visitorsafe: every diagnostic maps to fixed visitor text and a matching redacted log id", () => {
  const logs: SiteAssistantErrorLogEntry[] = [];
  let counter = 0;
  const report = createSiteAssistantErrorReporter({
    ids: { newId: () => "error-" + ++counter }, log: entry => logs.push(entry), redact: redactSecrets,
  });
  const diagnostic = new Error("Gemini model-private project-quota exhausted; key plain-test-key");
  diagnostic.stack = diagnostic.message + "\nfull operator stack";
  const error = report({ code: "provider_error", diagnostic }, { exactSecrets: ["plain-test-key"] });
  assert.equal(error.code, "provider_error");
  assert.equal(error.errorId, "error-1");
  assert.equal(error.message, "The assistant couldn't answer right now. Please try again. (error error-1)");
  assert.doesNotMatch(JSON.stringify(error), /Gemini|model-private|project-quota|plain-test-key|stack/);
  assert.deepEqual(logs, [{
    code: error.code, errorId: error.errorId,
    diagnostic: "Gemini model-private project-quota exhausted; key [REDACTED:exact_secret]\nfull operator stack",
  }]);
  for (const code of ["NOT_IMPLEMENTED", "unavailable", "unknown", "constructor"]) {
    const result = report({ code, diagnostic: "private provider configuration" });
    assert.match(result.message, /^The assistant couldn't answer right now/);
    assert.ok(result.message.includes(result.errorId));
    assert.equal(logs.at(-1)?.errorId, result.errorId);
  }
});

test("setup replies give safe next steps without reporting an incident", () => {
  const logs: SiteAssistantErrorLogEntry[] = [];
  const report = createSiteAssistantErrorReporter({
    ids: { newId: () => "lookup-id" }, log: entry => logs.push(entry), redact: redactSecrets,
  });
  for (const [code, action] of [
    ["NOT_CONFIGURED", "finish setting up the assistant"],
    ["PROVIDER_UNSUPPORTED", "choose a supported service"],
    ["MODEL_NOT_CONFIGURED", "choose which AI to use"],
  ] as const) {
    const result = report({ code, diagnostic: "private provider configuration" });
    assert.ok(result.message.includes("Ask the site owner to " + action));
    assert.doesNotMatch(result.message, /private|provider|model|key/i);
    const entry = logs.at(-1);
    assert.ok(entry);
    assert.equal(entry.errorId, result.errorId);
    assert.equal(siteAssistantIncident({ entry }), undefined);
  }
});

test("visitorsafe: rate, message-length, body-length and validation errors keep friendly fixed text", () => {
  const report = createSiteAssistantErrorReporter({
    ids: { newId: () => "lookup-id" }, log: () => {}, redact: redactSecrets,
  });
  for (const [code, expected] of [
    ["RATE_LIMIT_EXCEEDED", /wait before trying again/],
    ["TOO_LARGE", /message is too long/],
    ["PAYLOAD_TOO_LARGE", /chat history are too long/],
    ["VALIDATION", /enter a message/],
  ] as const) {
    const result = report({ code, diagnostic: "private diagnostic" });
    assert.match(result.message, expected);
    assert.match(result.message, /lookup-id/);
    assert.doesNotMatch(result.message, /private diagnostic/);
  }
});

test("visitorsafe: raw and circular diagnostics stay operator-only without truncation", () => {
  const logs: SiteAssistantErrorLogEntry[] = [];
  const report = createSiteAssistantErrorReporter({
    ids: { newId: () => "lookup-id" }, log: entry => logs.push(entry), redact: redactSecrets,
  });
  const circular: { reason: string; self?: unknown } = { reason: "full operator reason" };
  circular.self = circular;
  for (const diagnostic of [undefined, null, { detail: "operator-only" }, circular]) {
    const error = report({ code: "unavailable", diagnostic });
    assert.doesNotMatch(error.message, /operator-only|full operator reason|Circular/);
    assert.ok(logs.at(-1)?.diagnostic);
  }
  assert.match(logs.at(-1)!.diagnostic, /full operator reason/);
  assert.match(logs.at(-1)!.diagnostic, /Circular/);
});

test("visitorsafe: an Error without a stack still logs its message for operators", () => {
  const logs: SiteAssistantErrorLogEntry[] = [];
  const report = createSiteAssistantErrorReporter({ ids: { newId: () => "error-nostack" }, log: entry => logs.push(entry), redact: redactSecrets });
  const diagnostic = new Error("upstream refused the request");
  diagnostic.stack = undefined;
  const error = report({ code: "provider_error", diagnostic });
  assert.equal(error.errorId, "error-nostack");
  assert.deepEqual(logs, [{ code: "provider_error", errorId: "error-nostack", diagnostic: "upstream refused the request" }]);
});

test("visitorsafe: a duplicate visitor turn gets plain words with its lookup id and is not an incident", () => {
  const entries: SiteAssistantErrorLogEntry[] = [];
  const report = createSiteAssistantErrorReporter({
    ids: { newId: () => "ERR-dup-1" }, log: (entry) => { entries.push(entry); }, redact: redactSecrets,
  });
  const result = report({ code: VISITOR_TURN_DUPLICATE_CODE, diagnostic: "turn already admitted" });
  assert.match(result.message, /already received this message/);
  assert.match(result.message, /ERR-dup-1/);
  // A retried duplicate is the widget's own retry, not a server fault, so no error-tracker incident.
  assert.equal(siteAssistantIncident({ entry: entries[0]! }), undefined);
});

test("an operator incident keeps the redacted stack and falls back to the code for a blank first line", () => {
  for (const [diagnostic, message] of [
    ["Provider quota exhausted\n  at provider ([REDACTED:exact_secret])", "Provider quota exhausted"],
    ["\n  at provider", "provider_error"],
  ] as const) {
    const incident = siteAssistantIncident({ entry: { code: "provider_error", errorId: "err-13", diagnostic } });
    assert.equal(incident?.name, "SiteAssistantError");
    assert.equal(incident?.message, message);
    assert.equal(incident?.stack, diagnostic);
  }
});
