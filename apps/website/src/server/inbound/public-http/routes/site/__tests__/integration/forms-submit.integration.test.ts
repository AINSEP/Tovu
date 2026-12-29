import "../../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import http from "node:http";
import test, { type TestContext } from "node:test";

import express, { type Response } from "express";

import { FormAttachmentSpaceError, FormRateLimitExceededError, FormSchemaChangedError } from "@jini-ai/cms/forms";
import { decodeFormFlashCookieValue } from "@jini-ai/cms/forms/result-flash";
import { InMemoryPostRepo } from "#src/features/post/index";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

/**
 * @file The public form submission endpoint through the composed app and real HTTP: what a visitor
 * sees for an accepted answer, a refusal of each kind, and a failure nobody anticipated, for both the
 * JSON caller and a JavaScript-free browser form. The refusal kinds are raised by the form lookup (the
 * one store read every submission makes), so each is proven to reach the visitor as its own refusal and
 * never as a server error.
 */
const NOW = "2026-10-26T00:00:00.000Z";
const FIELDS = [
  { id: "name", label: "Name", type: "text" as const, required: true },
  { id: "email", label: "Email", type: "email" as const, required: false },
];

type Lookup = (slug: string) => Promise<unknown>;

/** A composed site with one active `contact` form; `lookup` may replace the form lookup by slug. */
async function formSite(t: TestContext, { lookup, patchResponse }: { lookup?: Lookup; patchResponse?: (res: Response) => void } = {}) {
  const base = createRouteDeps();
  const formDefinitionRepo = lookup === undefined ? base.formDefinitionRepo : new Proxy(base.formDefinitionRepo, {
    get: (target, prop, receiver) => prop === "findBySlug" ? (input: { slug: string }) => lookup(input.slug) : Reflect.get(target, prop, receiver),
  });
  const deps = { ...base, formDefinitionRepo, postRepo: new InMemoryPostRepo({}, { initialRows: [] }) };
  await base.formDefinitionRepo.create({ id: "contact-form", workspaceId: base.workspaceId, name: "Contact", slug: "contact", fields: FIELDS,
    status: "active", notify: { enabled: false, recipients: [] }, version: 1, createdAt: NOW, updatedAt: NOW });
  const incidents = createRouteIncidentReporter();
  const composed = createApp(deps, { errorReporter: incidents.reporter });
  // A host-level fault is injected on the response before the composed app sees the request.
  const outer = express();
  outer.use((_req, res, next) => { patchResponse?.(res); next(); });
  outer.use(composed);
  const baseUrl = await startTestServer(outer, t);
  const post = (body: unknown, headers: Record<string, string> = {}, slug = "contact") => fetch(`${baseUrl}/forms/${slug}/submit`, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const port = Number(new URL(baseUrl).port);
  const native = (body: Record<string, string>, slug = "contact") => fetch(`${baseUrl}/forms/${slug}/submit`, {
    method: "POST", redirect: "manual", body: new URLSearchParams(body),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", referer: `${baseUrl}/contact-us` },
  });
  return { deps, baseUrl, port, incidents, post, native };
}

test("a JSON answer is accepted and stored, and a missing required field is refused as a validation error", async (t) => {
  const { deps, post } = await formSite(t);
  const accepted = await post({ name: "Ada" });
  assert.equal(accepted.status, 201);
  assert.deepEqual(await accepted.json(), { status: "accepted" });
  const stored = await deps.formSubmissionRepo.listByDefinition({ workspaceId: deps.workspaceId, formDefinitionId: "contact-form", limit: 10 });
  assert.deepEqual(stored.items.map(row => row.data), [{ name: "Ada" }]);
  const refused = await post({});
  assert.equal(refused.status, 400);
  assert.equal(((await refused.json()) as { code: string }).code, "FORMS_SUBMISSION_VALIDATION_ERROR");
});

test("a form that does not exist is a 404 for the JSON caller and a plain redirect for a browser form", async (t) => {
  const { post, native } = await formSite(t);
  const missing = await post({ name: "Ada" }, {}, "no-such-form");
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as { code: string }).code, "FORMS_DEFINITION_NOT_FOUND");
  const browser = await native({ name: "Ada" }, "no-such-form");
  assert.equal(browser.status, 303);
});

const TYPED_REFUSALS = [
  { kind: "schema_changed", status: 409, error: new FormSchemaChangedError({ fields: FIELDS, schemaHash: "changed", draft: {} as never }) },
  { kind: "attachment_space", status: 507, error: new FormAttachmentSpaceError({ fields: FIELDS, answers: {} }) },
  { kind: "rate_limited", status: 429, error: new FormRateLimitExceededError({ message: "Too many form requests.", retryAfterSeconds: 30 }) },
] as const;

