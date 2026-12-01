import type { Request } from "express";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import assert from "node:assert/strict";
import { once } from "node:events";
import http, { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { FormSchemaChangedError, FormAttachmentSpaceError, FormRateLimitExceededError, InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { FORMS_SUBMIT_PROFILE } from "@jini-ai/cms/forms/site/rate-limit-profile";
import { formSubmissionAttemptsFor, submitForm } from "#src/features/forms/index";
import { injectFormAttemptTokens } from "@jini-ai/cms/forms/form-controls";
import type { VisitorAnalyticsDeps } from "@jini-ai/analytics/site/contracts";
import type { HtmlFormDefinitionRecord as FormDefinitionRecord, FieldDescriptor } from "@jini-ai/cms/forms";
import type { FormDefinitionRepoPort } from "@jini-ai/core/contracts/site/cms-forms";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import type { ProductAnalyticsPort, ProductEvent } from "@jini-ai/core/contracts/observability";
import { createFormsModule } from "../../runtime/composition/modules/forms.js";
import { processOutbox } from "#src/contracts/core/events/outbox-worker";
import { registerFormsSubmitRoute } from "../../inbound/public-http/routes/site/forms-submit.js";
import { decodeFormFlashCookieValue } from "@jini-ai/cms/forms/result-flash";
import { FORM_FLASH_COOKIE_NAME } from "../../inbound/public-http/http/site/form-wire-policy.js";

/**
 * @file Route-level tests for the public `POST /forms/:slug/submit` endpoint (SPEC-010 REQ-05/07,
 * AC-07/11/12). No `Authorization` header required; nonexistent and disabled slugs are
 * indistinguishable `FORMS_DEFINITION_NOT_FOUND`.
 */
const NOW = "2026-07-13T00:00:00.000Z";
const WORKSPACE_ID = "workspace-1";

function makeDefinition(overrides: Partial<FormDefinitionRecord> = {}): FormDefinitionRecord {
  return {
    id: "def-1",
    workspaceId: WORKSPACE_ID,
    name: "Contact",
    slug: "contact",
    fields: [{ id: "name", label: "Name", type: "text", required: true }],
    notify: { enabled: false, recipients: [] },
    status: "active",
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  };
}

async function startTestApp(overrides: { definitionRepo?: FormDefinitionRepoPort; submissionRepo?: InMemoryFormSubmissionRepo; upstreamCookie?: boolean; productAnalytics?: ProductAnalyticsPort; nowMs?: () => number; allowVisitorAnalytics?: (required: { request: express.Request }) => Promise<boolean> } = {}) {
  const definitionRepo = overrides.definitionRepo ?? new InMemoryFormDefinitionRepo();
  const submissionRepo = overrides.submissionRepo ?? new InMemoryFormSubmissionRepo();
  const clock = { nowMs: overrides.nowMs ?? (() => Date.parse(NOW)), nowIso: () => NOW };
  let counter = 0;
  const idGen = { newId: () => `id-${++counter}` };

  const outbox = new InMemoryOutbox();
  const bus = new InMemoryEventBus();
  const tracker = createTracker({ productAnalytics: overrides.productAnalytics });
  const visitorAnalyticsProof: VisitorAnalyticsDeps<Request>['visitorAnalyticsProof'] = overrides.allowVisitorAnalytics ? async ({ request }) =>
    await overrides.allowVisitorAnalytics!({ request }) ? { receiptId: ['fake', 'consent', 'receipt'].join('_'), policyVersion: '1' } : undefined : undefined;
  const visitorAnalyticsDeliveryAllowed = async () => true;
  const formSubmissionAttempts = formSubmissionAttemptsFor({ submissionRepo });
  createFormsModule({ bus, formDefinitionRepo: definitionRepo, formSubmissionRepo: submissionRepo,
    visitorAnalyticsDeliveryAllowed,
    tracker,
    mailer: {
      capabilities: () => ({ driver: "memory", supportsIdempotencyKey: false, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false }),
      send: async () => { throw new Error("notifications are disabled in this test"); },
      sendBatch: async () => { throw new Error("notifications are disabled in this test"); },
    },
  }).start!();
  const app = express();
  app.use(express.json());
  if (overrides.upstreamCookie) app.use((_req, res, next) => { res.cookie("upstream", "kept", { path: "/" }); next(); });
  const submitFormDeps = { crypto: globalThis.crypto, definitionRepo, submissionRepo, outbox, bus, clock, idGen,
    rateLimiter: createRateLimiter({ profile: FORMS_SUBMIT_PROFILE, clock }),
  };
  registerFormsSubmitRoute({ app, deps: {
    workspaceId: WORKSPACE_ID,
    formSubmissionAttempts,
    tracker,
    idGen,
    visitorAnalyticsProof,
    visitorAnalyticsDeliveryAllowed,
    submitForm: submitFormDeps,
  } });

  const server = createServer(app);
  // Bind IPv4 so network and direct-domain submissions use the same source-IP limiter key.
  // A dual-stack listener can report ::ffff:127.0.0.1 for a request to 127.0.0.1.
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, app, baseUrl: `http://127.0.0.1:${address.port}`, definitionRepo, submissionRepo, outbox, bus, formSubmissionAttempts, submitFormDeps };
}

/** Stands in for a repo/DB failure none of `submitForm`'s three typed error classes model (e.g. the
 *  DB itself being unreachable) -- a `Proxy` over the real in-memory repo so every OTHER method keeps
 *  its real, working behavior, same technique `route-async-guards.test.ts` uses across this suite. */
function withThrowingMethod<T extends object>(real: T, methodName: keyof T): T {
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === methodName) {
        return async () => {
          throw new Error(`simulated repo failure in ${String(prop)}`);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

test("POST /forms/:slug/submit: AC-07/REQ-05 — no Authorization header required, returns 201", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { status: string };
  assert.equal(body.status, "accepted");
});

for (const encoding of ["json", "urlencoded", "multipart"] as const) {
  test(`live timing: ${encoding} refuses at 999 ms, accepts the same token at 1000 ms and dedupes retries`, async (t) => {
    let nowMs = Date.parse(NOW);
    const { server, baseUrl, definitionRepo, submissionRepo, outbox, formSubmissionAttempts } = await startTestApp({ nowMs: () => nowMs });
    t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
    await definitionRepo.create(makeDefinition());
    // Exercise the render callback's real slug and the same repo-scoped owner used by submission.
    const html = injectFormAttemptTokens({ html: '<form data-form-slug="contact"></form>', newToken: ({ slug }) => {
      formSubmissionAttempts.issue({ workspaceId: WORKSPACE_ID, slug, attemptToken: "live-issued", issuedAtMs: nowMs });
      return "live-issued";
    } });
    assert.equal(html, '<form data-form-slug="contact"><input type="hidden" name="_attempt" value="live-issued"></form>');
    const post = () => {
      if (encoding === "json") return fetch(`${baseUrl}/forms/contact/submit`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Ada", _attempt: "live-issued" }),
      });
      if (encoding === "urlencoded") return fetch(`${baseUrl}/forms/contact/submit`, {
        method: "POST", body: new URLSearchParams({ name: "Ada", _attempt: "live-issued" }),
      });
      const body = new FormData();
      body.set("name", "Ada");
      body.set("_attempt", "live-issued");
      return fetch(`${baseUrl}/forms/contact/submit`, { method: "POST", body });
    };
    nowMs += 999;
    const refused = await post();
    assert.equal(refused.status, 422);
    assert.deepEqual(await refused.json(), { error: "Please wait a moment, then submit again.", code: "FORMS_SUBMISSION_TOO_FAST" });
    assert.equal(refused.headers.get("set-cookie"), null);
    assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items, []);
    assert.deepEqual(await outbox.claimPending({ batchSize: 20, nowIso: NOW }), []);
    nowMs += 1;
    for (let i = 0; i < 2; i++) {
      const response = await post();
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { status: "accepted" });
    }
    const rows = await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 });
    assert.deepEqual(rows.items.map((row) => row.data), [{ name: "Ada" }]);
  });
}

