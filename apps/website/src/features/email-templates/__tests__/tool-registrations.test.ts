import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryPostRepo } from "../../post/index.js";
import { InMemoryPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store.memory";
import { buildEmailTemplatesRegistrations, contributeEmailTemplatesTools, emailTemplatesAgentToolCatalog } from "../tool-registrations.js";

const WS = "ws-1";
const HTML = '<html><head><meta name="email-fields" content="name=Ada"><title>Hi {{name}}</title></head><body><p>Hello {{name}}</p></body></html>';

function harness(granted: ReadonlySet<string>) {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });
  const clock = { nowMs: () => Date.parse("2026-10-22T00:00:00.000Z") };
  const asked: string[] = [];
  let n = 0;
  const registrations = buildEmailTemplatesRegistrations({
    workspaceId: WS,
    postRepo: repo,
    clock,
    idGen: { newId: () => `tpl-${++n}` },
    pagesHtmlStore: (scope, options = {}) => new InMemoryPagesHtmlDocumentStore({ scope, deps: { ...options, repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} }),
    authorize: (async (request: { permission: string }) => {
      asked.push(request.permission);
      return granted.has(request.permission) ? { allowed: true, reason: "matched" } : { allowed: false, reason: "no grant" };
    }) as never,
  });
  const byName = new Map(registrations.map((entry) => [entry.descriptor.id, entry]));
  const call = (name: string, input: unknown) => byName.get(name)!.handler({ principal: { id: "admin-1", kind: "user" }, signal: new AbortController().signal, input } as never);
  return { call, asked, byName };
}

test("every catalog tool is registered with its declared risk, and the contributor carries the same builder", () => {
  const { byName } = harness(new Set());
  assert.deepEqual([...byName.keys()].sort(), emailTemplatesAgentToolCatalog.map((tool) => tool.name).sort());
  const contribution = contributeEmailTemplatesTools();
  for (const tool of emailTemplatesAgentToolCatalog) assert.equal(contribution.risk.get(tool.name), tool.sideEffects);
  assert.equal(contribution.domain, "email-templates");
  assert.equal(contribution.build, buildEmailTemplatesRegistrations);
});

test("create, edit, get, list and preview each call the shared operation behind their permission", async () => {
  const { call, asked } = harness(new Set(["content.read", "pages.edit_html"]));
  const created = (await call("email_template_create", { name: "Welcome", html: HTML })) as { id: string; version: number };
  const edited = (await call("email_template_edit", { id: created.id, html: HTML.replace("Hello", "Hey"), expectedVersion: created.version })) as { html: string };
  assert.match(edited.html, /Hey/);
  assert.equal(((await call("email_template_get", { id: created.id })) as { name: string }).name, "Welcome");
  assert.equal(((await call("email_template_list", {})) as { templates: unknown[] }).templates.length, 1);
  assert.equal(((await call("email_template_preview", { id: created.id })) as { subject: string }).subject, "Hi Ada");
  assert.deepEqual(asked, ["pages.edit_html", "pages.edit_html", "content.read", "content.read", "content.read"]);
});

test("a reader without pages.edit_html cannot create or edit", async () => {
  const { call } = harness(new Set(["content.read"]));
  await assert.rejects(call("email_template_create", { name: "W", html: HTML }), /EMAIL_TEMPLATES_FORBIDDEN/);
  await assert.rejects(call("email_template_edit", { id: "x", html: HTML }), /EMAIL_TEMPLATES_FORBIDDEN/);
});

test("operation failures reach the model with stable codes", async () => {
  const { call } = harness(new Set(["content.read", "pages.edit_html"]));
  await assert.rejects(call("email_template_get", { id: "nope" }), /EMAIL_TEMPLATES_NOT_FOUND/);
  await assert.rejects(call("email_template_get", {}), /EMAIL_TEMPLATES_INVALID_INPUT/);
  const created = (await call("email_template_create", { name: "W", html: HTML })) as { id: string };
  await assert.rejects(call("email_template_edit", { id: created.id, html: HTML, expectedVersion: 99 }), /EMAIL_TEMPLATES_VERSION_CONFLICT/);
});

test("S7b: a delayed basis-less template edit cannot overwrite a completed save", async () => {
  const { call, byName } = harness(new Set(["content.read", "pages.edit_html"]));
  const created = await call("email_template_create", { name: "Welcome", html: HTML }) as { id: string };
  const first = await call("email_template_get", { id: created.id }) as { version: number };
  const delayed = await call("email_template_get", { id: created.id }) as { version: number };
  const saved = await call("email_template_edit", {
    id: created.id, html: HTML.replace("Hello", "First writer"), expectedVersion: first.version,
  }) as { version: number };

  await assert.rejects(call("email_template_edit", { id: created.id, html: HTML.replace("Hello", "Delayed writer") }), {
    name: "ToolInputError", message: /expectedVersion.*required.*email_template_get/,
  });
  await assert.rejects(call("email_template_edit", {
    id: created.id, html: HTML.replace("Hello", "Delayed writer"), expectedVersion: delayed.version,
  }), { name: "ToolInputError", message: new RegExp(`EMAIL_TEMPLATES_VERSION_CONFLICT:.*version ${saved.version}, not ${delayed.version}`) });
  assert.deepEqual(await call("email_template_get", { id: created.id }), saved);
  assert.deepEqual((byName.get("email_template_edit")!.descriptor.inputSchema as { required: string[] }).required, ["id", "html", "expectedVersion"]);
});

test("email template rename preserves HTML and existing validation", async () => {
  const { call, asked } = harness(new Set(["content.read", "pages.edit_html"]));
  const created = await call("email_template_create", { name: "Welcome", html: HTML }) as { id: string; version: number; html: string };
  await assert.rejects(call("email_template_rename", { id: created.id, name: " " }), /EMAIL_TEMPLATES_INVALID_INPUT/);
  await assert.rejects(call("email_template_rename", { id: created.id, name: "New name", expectedVersion: 99 }), /EMAIL_TEMPLATES_VERSION_CONFLICT/);
  const renamed = await call("email_template_rename", { id: created.id, name: "New name", expectedVersion: created.version }) as typeof created & { name: string };
  assert.equal(renamed.name, "New name");
  assert.equal(renamed.html, created.html);
  assert.equal(asked.at(-1), "pages.edit_html");
  assert.deepEqual(await call("email_template_get", { id: created.id }), renamed);
});
