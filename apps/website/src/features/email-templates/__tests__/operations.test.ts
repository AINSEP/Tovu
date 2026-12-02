import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import type { PostKind } from "@jini-ai/core/contracts/site/post-kind";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { InMemoryPostRepo } from "../../post/index.js";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { type PostRecord } from "@jini-ai/cms/posts/post";
import { EMAIL_TEMPLATE_KIND } from "@jini-ai/cms/posts/post";
import { InMemoryPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store.memory";
import { PageConcurrentEditError, PageNotFoundError, PageKindMismatchError } from "@jini-ai/cms/pages/html-document-store";
import { type PagesHtmlDocumentStoreFactory } from "@jini-ai/core/contracts/site/page-html-store";
import {
  createEmailTemplate,
  editEmailTemplate,
  EmailTemplateInputError,
  EmailTemplateNotFoundError,
  EmailTemplateVersionConflictError,
  getEmailTemplate,
  listEmailTemplates,
  previewEmailTemplate,
  renderEmailTemplateForSend,
} from "@jini-ai/platform/mail/email-template-operations";
import { emailTemplateStore, type EmailTemplateDeps } from "@jini-ai/cms/posts/email-template-store";

const WS = "ws-1";
const HTML = '<html><head><meta name="email-fields" content="name=Ada"><title>Hi {{name}}</title></head><body><p>Hello {{name}} {{code}}</p><script>x()</script></body></html>';

function harness(options: { storeFactory?: (repo: InMemoryPostRepo, clock: { nowMs: () => number }) => PagesHtmlDocumentStoreFactory } = {}) {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });
  let ms = Date.parse("2026-10-22T00:00:00.000Z");
  const clock = { nowMs: () => ms };
  let n = 0;
  const deps: EmailTemplateDeps = { EmailTemplateNotFoundError, PageConcurrentEditError,
    workspaceId: WS,
    postRepo: repo,
    clock,
    idGen: { newId: () => `tpl-${++n}` },
    pagesHtmlStore: options.storeFactory?.(repo, clock) ?? ((scope, options = {}) => new InMemoryPagesHtmlDocumentStore({ scope, deps: { ...options, repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} })),
  };
  return { repo, deps, tick: () => { ms += 1000; } };
}

test("create with html stores a draft html row of the email-template kind through the Pages store", async () => {
  const { repo, deps } = harness();
  const created = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "  Welcome  ", html: HTML }, actorId: "u1" });
  assert.deepEqual({ ...created, updatedAt: undefined }, {
    id: "tpl-1", name: "Welcome", subject: "Hi {{name}}", fields: [{ name: "name", sample: "Ada" }], version: 2, updatedAt: undefined, html: HTML, undeclaredFields: ["code"],
  });
  const row = await repo.findById({ workspaceId: WS, id: "tpl-1" });
  assert.equal(row?.kind as string, EMAIL_TEMPLATE_KIND);
  assert.equal(row?.status, "draft");
  assert.equal(row?.bodyFormat, "html");
  assert.equal(row?.slug, "email-template:tpl-1");
});

test("create without html builds the starter from subject and fields (subject defaults to the name)", async () => {
  const { deps } = harness();
  const a = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Receipt", fields: ["orderId", { name: "name", sample: "Ada" }, { name: "plain" }] }, actorId: "u1" });
  assert.equal(a.subject, "Receipt");
  assert.deepEqual(a.fields, [{ name: "orderId" }, { name: "name", sample: "Ada" }, { name: "plain" }]);
  const b = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "B", subject: "Your {{code}}", fields: "code=X1" }, actorId: "u1" });
  assert.equal(b.subject, "Your {{code}}");
  assert.deepEqual(b.fields, [{ name: "code", sample: "X1" }]);
  const c = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "C" }, actorId: "u1" });
  assert.deepEqual(c.fields, []);
});

test("create refuses malformed input before writing anything", async () => {
  const { repo, deps } = harness();
  const cases: Record<string, unknown>[] = [
    {},
    { name: "   " },
    { name: "x".repeat(201) },
    { name: "n", html: 5 },
    { name: "n", subject: 5 },
    { name: "n", fields: 5 },
    { name: "n", fields: [{ sample: "s" }] },
    { name: "n", fields: [null] },
  ];
  for (const input of cases) {
    await assert.rejects(createEmailTemplate({ store: emailTemplateStore({ deps }), input, actorId: "u1" }), EmailTemplateInputError, JSON.stringify(input));
  }
  assert.deepEqual(await repo.list({ workspaceId: WS }), []);
});