test("live timing: native POST redirects with plain retry copy and restores eligible text without flashing its token", async (t) => {
  const { server, baseUrl, definitionRepo, submissionRepo, formSubmissionAttempts } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  await definitionRepo.create(makeDefinition());
  formSubmissionAttempts.issue({ workspaceId: WORKSPACE_ID, slug: "contact", attemptToken: "live-issued", issuedAtMs: Date.parse(NOW) });
  const response = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST", redirect: "manual", headers: { accept: "text/html", referer: `${baseUrl}/contact-page?keep=1` },
    body: new URLSearchParams({ name: "Ada <safe>", _hp: "", _attempt: "live-issued" }),
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/contact-page?keep=1&form=contact&form_status=too-fast");
  const flash = parseFlashCookieHeader(response.headers.get("set-cookie")!);
  assert.ok(flash);
  assert.deepEqual(decodeFormFlashCookieValue({ raw: flash.raw }), { slug: "contact", values: { name: "Ada <safe>" } });
  assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items, []);
});

test("live timing: a consented fast refusal emits no analytics; its persisted retry counts once", { timeout: 5000 }, async (t) => {
  let nowMs = Date.parse(NOW);
  const events: ProductEvent[] = [];
  let onConversion!: () => void;
  const conversion = new Promise<void>(resolve => { onConversion = resolve; });
  const { server, baseUrl, definitionRepo, submissionRepo, outbox, bus, formSubmissionAttempts } = await startTestApp({
    nowMs: () => nowMs,
    allowVisitorAnalytics: async () => true,
    productAnalytics: { capture: event => { events.push(event); onConversion(); }, identify: () => {} },
  });
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  await definitionRepo.create(makeDefinition());
  formSubmissionAttempts.issue({ workspaceId: WORKSPACE_ID, slug: "contact", attemptToken: "live-issued", issuedAtMs: nowMs });
  const post = () => fetch(`${baseUrl}/forms/contact/submit`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Ada", _attempt: "live-issued" }),
  });
  nowMs += 999;
  const refused = await post();
  assert.equal(refused.status, 422);
  assert.deepEqual(await refused.json(), { error: "Please wait a moment, then submit again.", code: "FORMS_SUBMISSION_TOO_FAST" });
  await processOutbox({ outbox, bus, clock: { nowMs: () => nowMs } });
  assert.deepEqual(events, []);

  nowMs += 1;
  const accepted = await post();
  assert.equal(accepted.status, 201);
  assert.deepEqual(await accepted.json(), { status: "accepted" });
  await conversion;
  const duplicate = await post();
  assert.equal(duplicate.status, 201);
  assert.deepEqual(await duplicate.json(), { status: "accepted" });
  await processOutbox({ outbox, bus, clock: { nowMs: () => nowMs } });
  assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items.map(row => row.data), [{ name: "Ada" }]);
  assert.deepEqual(events, [{ name: "form_submitted", userId: "visitor:id-2", properties: {
    eventId: "id-4", formId: "def-1", formSlug: "contact", deliveryMode: "live",
  } }]);
});

test("POST /forms/:slug/submit: AC-11/REQ-07 — a nonexistent slug returns 404 FORMS_DEFINITION_NOT_FOUND", async (t) => {
  const { server, baseUrl } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/forms/nope/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORMS_DEFINITION_NOT_FOUND");
});

test("POST /forms/:slug/submit: AC-12/REQ-07 — a disabled slug returns the identical 404 FORMS_DEFINITION_NOT_FOUND", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition({ status: "disabled" }));

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 404);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORMS_DEFINITION_NOT_FOUND");
});

