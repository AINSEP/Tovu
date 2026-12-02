import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { executeCommand, InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import type { RemoveFormSubmissionFn } from "@jini-ai/cms/forms";
import { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import { registerAdminFormsCreateRoute } from "#src/server/runtime/composition/modules/forms-admin";
import { registerAdminFormsAuthoringRoute } from "#src/server/runtime/composition/modules/forms-admin";
import { registerFormsSubmitRoute } from "../../inbound/public-http/routes/site/forms-submit.js";
import { createFormsAdminModule } from "../../runtime/composition/modules/forms-admin.js";
import { createRouteIncidentReporter } from "../helpers/route-incident-reporter.js";
import { createCapturingResponse, extractRouteHandler } from "../helpers/http-test-server.js";

/** No route this file drives deletes a submission; reaching this is a contract change, not a pass. */
const neverRemovesSubmissions: RemoveFormSubmissionFn = async () => {
  throw new Error("html-form-authoring routes are not expected to remove submissions");
};

/** HTTP acceptance: the admin writes markup and a browser POST saves it without authored endpoints. */
test("HTML create/edit route, native urlencoded POST, confirmation redirect and honeypot discard", async (t) => {
  const formDefinitionRepo = new InMemoryFormDefinitionRepo();
  const formSubmissionRepo = new InMemoryFormSubmissionRepo();
  let id = 0;
  const deps = {
    workspaceId: "ws", formDefinitionRepo, formSubmissionRepo,
    clock: { nowMs: () => Date.parse("2026-10-04T12:00:00Z") }, idGen: { newId: () => `id-${++id}` },
    executeCommand, changeSets: new InMemoryChangeSetRepo(), outbox: new InMemoryOutbox(), bus: new InMemoryEventBus(),
    authorize: async () => ({ allowed: true, reason: "owner" }),
    removeFormSubmission: neverRemovesSubmissions,
  };
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "owner", kind: "user" }; next(); });
  registerAdminFormsCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminFormsAuthoringRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerFormsSubmitRoute({ app, deps: { workspaceId: "ws", submitForm: {
    crypto: globalThis.crypto,
    definitionRepo: formDefinitionRepo, submissionRepo: formSubmissionRepo,
    ...deps, rateLimiter: { check: () => ({ allowed: true as const }) },
  } } });
  const server = createServer(app).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const created = await fetch(`${base}/api/admin/v1/workspaces/ws/forms`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Contact", slug: "contact", mode: "html", html: '<input name="old">' }),
  });
  assert.equal(created.status, 201);
  const { data: form } = await created.json() as { data: { id: string } };
  const edited = await fetch(`${base}/api/admin/v1/workspaces/ws/forms/${form.id}/authoring`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "html", html: '<form action="/wrong" method="get"><input name="email" type="email" required></form>' }),
  });
  assert.equal(edited.status, 200);
  const saved = await edited.json() as { data: { mode: string; html: string; fields: Array<{ id: string }> } };
  assert.equal(saved.data.mode, "html");
  assert.doesNotMatch(saved.data.html, /<form/);
  assert.deepEqual(saved.data.fields.map((field) => field.id), ["email"]);
  const post = async (body: string) => fetch(`${base}/forms/contact/submit`, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/html", referer: `${base}/contact-page` }, body,
  });
  const accepted = await post("email=ada%40example.com&_hp=");
  assert.equal(accepted.status, 303);
  assert.match(accepted.headers.get("location")!, /^\/contact-page\?form=contact&form_status=success$/);
  const invalid = await post("email=ada%40example.com&unknown=value");
  assert.equal(invalid.status, 303);
  assert.match(invalid.headers.get("location")!, /form_status=validation/);
  await post("_hp=bot");
  const submissions = await formSubmissionRepo.listByDefinition({ workspaceId: "ws", formDefinitionId: form.id, limit: 10 });
  assert.deepEqual(submissions.items.map((submission) => submission.data), [{ email: "ada@example.com" }]);

  await t.test("authoring PUT refuses another workspace without changing the form", async () => {
    const before = structuredClone(await formDefinitionRepo.findById({ workspaceId: "ws", id: form.id }));
    const response = await fetch(`${base}/api/admin/v1/workspaces/other/forms/${form.id}/authoring`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Changed" }),
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "workspace was not found" });
    assert.deepEqual(await formDefinitionRepo.findById({ workspaceId: "ws", id: form.id }), before);
  });

  await t.test("authoring PUT returns the form-not-found error for an unknown form", async () => {
    const response = await fetch(`${base}/api/admin/v1/workspaces/ws/forms/missing/authoring`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Changed" }),
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      error: "form definition 'missing' was not found", code: "FORMS_DEFINITION_NOT_FOUND",
    });
  });

  const handler = extractRouteHandler(app, "put", "/api/admin/v1/workspaces/:workspaceId/forms/:formId/authoring");
  // Express supplies required params and normalizes absent JSON bodies. Invoke the real handler
  // directly to exercise its defensive defaults without replacing the write service.
  for (const body of [null, undefined]) {
    await t.test(`authoring PUT preserves form content with a ${body} body`, async () => {
      const before = structuredClone(await formDefinitionRepo.findById({ workspaceId: "ws", id: form.id }));
      const { res, capture } = createCapturingResponse();
      res.locals.principal = { id: "owner", kind: "user" };
      await handler({ params: { workspaceId: "ws", formId: form.id }, body, get: () => undefined }, res);
      assert.equal(capture.statusCode, 200);
      assert.deepEqual((capture.jsonBody as { data: { id: string } }).data.id, form.id);
      // Why: every editable save bumps `version` (lost-update pattern, migration 0042) even when it changes no content.
      assert.deepEqual(await formDefinitionRepo.findById({ workspaceId: "ws", id: form.id }), { ...before!, version: before!.version + 1 });
    });
  }

  await t.test("authoring PUT reports an empty form id when the parameter is absent", async () => {
    const { res, capture } = createCapturingResponse();
    res.locals.principal = { id: "owner", kind: "user" };
    await handler({ params: { workspaceId: "ws" }, body: { name: "Changed" }, get: () => undefined }, res);
    assert.equal(capture.statusCode, 404);
    assert.deepEqual(capture.jsonBody, {
      error: "form definition '' was not found", code: "FORMS_DEFINITION_NOT_FOUND",
    });
  });
});