test("list returns only live templates, newest first, id breaking ties", async () => {
  const { repo, deps, tick } = harness();
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock: deps.clock }, input: { workspaceId: WS, id: "page-1", title: "A page", kind: "page" } });
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Old", html: HTML }, actorId: "u1" });
  tick();
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "New B", html: HTML }, actorId: "u1" });
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "New C", html: HTML }, actorId: "u1" });
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Trashed", html: HTML }, actorId: "u1" });
  const trashed = await repo.findById({ workspaceId: WS, id: "tpl-4" });
  await repo.save({ ...(trashed as PostRecord), deletedAt: "2026-10-22T01:00:00.000Z" });
  const { templates } = await listEmailTemplates({ store: emailTemplateStore({ deps }) });
  assert.deepEqual(templates.map((t) => t.name), ["New B", "New C", "Old"]);
});

test("get returns one template and refuses missing, trashed, non-template and not-yet-html rows", async () => {
  const { repo, deps } = harness();
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
  assert.equal((await getEmailTemplate({ store: emailTemplateStore({ deps }), id: "tpl-1" })).html, HTML);
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock: deps.clock }, input: { workspaceId: WS, id: "page-1", title: "P", kind: "page" } });
  const docRow: PostRecord = { id: "raw", workspaceId: WS, title: "r", slug: "email-template:raw", bodyJson: { type: "doc", content: [] }, status: "draft", kind: EMAIL_TEMPLATE_KIND as unknown as PostKind, bodyFormat: "doc", bodyHtml: null, updatedAt: "2026-10-22T00:00:00.000Z", version: 1 };
  await repo.save(docRow);
  await repo.save({ ...docRow, id: "nohtml", bodyFormat: "html" });
  for (const id of ["nope", "page-1", "raw", "nohtml"]) {
    await assert.rejects(getEmailTemplate({ store: emailTemplateStore({ deps }), id }), EmailTemplateNotFoundError, id);
  }
});

test("edit writes through compare-and-set and honours a stated expectedVersion", async () => {
  const { deps } = harness();
  const created = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
  const edited = await editEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "tpl-1", html: "<title>New</title><p>x</p>", expectedVersion: created.version }, actorId: "u1" });
  assert.equal(edited.subject, "New");
  assert.equal(edited.version, created.version + 1);
  await assert.rejects(
    editEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "tpl-1", html: "<p>y</p>", expectedVersion: created.version }, actorId: "u1" }),
    EmailTemplateVersionConflictError,
  );
  const unconditioned = await editEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "tpl-1", html: "<p>z</p>" }, actorId: "u1" });
  assert.equal(unconditioned.html, "<p>z</p>");
});

test("edit refuses bad input and unknown ids", async () => {
  const { deps } = harness();
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
  for (const input of [{ html: "x" }, { id: "tpl-1" }, { id: "tpl-1", html: "x", expectedVersion: 0 }, { id: "tpl-1", html: "x", expectedVersion: 1.5 }]) {
    await assert.rejects(editEmailTemplate({ store: emailTemplateStore({ deps }), input, actorId: "u1" }), EmailTemplateInputError, JSON.stringify(input));
  }
  await assert.rejects(editEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "nope", html: "x" }, actorId: "u1" }), EmailTemplateNotFoundError);
});

test("edit maps a concurrent write to a version conflict and lets any other failure through", async () => {
  for (const [thrown, expected] of [[new PageConcurrentEditError("raced"), EmailTemplateVersionConflictError], [new Error("disk"), Error]] as const) {
    const { deps } = harness({
      storeFactory: (repo, clock) => (scope, options = {}) => {
        const store = new InMemoryPagesHtmlDocumentStore({ scope, deps: { ...options, repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
        return Object.assign(store, { write: async () => { throw thrown; } });
      },
    });
    await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
    await assert.rejects(editEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "tpl-1", html: "<p>x</p>" }, actorId: "u1" }), (err: unknown) => err instanceof expected && (expected === Error ? err === thrown : true));
  }
});