test("POST /forms/:slug/submit: an invalid payload returns 400 FORMS_SUBMISSION_VALIDATION_ERROR", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "FORMS_SUBMISSION_VALIDATION_ERROR");
});

test("POST /forms/:slug/submit: AC-13 — a honeypot-tripped request returns the identical 201 accepted response", async (t) => {
  const { server, baseUrl, definitionRepo, submissionRepo, outbox, bus, submitFormDeps } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  let delivered = 0;
  await bus.subscribe({ eventName: "form.submission.received", handler: async () => { delivered++; } });

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada", _hp: "bot-filled-this" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { status: string };
  assert.equal(body.status, "accepted");
  assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items, []);
  assert.equal(delivered, 0);
  assert.deepEqual(await outbox.claimPending({ batchSize: 20, nowIso: NOW }), []);

  // Pre-body source admission counts the bot too: only four network requests remain.
  // The separate per-form budget still admits all five human submissions below.
  for (let i = 0; i < 4; i++) {
    const accepted = await fetch(`${baseUrl}/forms/contact/submit`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `Visitor ${i}` }),
    });
    assert.equal(accepted.status, 201, `real submission ${i + 1} after a bot`);
    assert.deepEqual(await accepted.json(), { status: "accepted" });
  }
  const limited = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Fifth visitor" }),
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal((await limited.json()).code, "FORMS_RATE_LIMIT_EXCEEDED");
  // Reuse the socket-derived address: a dual-stack listener can record an IPv4-mapped IPv6 IP.
  const humans = (await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items;
  assert.equal(humans.length, 4);
  assert.ok(humans[0]?.sourceIp);
  // Reach the same domain limiter directly after network admission is exhausted. The bot
  // consumed no per-form allowance: the fifth human succeeds and only the sixth is refused.
  const input = { workspaceId: WORKSPACE_ID, slug: "contact", sourceIp: humans[0].sourceIp, body: { name: "Fifth visitor" } };
  assert.deepEqual(await submitForm({ deps: submitFormDeps, input }), { status: "accepted" });
  await assert.rejects(submitForm({ deps: submitFormDeps, input: { ...input, body: { name: "Sixth visitor" } } }), FormRateLimitExceededError);
  assert.equal((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items.length, 5);
});

test("POST /forms/:slug/submit: AC-14 — the 6th submission in-window is rate-limited 429", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  for (let i = 0; i < 5; i++) {
    const res = await fetch(`${baseUrl}/forms/contact/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada" }),
    });
    assert.equal(res.status, 201);
  }

  const sixth = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(sixth.status, 429);
  const body = (await sixth.json()) as { code: string };
  assert.equal(body.code, "FORMS_RATE_LIMIT_EXCEEDED");
});

// ---------------------------------------------------------------------------
// Post/Redirect/Get content negotiation (2026-08-31 fix) — a native `<form>` POST navigates the
// browser to whatever this route returns; every branch used to reply with raw JSON, which a
// JavaScript-disabled visitor saw as a literal `{"status":"accepted"}` (or error) screen instead of
// their page. `Accept: text/html` (what a real browser form submission sends) now gets a 303
// Post/Redirect/Get back to the referring page instead; every existing test above sends no `Accept`
// header at all (or `application/json`) and is untouched by any of this — proof the JSON/API
// contract did not change.
// ---------------------------------------------------------------------------

test("POST /forms/:slug/submit: Accept: text/html + a valid submission redirects 303 back to the Referer with a success indicator, instead of the raw 201 JSON screen", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      referer: `${baseUrl}/get-in-touch?utm_source=old`,
    },
    body: "name=Ada",
  });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.pathname, "/get-in-touch");
  assert.equal(location.searchParams.get("form"), "contact");
  assert.equal(location.searchParams.get("form_status"), "success");
  // The referer's own pre-existing query params must survive the round trip untouched.
  assert.equal(location.searchParams.get("utm_source"), "old");
});

test("POST /forms/:slug/submit: a real browser's application/x-www-form-urlencoded body is parsed (not silently dropped) — without this, every JS-disabled submission would fail REQUIRED-field validation regardless of the redirect fix", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "name=Ada",
  });
  assert.equal(res.status, 201, "the required 'name' field must have been parsed off the urlencoded body");
});

test("POST /forms/:slug/submit: a double-clicked Send on a JS-disabled form (two identical browser POSTs) stores one submission and redirects both to the same success page", async (t) => {
  const { server, baseUrl, definitionRepo, submissionRepo, formSubmissionAttempts } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());
  // Real rendered browser forms carry a page-issued attempt; tokenless legacy POSTs are distinct.
  formSubmissionAttempts.issue({ workspaceId: WORKSPACE_ID, slug: "contact", attemptToken: "double-click", issuedAtMs: Date.parse(NOW) - 1000 });

  const post = () => fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", referer: `${baseUrl}/contact-us` },
    body: "name=Ada&_hp=&_attempt=double-click",
  });
  const [first, second] = await Promise.all([post(), post()]);

  assert.deepEqual([first.status, second.status], [303, 303]);
  assert.equal(second.headers.get("location"), first.headers.get("location"));
  const page = await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 });
  assert.deepEqual(page.items.map((item) => item.data), [{ name: "Ada" }]);
});

test("POST /forms/:slug/submit: the page's _attempt token decides — one token posted twice stores one row, two page loads with the same answer store two, and the token is never stored", async (t) => {
  const { server, baseUrl, definitionRepo, submissionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const post = (token: string) => fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", referer: `${baseUrl}/contact-us` },
    body: `name=Ada&_hp=&_attempt=${token}`,
  });
  const statuses = await Promise.all([post("load-1"), post("load-1")]);
  statuses.push(await post("load-2"));

  assert.deepEqual(statuses.map((res) => [res.status, res.headers.get("location")]), Array(3).fill([303, "/contact-us?form=contact&form_status=success"]));
  const page = await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 });
  assert.deepEqual(page.items.map((item) => item.data), [{ name: "Ada" }, { name: "Ada" }]);
});

test("POST /forms/:slug/submit: a CHECKED checkbox on a real browser form POST (urlencoded `field=on`, the only value the rendered `<input type=\"checkbox\">` without a value attribute ever sends) is accepted and stored as true — not rejected as 'must be a boolean'", async (t) => {
  const { server, baseUrl, definitionRepo, submissionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(
    makeDefinition({
      fields: [
        { id: "name", label: "Name", type: "text", required: true },
        { id: "consent", label: "I agree", type: "checkbox", required: true },
      ],
    })
  );

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "name=Ada&consent=on",
  });
  assert.equal(res.status, 201, `expected 201, got ${res.status}: ${await res.clone().text()}`);
  const page = await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 });
  assert.deepEqual(page.items[0]?.data, { name: "Ada", consent: true });
});