for (const { kind, status, error } of TYPED_REFUSALS) {
  test(`a ${kind} refusal reaches the visitor as its own ${status} refusal, without an unanticipated-failure report`, async (t) => {
    const { post, incidents } = await formSite(t, { lookup: async () => { throw error; } });
    const response = await post({ name: "private answer" });
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /private answer/);
    // A 507 is also noted by the generic 5xx recorder; what must be absent is the unanticipated-failure report.
    assert.deepEqual(incidents.entries.filter(entry => JSON.stringify(entry).includes("forms.submit")), []);
  });
}

test("an unexpected store failure is a reported 500 with an error reference for the JSON caller, never its cause", async (t) => {
  const { post, incidents } = await formSite(t, { lookup: async () => { throw new Error("boom (form store)"); } });
  const response = await post({ name: "Ada" });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json() as { error: { code: string; message: string; details?: { errorId?: string } } };
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "forms.submit", diagnostics: [/boom \(form store\)/] });
  assert.equal(body.error.code, "INTERNAL_ERROR");
  assert.match(body.error.message, new RegExp(errorId!));
  assert.equal(body.error.details?.errorId, errorId);
  assert.doesNotMatch(JSON.stringify(body), /boom/);
});

test("an unexpected store failure on a browser form shows the safe visitor page with the same reference", async (t) => {
  const { native, incidents } = await formSite(t, { lookup: async () => { throw new Error("boom (form store)"); } });
  const response = await native({ name: "Ada" });
  const html = await response.text();
  assert.equal(response.status, 500);
  const [errorId] = assertIncidentDiagnostics({ incidents, step: "forms.submit", diagnostics: [/boom \(form store\)/] });
  assert.match(html, new RegExp(errorId!));
  assert.doesNotMatch(html, /boom/);
});

test("a browser form with a missing field is sent back to its page with the other answers kept in a flash cookie", async (t) => {
  const { native } = await formSite(t);
  const response = await native({ name: "", email: "ada@example.test" });
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location") ?? "", "http://site.test");
  assert.equal(location.pathname, "/contact-us");
  assert.equal(location.searchParams.get("form"), "contact");
  assert.equal(location.searchParams.get("form_status"), "validation");
  const flash = response.headers.get("set-cookie")?.match(/tovu_form_flash=([^;]*)/)?.[1];
  assert.ok(flash, "the flash cookie travels with the redirect");
  assert.deepEqual(decodeFormFlashCookieValue({ raw: decodeURIComponent(flash) }), { slug: "contact", values: { email: "ada@example.test" } });
});

test("a sixth native submission inside the window is sent back with the retry delay, before its body is read", async (t) => {
  const { post, native } = await formSite(t);
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await post({ name: "Ada" })).status, 201);
  const refused = await native({ name: "Ada" });
  assert.equal(refused.status, 303);
  const location = new URL(refused.headers.get("location") ?? "", "http://site.test");
  assert.equal(location.searchParams.get("form_status"), "rate_limited");
  assert.ok(Number(location.searchParams.get("form_retry_after")) > 0, "the redirect carries how long to wait");
});

test("a raw client that sends no Accept header gets the JSON failure, not the visitor page", async (t) => {
  const { port } = await formSite(t, { lookup: async () => { throw new Error("boom (form store)"); } });
  const reply = await new Promise<{ status: number; type: string }>((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, path: "/forms/contact/submit", method: "POST", headers: { "content-type": "application/json" } }, response => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode ?? 0, type: String(response.headers["content-type"]) }));
    });
    request.on("error", reject);
    request.end(JSON.stringify({ name: "Ada" }));
  });
  assert.equal(reply.status, 500);
  assert.match(reply.type, /^application\/json/);
});

test("a host fault while writing the redirect of a stored answer reaches the composed error handling as a server error", async (t) => {
  const { deps, native, incidents } = await formSite(t, { patchResponse: res => { res.redirect = (() => { throw new Error("redirect could not be written (host fault)"); }) as Response["redirect"]; } });
  const response = await native({ name: "Ada" });
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /host fault/);
  assert.ok(incidents.entries.length >= 1, "the fault is reported by the composed handler");
  const stored = await deps.formSubmissionRepo.listByDefinition({ workspaceId: deps.workspaceId, formDefinitionId: "contact-form", limit: 10 });
  assert.deepEqual(stored.items.map(row => row.data), [{ name: "Ada" }], "the answer itself was committed before the fault");
});