test("updatePost treats an email template as not found, so it can never be published", async () => {
  const { repo, deps } = harness();
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
  await assert.rejects(
    updatePost({ deps: {reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual,  repo, clock: deps.clock }, input: { workspaceId: WS, id: "tpl-1", title: "T", slug: "t", bodyJson: { type: "doc", content: [] }, status: "published" } } as never),
    /was not found/,
  );
  assert.equal((await repo.findById({ workspaceId: WS, id: "tpl-1" }))?.status, "draft");
});

test("preview (admin mode) fills samples, keeps scripts, reports missing and undeclared fields", async () => {
  const { deps } = harness();
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
  const preview = await previewEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "tpl-1" } });
  assert.equal(preview.subject, "Hi Ada");
  assert.match(preview.html, /<script>x\(\)<\/script>/);
  assert.deepEqual([preview.mode, preview.scriptsStripped, preview.missingFields, preview.undeclaredFields, preview.text], ["admin", false, ["code"], ["code"], undefined]);
  assert.equal((await previewEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "tpl-1", mode: "admin", values: { name: "Bo", code: 7 } } })).subject, "Hi Bo");
});

test("preview (sent mode) of unsaved html is the static send render, samples unused", async () => {
  const { deps } = harness();
  const preview = await previewEmailTemplate({ store: emailTemplateStore({ deps }), input: { html: HTML, mode: "sent", values: { code: true } } });
  assert.equal(preview.subject, "Hi");
  assert.doesNotMatch(preview.html, /script/);
  assert.equal(preview.text, "Hello true");
  assert.deepEqual([preview.mode, preview.scriptsStripped, preview.missingFields], ["sent", true, ["name"]]);
});

test("preview refuses a bad mode, bad values, and a request naming neither id nor html", async () => {
  const { deps } = harness();
  for (const input of [{ html: HTML, mode: "live" }, { html: HTML, values: [] }, { html: HTML, values: null }, { html: HTML, values: "x" }, { html: HTML, values: { a: {} } }, {}]) {
    await assert.rejects(previewEmailTemplate({ store: emailTemplateStore({ deps }), input }), EmailTemplateInputError, JSON.stringify(input));
  }
  await assert.rejects(previewEmailTemplate({ store: emailTemplateStore({ deps }), input: { id: "nope" } }), EmailTemplateNotFoundError);
});

test("renderEmailTemplateForSend returns subject, static html and text for a saved template", async () => {
  const { deps } = harness();
  await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "T", html: HTML }, actorId: "u1" });
  const sent = await renderEmailTemplateForSend({ store: emailTemplateStore({ deps }), id: "tpl-1", values: { name: "Ada", code: "C" } });
  assert.deepEqual({ subject: sent.subject, text: sent.text, missingFields: sent.missingFields }, { subject: "Hi Ada", text: "Hello Ada C", missingFields: [] });
  assert.doesNotMatch(sent.html, /script|email-fields/);
  await assert.rejects(renderEmailTemplateForSend({ store: emailTemplateStore({ deps }), id: "nope", values: {} }), EmailTemplateNotFoundError);
});

test("a Pages conversion failure rolls back the template and permits a clean retry and conditioned edit", async () => {
  let broken = true;
  const { deps, repo } = harness({ storeFactory: (repo, clock) => (scope, options = {}) => {
    const store = new InMemoryPagesHtmlDocumentStore({ scope, deps: { ...options, repo, clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
    return { read: () => store.read(), capturedVersion: () => store.capturedVersion(), write: ({ html }) => store.write({ html }), ensureHtmlFormat: async ({ seedHtml }) => { if (broken) throw new Error("conversion failed"); return store.ensureHtmlFormat({ seedHtml }); } };
  } });
  await assert.rejects(createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Atomic", html: HTML }, actorId: "u" }), /conversion failed/);
  assert.deepEqual(await repo.list({ workspaceId: WS }), []);
  broken = false; const created = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Atomic", html: HTML }, actorId: "u" }); assert.equal(created.name, "Atomic");
  assert.equal((await listEmailTemplates({ store: emailTemplateStore({ deps }) })).templates.length, 1);
  const html = "<title>Recovered</title><p>Saved after retry</p>";
  const edited = await editEmailTemplate({ store: emailTemplateStore({ deps }),
    input: { id: created.id, html, expectedVersion: created.version }, actorId: "editor" });
  assert.equal(edited.version, created.version + 1);
  assert.equal(edited.html, html);
  assert.equal((await getEmailTemplate({ store: emailTemplateStore({ deps }), id: created.id })).html, html);
  const row = await repo.findById({ workspaceId: WS, id: created.id });
  assert.equal(row?.bodyHtml, html);
  assert.equal(row?.version, created.version + 1);
});

test("object-field samples with unsupported delimiters are refused instead of silently changing declarations", async () => {
  const { deps, repo } = harness();
  for (const field of [{ name: "name", sample: "Doe, Jane" }, { name: "first,last" }, { name: "name=alias" }]) {
    await assert.rejects(createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "N", fields: [field] }, actorId: "u" }), EmailTemplateInputError);
  }
  assert.deepEqual(await repo.list({ workspaceId: WS }), []);
  const created = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "N", fields: [{ name: "name", sample: "Jane Doe" }] }, actorId: "u" });
  assert.deepEqual(created.fields, [{ name: "name", sample: "Jane Doe" }]);
});