test("POST /forms/:slug/submit: Accept: text/html + a validation failure redirects 303 with the field errors encoded, never the raw 400 JSON screen", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: "",
  });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.searchParams.get("form_status"), "validation");
  const fieldErrors = JSON.parse(location.searchParams.get("form_errors") ?? "[]") as Array<{ field: string; reason: string }>;
  assert.ok(fieldErrors.some((e) => e.field === "name"));
});

test("POST /forms/:slug/submit: Accept: text/html + rate limit redirects 303 with the retry-after seconds encoded, never the raw 429 JSON screen", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  for (let i = 0; i < 5; i++) {
    await fetch(`${baseUrl}/forms/contact/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ada" }),
    });
  }
  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json", accept: "text/html" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.searchParams.get("form_status"), "rate_limited");
  assert.ok(Number(location.searchParams.get("form_retry_after")) > 0);
});

test("POST /forms/:slug/submit: Accept: text/html with NO Referer falls back to redirecting to '/' rather than erroring or guessing", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json", accept: "text/html" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.pathname, "/");
});

test("POST /forms/:slug/submit: a cross-origin Referer is REJECTED as the redirect target (open-redirect guard) — falls back to '/' instead of trusting a visitor-controlled header", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      accept: "text/html",
      referer: "https://evil.example/phishing",
    },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.origin, baseUrl, "must redirect within this same origin, never to the attacker's Referer");
  assert.equal(location.pathname, "/");
});

test("POST /forms/:slug/submit: a SAME-host Referer whose path starts with '//' is rejected too — its pathname alone is a protocol-relative Location that leaves the site", async (t) => {
  // t91 open-redirect sweep (2026-09-16): the host check passes for `http://site//evil.example/x`
  // (and for the `/\` and `/.//` spellings a URL parser folds into it), yet the route rebuilt its
  // Location from `pathname` + `search` alone — `//evil.example/x?form=...`, which a browser follows
  // to evil.example.
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const leaks: { referer: string; location: string | null }[] = [];
  for (const path of ["//evil.example/contact", "/\\evil.example/contact", "/.//evil.example/contact"]) {
    const referer = `${baseUrl}${path}`;
    const res = await fetch(`${baseUrl}/forms/contact/submit`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", accept: "text/html", referer },
      body: JSON.stringify({ name: "Ada" }),
    });
    assert.equal(res.status, 303);
    const raw = res.headers.get("location");
    const location = new URL(raw ?? "", baseUrl);
    if (location.origin !== baseUrl || location.pathname !== "/" || location.searchParams.get("form_status") !== "success") {
      leaks.push({ referer: path, location: raw });
    }
  }
  assert.deepEqual(leaks, []);
});

test("POST /forms/:slug/submit: Accept: application/json (an explicit API caller) still gets the untouched JSON contract, not a redirect", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as { status: string };
  assert.equal(body.status, "accepted");
});

// ---------------------------------------------------------------------------
// Validation flash cookie (2026-08-31 field-wipe fix) — OPEN BUG B from the 2026-08-31 handoff: a
// failed validation used to wipe every field the visitor already typed, not just the invalid one,
// because PRG's fresh GET cannot see the prior POST body. A validation failure reached via a real
// browser (`Accept: text/html`) now ALSO sets a short-lived, HttpOnly `tovu_form_flash` cookie
// carrying the OTHER submitted field values; `pages.ts` reads and clears it on the next GET.
// ---------------------------------------------------------------------------

/** Extracts and decodes the `{@link FORM_FLASH_COOKIE_NAME}` cookie from a raw `Set-Cookie` header,
 *  or `null` if that header is absent or names a different cookie. Returns the attribute tail
 *  separately (as one string) so tests can assert on `HttpOnly`/`SameSite`/`Max-Age`/`Secure`
 *  independently of the (URI-encoded) cookie value itself. */
function parseFlashCookieHeader(setCookieHeader: string | null): { raw: string; attrs: string } | null {
  if (!setCookieHeader) return null;
  const [nameValue, ...attrParts] = setCookieHeader.split(";").map((part) => part.trim());
  const eq = nameValue.indexOf("=");
  if (eq === -1 || nameValue.slice(0, eq) !== FORM_FLASH_COOKIE_NAME) return null;
  return { raw: decodeURIComponent(nameValue.slice(eq + 1)), attrs: attrParts.join("; ") };
}

test("POST /forms/:slug/submit: Accept: text/html + a validation failure sets a short-lived, HttpOnly, SameSite=Lax flash cookie carrying the OTHER submitted fields' values", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(
    makeDefinition({
      fields: [
        { id: "name", label: "Name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
        { id: "message", label: "Message", type: "textarea", required: true },
      ],
    })
  );

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: "name=Ada&email=ada%40example.com", // "message" deliberately omitted -> validation failure
  });
  assert.equal(res.status, 303);
  const flash = parseFlashCookieHeader(res.headers.get("set-cookie"));
  assert.ok(flash, `expected a ${FORM_FLASH_COOKIE_NAME} cookie on a validation failure`);
  assert.match(flash!.attrs, /\bHttpOnly\b/);
  assert.match(flash!.attrs, /\bSameSite=Lax\b/);
  assert.match(flash!.attrs, /\bMax-Age=120\b/);
  assert.deepEqual(decodeFormFlashCookieValue({ raw: flash!.raw }), { slug: "contact", values: { name: "Ada", email: "ada@example.com" } });
});

