import assert from "node:assert/strict";
import { once } from "node:events";
import http, { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import express, { type Request, type Response } from "express";

import { createTracker } from "@jini-ai/observability/node";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { FORMS_SUBMIT_PROFILE } from "@jini-ai/cms/forms/site/rate-limit-profile";
import type { HtmlFormDefinitionRecord } from "@jini-ai/cms/forms";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { formSubmissionAttemptsFor } from "#src/features/forms/index";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { formSubmitResponse, registerFormsSubmitRoute } from "../forms-submit.js";

/**
 * @file What a visitor and the host see when a form submission fails in a way nobody anticipated, and
 * what the response facade the form handler writes through promises. The failure is a store read that
 * throws; every other part of the route is the real one.
 */
const NOW = "2026-07-13T00:00:00.000Z";
const WORKSPACE_ID = "workspace-1";
const DEFINITION: HtmlFormDefinitionRecord = {
  id: "def-1", workspaceId: WORKSPACE_ID, name: "Contact", slug: "contact", fields: [{ id: "name", label: "Name", type: "text", required: true }],
  notify: { enabled: false, recipients: [] }, status: "active", createdAt: NOW, updatedAt: NOW, version: 1,
};

async function mount(t: TestContext, { failLookup = false, beforeRoute }: { failLookup?: boolean; beforeRoute?: (app: express.Express) => void } = {}) {
  const real = new InMemoryFormDefinitionRepo();
  await real.create(DEFINITION);
  const definitionRepo = failLookup ? new Proxy(real, { get: (target, prop, receiver) =>
    prop === "findBySlug" ? async () => { throw new Error("boom (form store)"); } : Reflect.get(target, prop, receiver) }) : real;
  const submissionRepo = new InMemoryFormSubmissionRepo();
  const clock = { nowMs: () => Date.parse(NOW), nowIso: () => NOW };
  let counter = 0;
  const idGen = { newId: () => `id-${++counter}` };
  const sinks = recordingComposedReporter();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.failureReporter = sinks.reporter; next(); });
  beforeRoute?.(app);
  const visitorAnalyticsDeliveryAllowed = async () => true;
  registerFormsSubmitRoute({ app, deps: {
    workspaceId: WORKSPACE_ID, formSubmissionAttempts: formSubmissionAttemptsFor({ submissionRepo }), tracker: createTracker({}), idGen,
    visitorAnalyticsProof: async () => undefined, visitorAnalyticsDeliveryAllowed,
    submitForm: { crypto: globalThis.crypto, definitionRepo, submissionRepo, outbox: new InMemoryOutbox(), bus: new InMemoryEventBus(), clock, idGen,
      rateLimiter: createRateLimiter({ profile: FORMS_SUBMIT_PROFILE, clock }) },
  } });
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { app, sinks, submissionRepo, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, port: (server.address() as AddressInfo).port };
}

test("an unexpected failure answers JSON 500 with an error reference and one incident, never the cause", async (t) => {
  const { baseUrl, sinks } = await mount(t, { failLookup: true });
  const response = await fetch(`${baseUrl}/forms/contact/submit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "private answer" }) });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as { error: { code: string; message: string; details: { errorId: string } } };
  assert.equal(body.error.code, "INTERNAL_ERROR");
  assert.match(body.error.details.errorId, /^ERR-/);
  assert.ok(body.error.message.endsWith(body.error.details.errorId), "the reference closes the message");
  assert.equal(sinks.reports.length, 1);
  assert.doesNotMatch(JSON.stringify(body), /boom|private answer/);
});

test("an unexpected failure on a browser form answers the visitor page carrying the same reference", async (t) => {
  const { baseUrl, sinks } = await mount(t, { failLookup: true });
  const response = await fetch(`${baseUrl}/forms/contact/submit`, { method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, body: new URLSearchParams({ name: "private answer" }) });
  const html = await response.text();
  assert.equal(response.status, 500);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
  assert.equal(sinks.reports.length, 1);
  assert.match(html, /ERR-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/);
  assert.doesNotMatch(html, /boom|private answer/);
});

test("a raw client that sends no Accept header at all gets the JSON failure, not the page", async (t) => {
  const { port } = await mount(t, { failLookup: true });
  const reply = await new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: "/forms/contact/submit", method: "POST", headers: { "content-type": "application/json" } }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, type: String(response.headers["content-type"]), body }));
    });
    request.on("error", reject);
    request.end(JSON.stringify({ name: "Ada" }));
  });
  assert.equal(reply.status, 500);
  assert.match(reply.type, /^application\/json/);
  assert.equal((JSON.parse(reply.body) as { error: { code: string } }).error.code, "INTERNAL_ERROR");
});

test("a failure that is not the submission's own is handed to Express error handling untouched, after the answer is stored", async (t) => {
  const handed: unknown[] = [];
  const failure = new Error("redirect could not be written");
  const { app, baseUrl, submissionRepo, sinks } = await mount(t, { beforeRoute: app => {
    // A host-level fault while writing the redirect: the submission itself succeeded.
    app.use((_req, res, next) => { res.redirect = (() => { throw failure; }) as Response["redirect"]; next(); });
  } });
  app.use((error: unknown, _req: Request, res: Response, _next: unknown) => { handed.push(error); res.status(599).send("handled by express"); });
  const response = await fetch(`${baseUrl}/forms/contact/submit`, { method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", referer: `${baseUrl}/contact-us` }, body: new URLSearchParams({ name: "Ada" }) });
  assert.equal(response.status, 599);
  assert.equal(await response.text(), "handled by express");
  assert.deepEqual(handed, [failure], "the very same error reaches Express, with no visitor page of the route's own");
  assert.deepEqual(sinks.reports, [], "the route did not report it as a submission failure");
  const stored = await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 });
  assert.deepEqual(stored.items.map(row => row.data), [{ name: "Ada" }]);
});

test("the response facade passes data and every method through, and turns only status and redirect into the failure", () => {
  const written: string[] = [];
  const res = { locals: { marker: 1 }, statusCode: 200, status(code: number) { written.push(`status:${code}`); return this; },
    redirect() { written.push("redirect"); }, set() { written.push("set"); return this; }, json() { written.push("json"); } } as unknown as Response;
  const quiet = formSubmitResponse({ res, unexpected: () => undefined });
  assert.equal(quiet.locals, res.locals, "data properties are the response's own");
  assert.equal(quiet.statusCode, 200);
  quiet.status(201);
  quiet.redirect(303, "/");
  assert.deepEqual(written, ["status:201", "redirect"], "with no failure recorded every write goes through");

  const cause = new Error("recorded failure");
  const failed = formSubmitResponse({ res, unexpected: () => ({ error: cause }) });
  assert.throws(() => failed.status(500), error => error === cause);
  assert.throws(() => failed.redirect(303, "/"), error => error === cause);
  failed.set("Cache-Control", "no-store");
  failed.json({});
  assert.deepEqual(written, ["status:201", "redirect", "set", "json"], "headers and bodies are untouched; only the terminal status and redirect are intercepted");
});