test("template listing is bounded and cursor-based, excludes unrelated bodies, and validates pagination", async () => {
  const { deps, repo } = harness();
  for (let i = 0; i < 4; i++) await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: `Template ${i}`, html: HTML }, actorId: "u" });
  const first = await listEmailTemplates({ store: emailTemplateStore({ deps }), input: { limit: 2 } }); assert.equal(first.templates.length, 2); assert.ok(first.nextCursor);
  const second = await listEmailTemplates({ store: emailTemplateStore({ deps }), input: { limit: 2, cursor: first.nextCursor } });
  assert.equal(second.templates.length, 2); assert.equal(second.nextCursor, undefined);
  assert.equal(new Set([...first.templates, ...second.templates].map(row => row.id)).size, 4);
  for (const input of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { cursor: "bad" }, { cursor: Buffer.from("{}").toString("base64url") }]) await assert.rejects(listEmailTemplates({ store: emailTemplateStore({ deps }), input }), EmailTemplateInputError);
  const original = repo.list.bind(repo); repo.list = async () => { throw new Error("unbounded list must not run"); };
  assert.equal((await listEmailTemplates({ store: emailTemplateStore({ deps }) })).templates.length, 4); repo.list = original;
  const missing = Object.assign(Object.create(repo), { listHtmlByKind: undefined });
  await assert.rejects(listEmailTemplates({ store: emailTemplateStore({ deps: { ...deps, postRepo: missing } }) }), /listing is unavailable/);
});

test("generic Trash classifies an email template through the existing Post lifecycle", async () => {
  const { TRASH_ITEM_DELEGATES } = await import("../../trash/trash-item-tool.js");
  const { deps, repo } = harness(); const template = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Trash me", html: HTML }, actorId: "u" });
  const delegate = TRASH_ITEM_DELEGATES.get("post")!;
  assert.deepEqual(await delegate.toDelegateInput({ deps: { workspaceId: WS, postRepo: repo } as never, entityId: template.id }), { id: template.id, kind: "post" });
});


test("Pages stores cannot read, convert or write templates; template-scoped stores cannot read Pages", async () => {
  const { deps, repo } = harness();
  const template = await createEmailTemplate({ store: emailTemplateStore({ deps }), input: { name: "Private template", html: HTML }, actorId: "owner" });
  const page = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: WS, postId: template.id }, deps: { repo, clock: deps.clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
  await assert.rejects(page.read(), PageNotFoundError);
  await assert.rejects(page.ensureHtmlFormat({ seedHtml: "<p>bypass</p>" }), PageKindMismatchError);
  await assert.rejects(page.write({ html: "<p>bypass</p>" }), /before read/);
  assert.equal((await getEmailTemplate({ store: emailTemplateStore({ deps }), id: template.id })).html, HTML);
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock: deps.clock }, input: { workspaceId: WS, id: "only-page", title: "Page", kind: "page" } });
  const pageScope = { workspaceId: WS, postId: "only-page" };
  await new InMemoryPagesHtmlDocumentStore({ scope: pageScope, deps: { repo, clock: deps.clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} }).ensureHtmlFormat({ seedHtml: "<p>page</p>" });
  const templateStore = deps.pagesHtmlStore(pageScope, { allowedKinds: new Set([EMAIL_TEMPLATE_KIND]) });
  await assert.rejects(templateStore.read(), PageNotFoundError);
  await assert.rejects(templateStore.ensureHtmlFormat({ seedHtml: "<p>bypass</p>" }), PageKindMismatchError);
});