test("POST /forms/:slug/submit: a field of a type NOT in the repopulatable allowlist (e.g. a future 'password' type this codebase has not added yet) is never included in the flash cookie", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  // `FieldType` has no "password" literal today — cast deliberately to prove the ALLOWLIST (not a
  // denylist naming "password") already excludes any type it does not explicitly recognize.
  const sensitiveField = { id: "secret", label: "Secret", type: "password", required: false } as unknown as FieldDescriptor;
  await definitionRepo.create(
    makeDefinition({ fields: [{ id: "name", label: "Name", type: "text", required: true }, sensitiveField] })
  );

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: `secret=${encodeURIComponent("hunter2")}`, // "name" omitted -> validation failure; "secret" is the only value present
  });
  assert.equal(res.status, 303);
  assert.equal(
    parseFlashCookieHeader(res.headers.get("set-cookie")),
    null,
    "the only submitted value belongs to a non-allowlisted type, so no flash cookie should be set at all"
  );
});

test("POST /forms/:slug/submit: the flash cookie's Secure attribute reflects the request's real scheme — absent over plain HTTP, present when X-Forwarded-Proto: https", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(
    makeDefinition({
      fields: [
        { id: "name", label: "Name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
      ],
    })
  );

  const plain = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: "name=Ada", // "email" omitted -> validation failure, "name" survives to flash
  });
  const plainFlash = parseFlashCookieHeader(plain.headers.get("set-cookie"));
  assert.ok(plainFlash, "expected a flash cookie over plain HTTP too");
  assert.doesNotMatch(plainFlash!.attrs, /Secure/, "a plain HTTP dev/test request must not get an unconditional Secure cookie");

  const viaHttpsProxy = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", "x-forwarded-proto": "https" },
    body: "name=Ada",
  });
  const httpsFlash = parseFlashCookieHeader(viaHttpsProxy.headers.get("set-cookie"));
  assert.ok(httpsFlash);
  assert.match(httpsFlash!.attrs, /\bSecure\b/);
});

test("POST /forms/:slug/submit: a SUCCESSFUL submission never sets a flash cookie — only a validation failure does", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: "name=Ada",
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("POST /forms/:slug/submit: the JSON API path is completely unaffected by the flash-cookie fix — no Set-Cookie header on a validation failure without Accept: text/html", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("set-cookie"), null);
});

// ---------------------------------------------------------------------------
// Remaining branch coverage — reachable input shapes and defensive edges none of the tests above
// happen to exercise.
// ---------------------------------------------------------------------------

test("POST /forms/:slug/submit: boundBody passes a non-string field value through UNTRUNCATED (a JSON caller can send a number/boolean, not just strings) -- validateSubmissionPayload then rejects it by type", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: 123 }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string; details: { fieldErrors: Array<{ field: string; reason: string }> } };
  assert.equal(body.code, "FORMS_SUBMISSION_VALIDATION_ERROR");
  assert.deepEqual(body.details.fieldErrors, [{ field: "name", reason: "must be a string" }]);
});

test("POST /forms/:slug/submit: `(req.get(\"accept\") ?? \"\").includes(\"text/html\")` fallback, reached only via a raw request that sends NO Accept header at all -- fetch() always injects a default one, so every other test in this file takes the other side", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());
  const { port } = new URL(baseUrl);

  const payload = JSON.stringify({ name: "Ada" });
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/forms/contact/submit",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
  assert.equal(status, 201, "no Accept header -> wantsHtmlResponse's `??` fallback is `\"\"`, `.includes(\"text/html\")` is false, so the untouched JSON contract is kept");
});

test("POST /forms/:slug/submit: Accept: text/html + a Referer that isn't a valid URL at all is caught, not thrown -- falls back to '/' the same as an absent Referer", async (t) => {
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      accept: "text/html",
      referer: "not a valid url at all",
    },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 303);
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.pathname, "/", "new URL(referer) throwing is caught and degrades to the same fallback as a missing Referer");
});