test("authoring PUT requires admin.forms.manage before any lookup, for existing and missing ids alike", async (t) => {
  const formDefinitionRepo = new InMemoryFormDefinitionRepo();
  const now = "2026-10-04T12:00:00Z";
  const stored = {
    id: "form-1", workspaceId: "ws", name: "Contact", slug: "contact", status: "active" as const, version: 1,
    createdAt: now, updatedAt: now, notify: { enabled: false, recipients: [] },
    fields: [{ id: "email", label: "Email", type: "email" as const, required: true }],
  };
  await formDefinitionRepo.create(stored);
  const asked: string[] = [];
  const deps = {
    workspaceId: "ws", formDefinitionRepo, formSubmissionRepo: new InMemoryFormSubmissionRepo(),
    clock: { nowMs: () => Date.parse(now) }, idGen: { newId: () => "id" },
    executeCommand, changeSets: new InMemoryChangeSetRepo(), outbox: new InMemoryOutbox(), bus: new InMemoryEventBus(),
    authorize: async ({ permission }: { permission: string }) => {
      asked.push(permission);
      return permission === "admin.forms.manage" ? { allowed: false, reason: "no-permission" } : { allowed: true, reason: "granted" };
    },
  };
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "reader", kind: "user" }; next(); });
  registerAdminFormsAuthoringRoute({ errors: createRouteIncidentReporter().errors, app, deps: deps as unknown as Parameters<typeof registerAdminFormsAuthoringRoute>[0]["deps"] });
  const server = createServer(app).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const [formId, body] of [["form-1", {}], ["missing", {}], ["form-1", { mode: "html", html: '<input name="x">' }]] as const) {
    const res = await fetch(`${base}/api/admin/v1/workspaces/ws/forms/${formId}/authoring`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 403, `${formId} ${JSON.stringify(body)}`);
    assert.equal(((await res.json()) as { code: string }).code, "FORBIDDEN");
  }
  assert.deepEqual(asked, ["admin.forms.manage", "admin.forms.manage", "admin.forms.manage"]);
  assert.deepEqual(await formDefinitionRepo.findById({ workspaceId: "ws", id: "form-1" }), stored);
});

test("forms-admin composition registers the dedicated authoring endpoint", () => {
  // A registration assertion catches the easy-to-miss production wiring gap independently of HTTP fixtures.
  const paths: string[] = [];
  const app = { get: () => {}, post: () => {}, delete: () => {}, put: (path: string) => { paths.push(path); } };
  createFormsAdminModule({ deps: {} as Parameters<typeof createFormsAdminModule>[0]["deps"], errors: createRouteIncidentReporter().errors }).registerRoutes!({ app: app as unknown as express.Express });
  assert.ok(paths.includes("/api/admin/v1/workspaces/:workspaceId/forms/:formId/authoring"));
});
