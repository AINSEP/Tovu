import assert from "node:assert/strict";
import test from "node:test";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { ErrorReportScope } from "@jini-ai/diagnostics/observability/node";
import { createRequestReportScope, wasAdmittedInRequest } from "../request-admissions.js";

test("missing scopes and foreign admission maps never suppress a failure report", () => {
  const error = new Error("load failed");
  const port = createNoopObservabilityPort({});
  const foreign: ErrorReportScope = { reported: true, errors: new WeakMap() };
  foreign.errors!.set(port, new WeakSet([error]));

  assert.equal(wasAdmittedInRequest({ scope: undefined, error }), false);
  assert.equal(wasAdmittedInRequest({ scope: foreign, error }), false);
});

test("primitive throws never reuse another error's request admission", () => {
  const scope = createRequestReportScope({});
  const port = createNoopObservabilityPort({});
  const error = new Error("load failed");
  scope.errors!.set(port, new WeakSet([error]));
  scope.reported = true;

  assert.equal(wasAdmittedInRequest({ scope, error }), true);
  for (const primitive of [undefined, null, "load failed", 0, false, Symbol("load failed")]) {
    assert.equal(wasAdmittedInRequest({ scope, error: primitive }), false);
  }
});

test("admissions added after registration are recognized by identity across ports and stay request-local", () => {
  const scope = createRequestReportScope({});
  const otherRequest = createRequestReportScope({});
  // Jini 0.7.5 returns one shared frozen no-op port, so copy it to get two distinct port identities.
  const firstPort = { ...createNoopObservabilityPort({}) };
  const secondPort = { ...createNoopObservabilityPort({}) };
  const firstSet = new WeakSet<object>();
  const secondSet = new WeakSet<object>();
  const failure = { message: "plain object failure" };
  scope.errors!.set(firstPort, firstSet);
  scope.errors!.set(secondPort, secondSet);
  otherRequest.errors!.set(secondPort, new WeakSet());

  assert.equal(wasAdmittedInRequest({ scope, error: failure }), false);
  secondSet.add(failure);
  assert.equal(wasAdmittedInRequest({ scope, error: failure }), true);
  assert.equal(wasAdmittedInRequest({ scope, error: { message: "plain object failure" } }), false);
  assert.equal(wasAdmittedInRequest({ scope: otherRequest, error: failure }), false);
  assert.equal(scope.errors!.get(firstPort), firstSet);
  assert.equal(scope.errors!.get(secondPort), secondSet);
});