test("POST /forms/:slug/submit: an extremely long slug alone exceeds the flash cookie's 3000-byte budget -- setFormFlashCookie's `if (!json) return` skips the cookie entirely rather than emitting a broken header", async (t) => {
  // `buildFormFlashValues` must actually produce a NON-empty `values` object here -- otherwise
  // `setFormFlashCookieForValidationFailure`'s own earlier `if (Object.keys(values).length === 0)
  // return;` short-circuits before `setFormFlashCookie` is ever called, and this test would prove
  // nothing about the branch it targets. So "email" is present (populates `values`) while the
  // required "name" is omitted (forces the validation failure) and the SLUG alone is long enough
  // that even that one field can't fit under the byte budget.
  const hugeSlug = "a".repeat(3100);
  const { server, baseUrl, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(
    makeDefinition({
      slug: hugeSlug,
      fields: [
        { id: "name", label: "Name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: false },
      ],
    })
  );

  const res = await fetch(`${baseUrl}/forms/${hugeSlug}/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: "email=ada%40example.com", // "name" omitted -> validation failure; "email" populates `values`
  });
  assert.equal(res.status, 303);
  assert.equal(
    res.headers.get("set-cookie"),
    null,
    "the slug alone is long enough that even one flash field doesn't fit under the byte budget, so encodeFormFlashCookieValue returns undefined"
  );
});

test("POST /forms/:slug/submit: Accept: text/html + a validation failure whose form definition disappears between submitForm's own lookup and this route's own second lookup (a race) degrades to no flash cookie, never throws", async (t) => {
  const real = new InMemoryFormDefinitionRepo();
  await real.create(makeDefinition());
  let calls = 0;
  const racyRepo: FormDefinitionRepoPort = {
    findById: (required) => real.findById(required),
    findBySlug: (required) => {
      calls += 1;
      // Call 1 is submitForm's own internal lookup (must succeed so validation actually fails);
      // call 2 is this route's OWN second lookup in setFormFlashCookieForValidationFailure -- made
      // to race a deletion/disable that happened in between.
      return calls === 1 ? real.findBySlug(required) : Promise.resolve(null);
    },
    list: (required) => real.list(required),
    create: (record) => real.create(record),
    update: (record) => real.update(record),
    isSlugTaken: (required) => real.isSlugTaken(required),
  };
  const { server, baseUrl } = await startTestApp({ definitionRepo: racyRepo });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
    body: "",
  });
  assert.equal(res.status, 303);
  assert.equal(calls, 2, "both lookups must have happened for this to be a real regression test of the race");
  assert.equal(res.headers.get("set-cookie"), null, "`definition?.fields ?? []` degrades to an empty field list rather than throwing when the second lookup returns null");
});

test("POST /forms/:slug/submit: an error submitForm never actually raises today (a plain, untyped repo failure) still degrades to a generic 500 INTERNAL_ERROR, not an unhandled rejection", async (t) => {
  const realSubmissionRepo = new InMemoryFormSubmissionRepo();
  const brokenSubmissionRepo = withThrowingMethod(realSubmissionRepo, "create");
  const { server, baseUrl, definitionRepo } = await startTestApp({ submissionRepo: brokenSubmissionRepo as InMemoryFormSubmissionRepo });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  const res = await fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  });
  assert.equal(res.status, 500);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "INTERNAL_ERROR");
});

test("POST /forms/:slug/submit: `req.get(\"host\") ?? \"localhost\"` and `req.params.slug ?? \"\"` fallbacks, forced via a direct handler call -- Host is mandated by HTTP/1.1 but not enforced by Express, so no real request can omit it", async (t) => {
  const { server, app, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  interface ExpressHandlerLayer {
    route?: { path: string; stack: { handle: (req: unknown, res: unknown) => unknown }[] };
  }
  interface ExpressAppWithRouter {
    _router: { stack: ExpressHandlerLayer[] };
  }
  const stack = (app as unknown as ExpressAppWithRouter)._router.stack;
  const layer = stack.find((l) => l.route?.path === "/forms/:slug/submit");
  if (!layer?.route) throw new Error("route not found in router stack");
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;

  let redirectStatus: number | undefined;
  let redirectLocation: string | undefined;
  const res = {
    redirect(status: number, location: string) {
      redirectStatus = status;
      redirectLocation = location;
      return res;
    },
    status() {
      return res;
    },
    json() {
      return res;
    },
    setHeader() {
      return res;
    },
  };
  const req = {
    params: {}, // no :slug at all -> req.params.slug ?? "" fallback
    body: {},
    protocol: "http",
    get: (name: string) => (name === "accept" ? "text/html" : undefined), // no host, no referer
  };

  await handler(req, res);

  // slug "" -> FormDefinitionNotFoundError -> a redirect with kind "error"; the fallback host value
  // itself never appears in the final Location (only pathname+search do), so this test's evidence
  // that the branch ran is that the handler completes and redirects at all rather than throwing
  // while building `new URL("/", \`${req.protocol}://${req.get("host") ?? "localhost"}\`)`.
  assert.equal(redirectStatus, 303);
  const location = new URL(redirectLocation ?? "", "http://localhost");
  assert.equal(location.searchParams.get("form_status"), "error");
});

/**
 * `boundBody`'s `(body ?? {})` fallback (extractRouteHandler's own doc,
 * `helpers/http-test-server.ts`): real `body-parser` always assigns `req.body` (as `{}` at worst),
 * so the right side of this `??` is unreachable through any real HTTP request. Restored 2026-09-03
 * after being wrongly deleted as "unreachable dead code" -- the repo's established answer is to
 * KEEP the guard and exercise it with a hand-built `req` that deliberately violates that contract,
 * same technique (and the same router-stack reach-in, since this route mounts TWO handlers --
 * `express.urlencoded` then the real one -- so `extractRouteHandler`'s `stack[0]` assumption does
 * not hold here) as the `slug ?? ""` test above.
 */
test("POST /forms/:slug/submit: a DB failure in the flash-cookie's own second findBySlug lookup (setFormFlashCookieForValidationFailure) still answers the validation failure — not a hung request", async (t) => {
  // Same call-counting technique as the race test above: call 1 is submitForm's own internal
  // lookup (must succeed so validation actually fails); call 2 is this route's own second lookup
  // inside setFormFlashCookieForValidationFailure, made to REJECT (a transient DB error) rather
  // than resolve null (a race/deletion). That await has no enclosing try in the pre-fix code, so
  // its rejection propagates out of the async handler; Express 4 ignores that rejection, and the
  // request gets no response at all -- only the 5s AbortSignal timeout below turns that hang into
  // a visible failure instead of a stuck run.
  const real = new InMemoryFormDefinitionRepo();
  await real.create(makeDefinition());
  let calls = 0;
  const flakyRepo: FormDefinitionRepoPort = {
    findById: (required) => real.findById(required),
    findBySlug: (required) => {
      calls += 1;
      return calls === 1 ? real.findBySlug(required) : Promise.reject(new Error("simulated repo failure in findBySlug"));
    },
    list: (required) => real.list(required),
    create: (record) => real.create(record),
    update: (record) => real.update(record),
    isSlugTaken: (required) => real.isSlugTaken(required),
  };
  const { server, baseUrl } = await startTestApp({ definitionRepo: flakyRepo });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  const logged: unknown[][] = [];
  const originalConsoleError = console.error;
  let res: Response;
  try {
    console.error = (...args: unknown[]): void => {
      logged.push(args);
    };
    res = await fetch(`${baseUrl}/forms/contact/submit`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" },
      body: "", // "name" omitted -> validation failure, which is what triggers the flash-cookie path
      signal: AbortSignal.timeout(5_000),
    });
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(calls, 2, "both lookups must have happened for this to be a real regression test of the second one failing");
  assert.equal(res.status, 303, "the validation failure must still be answered, not lost behind the flash-cookie step's own DB error");
  const location = new URL(res.headers.get("location") ?? "", baseUrl);
  assert.equal(location.searchParams.get("form_status"), "validation");
  assert.equal(res.headers.get("set-cookie"), null, "the flash cookie itself could not be built, so none should be set");
  assert.deepEqual(unhandled, [], "the repo rejection must be caught, not leak out as a process-wide unhandled rejection");
  assert.equal(logged.length, 1);
  // The shared @jini-ai/cms forms handler now logs its own fixed sentence under the route's scope.
  assert.equal(logged[0]?.[0], "site/forms-submit Failed to set form validation flash cookie.");
  // Why: Jini's describeErrorForLog names the error class only; the caught message (which can carry SQL or paths) is never logged.
  assert.equal(String(logged[0]?.[1]), "Error");
  assert.doesNotMatch(String(logged[0]?.[1]), /simulated repo failure/);
});

test("POST /forms/:slug/submit: `boundBody`'s `(body ?? {})` fallback, forced via a direct handler call with req.body omitted entirely", async (t) => {
  const { server, app, definitionRepo } = await startTestApp();
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());

  interface ExpressHandlerLayer {
    route?: { path: string; stack: { handle: (req: unknown, res: unknown) => unknown }[] };
  }
  interface ExpressAppWithRouter {
    _router: { stack: ExpressHandlerLayer[] };
  }
  const stack = (app as unknown as ExpressAppWithRouter)._router.stack;
  const layer = stack.find((l) => l.route?.path === "/forms/:slug/submit");
  if (!layer?.route) throw new Error("route not found in router stack");
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;

  let statusCode: number | undefined;
  let jsonBody: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
  };
  const req = {
    params: { slug: "contact" },
    body: undefined, // no req.body at all -> boundBody's `(body ?? {})` fallback
    socket: {},
    headers: {},
    protocol: "http",
    get: () => undefined, // no Accept: text/html -> stays on the JSON path
  };

  await handler(req, res);

  // An empty bounded body fails the form's own required "name" field -- proof the `?? {}` produced
  // a real, iterable object rather than throwing on `Object.entries(undefined)`.
  assert.equal(statusCode, 400);
  assert.equal((jsonBody as { code: string }).code, "FORMS_SUBMISSION_VALIDATION_ERROR");
});

test("validation flash cookies preserve upstream cookies and expire in 120 seconds", async t => {
  const { server, baseUrl, definitionRepo } = await startTestApp({ upstreamCookie: true });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition({ fields: [
    { id: "name", label: "Name", type: "text", required: true },
    { id: "email", label: "Email", type: "email", required: false },
  ] }));
  const response = await fetch(`${baseUrl}/forms/contact/submit`, { method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html" }, body: "name=&email=ada%40example.com" });
  assert.equal(response.status, 303);
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.equal(cookies[0], "upstream=kept; Path=/");
  assert.ok(cookies[1].startsWith("tovu_form_flash="));
  assert.ok(cookies[1].includes("Max-Age=120;"));
  const flash = parseFlashCookieHeader(cookies[1]);
  assert.ok(flash);
  assert.deepEqual(decodeFormFlashCookieValue({ raw: flash.raw }), {
    slug: "contact", values: { email: "ada@example.com" },
  });
});


test("form analytics captures only a committed submission, never honeypots or duplicate attempts", { timeout: 5000 }, async (t) => {
  const events: ProductEvent[] = [];
  let captured!: () => void;
  const delivered = new Promise<void>(resolve => { captured = resolve; });
  const { server, baseUrl, definitionRepo, submissionRepo, outbox, bus } = await startTestApp({ productAnalytics: {
    capture: event => { events.push(event); captured(); }, identify: () => {},
  }, allowVisitorAnalytics: async () => true });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await definitionRepo.create(makeDefinition());
  const post = (body: object) => fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const bot = await post({ name: "Ada", _hp: "filled" });
  assert.equal(bot.status, 201);
  assert.deepEqual(await bot.json(), { status: "accepted" });
  assert.deepEqual(events, []);
  for (let i = 0; i < 2; i++) {
    const response = await post({ name: "Ada", _attempt: "same-attempt" });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { status: "accepted" });
    await delivered;
  }
  // Delivery is deliberately asynchronous at the public boundary; drain any pending event before asserting.
  await processOutbox({ outbox, bus, clock: { nowMs: () => Date.parse(NOW) } });
  assert.equal((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items.length, 1);
  // The discarded request allocated only a request subject. The committed row/event then use
  // id-3/id-4; a duplicate's fresh provenance must never create a second conversion.
  assert.deepEqual(events, [{ name: "form_submitted", userId: "visitor:id-2", properties: {
    eventId: "id-4", formId: "def-1", formSlug: "contact", deliveryMode: "live",
  } }]);
});


for (const [reason, error] of [
  ['schema_changed', new FormSchemaChangedError({ fields: [], schemaHash: 'new', draft: {} as never })],
  ['attachment_space', new FormAttachmentSpaceError({ fields: [], answers: {} })],
  ['rate_limited', new FormRateLimitExceededError({ message: 'Too many form requests.', retryAfterSeconds: 30 })],
] as const) {
  test(`form refusal analytics classifies ${reason} without exposing submitted answers`, { timeout: 5000 }, async t => {
    const events: ProductEvent[] = [];
    let captured!: () => void;
    const delivered = new Promise<void>(resolve => { captured = resolve; });
    const repo = new InMemoryFormDefinitionRepo();
    const definitionRepo = new Proxy(repo, { get(target, prop, receiver) {
      if (prop === 'findBySlug') return async () => { throw error; };
      return Reflect.get(target, prop, receiver);
    } });
    const { server, baseUrl } = await startTestApp({ definitionRepo, allowVisitorAnalytics: async () => true,
      productAnalytics: { capture: event => { events.push(event); captured(); }, identify: () => {} } });
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const response = await fetch(`${baseUrl}/forms/contact/submit`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'private answer' }) });
    assert.ok(response.status >= 400);
    await delivered;
    assert.equal(events.length, 1);
    assert.equal(events[0]!.name, 'form_submit_failed');
    assert.deepEqual(events[0]!.properties, { reason, invalidFieldCount: 0 });
  });
}

test('form refusal analytics classifies a submit to a form that does not exist as unavailable', { timeout: 5000 }, async t => {
  const events: ProductEvent[] = [];
  let captured!: () => void;
  const delivered = new Promise<void>(resolve => { captured = resolve; });
  const { server, baseUrl } = await startTestApp({ definitionRepo: new InMemoryFormDefinitionRepo(), allowVisitorAnalytics: async () => true,
    productAnalytics: { capture: event => { events.push(event); captured(); }, identify: () => {} } });
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const response = await fetch(`${baseUrl}/forms/absent-form/submit`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'private answer' }) });
  assert.equal(response.status, 404);
  await delivered;
  assert.deepEqual(events.map(event => [event.name, event.properties]), [['form_submit_failed', { reason: 'unavailable', invalidFieldCount: 0 }]]);
});

const NATIVE_LIMIT_CASES: { name: string; field: FieldDescriptor; limit: number; character: string }[] = [
  { name: "single-line default", field: { id: "answer", label: "Answer", type: "text", required: true }, limit: 100, character: "a" },
  { name: "long-text default", field: { id: "answer", label: "Answer", type: "textarea", required: true }, limit: 2000, character: "a" },
  { name: "explicit override", field: { id: "answer", label: "Answer", type: "text", required: true, maxLength: 5 }, limit: 5, character: "a" },
  { name: "Unicode code points", field: { id: "answer", label: "Answer", type: "text", required: true, maxLength: 5 }, limit: 5, character: "😀" },
];

for (const { name, field, limit, character } of NATIVE_LIMIT_CASES) {
  test(`native form baseline: ${name} rejects overflow without truncation and accepts the exact boundary`, async t => {
    const { server, baseUrl, definitionRepo, submissionRepo, outbox } = await startTestApp();
    t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    await definitionRepo.create(makeDefinition({ fields: [field] }));
    const post = (answer: string) => fetch(`${baseUrl}/forms/contact/submit`, {
      method: "POST", redirect: "manual", headers: { accept: "text/html", referer: `${baseUrl}/contact-us?keep=1` },
      body: new URLSearchParams({ answer }),
    });
    const overflow = await post(character.repeat(limit + 1));
    assert.equal(overflow.status, 303);
    const location = new URL(overflow.headers.get("location")!, baseUrl);
    assert.equal(location.pathname, "/contact-us");
    assert.equal(location.searchParams.get("keep"), "1");
    assert.equal(location.searchParams.get("form_status"), "validation");
    assert.deepEqual(JSON.parse(location.searchParams.get("form_errors")!), [{ field: "answer", reason: "too_long" }]);
    assert.equal(location.searchParams.has("answer"), false);
    assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items, []);
    assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: NOW }), []);
    const answer = character.repeat(limit);
    const accepted = await post(answer);
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.get("location"), "/contact-us?keep=1&form=contact&form_status=success");
    assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items.map(row => row.data), [{ answer }]);
  });
}

test("native form baseline: required field consent is independent of analytics consent and must be checked again after validation", { timeout: 5000 }, async t => {
  const events: ProductEvent[] = [];
  const { server, baseUrl, definitionRepo, submissionRepo, outbox, bus } = await startTestApp({
    allowVisitorAnalytics: async () => false,
    productAnalytics: { capture: event => { events.push(event); }, identify: () => {} },
  });
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  await definitionRepo.create(makeDefinition({ fields: [
    { id: "name", label: "Name", type: "text", required: true },
    { id: "consent", label: "I agree", type: "checkbox", required: true },
  ] }));
  const post = (values: Record<string, string>) => fetch(`${baseUrl}/forms/contact/submit`, {
    method: "POST", redirect: "manual", headers: { accept: "text/html", referer: `${baseUrl}/contact-us` },
    body: new URLSearchParams(values),
  });
  const refused = await post({ name: "Ada" });
  assert.equal(refused.status, 303);
  const location = new URL(refused.headers.get("location")!, baseUrl);
  assert.equal(location.searchParams.get("form_status"), "validation");
  assert.deepEqual(JSON.parse(location.searchParams.get("form_errors")!), [{ field: "consent", reason: "required" }]);
  assert.deepEqual(decodeFormFlashCookieValue({ raw: parseFlashCookieHeader(refused.headers.get("set-cookie")!)!.raw }), {
    slug: "contact", values: { name: "Ada" },
  });
  assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items, []);
  assert.deepEqual(await outbox.claimPending({ batchSize: 10, nowIso: NOW }), []);
  let delivered!: () => void;
  const delivery = new Promise<void>(resolve => { delivered = resolve; });
  await bus.subscribe<Record<string, unknown>>({ eventName: "form.submission.received", handler: async event => {
    assert.equal(Object.hasOwn(event.payload, "analyticsProvenance"), false);
    delivered();
  } });
  const accepted = await post({ name: "Ada", consent: "on" });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get("location"), "/contact-us?form=contact&form_status=success");
  await delivery;
  assert.deepEqual((await submissionRepo.listByDefinition({ workspaceId: WORKSPACE_ID, formDefinitionId: "def-1", limit: 10 })).items.map(row => row.data), [{ name: "Ada", consent: true }]);
  assert.deepEqual(events, []);
});
