import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import assert from "node:assert/strict";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryEventBus, InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { DEFAULT_BODY_JSON } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo } from "../repo.memory.js";
import { SqlitePostRepo } from "../repo.sqlite.js";
import { buildPostRegistrations } from "../tool-registrations.js";
import { type PostToolDeps } from "../tool-registrations.js";
import { InMemoryPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store.memory";
import { DEFAULT_PAGE_SKELETON } from "../../pages/skeleton.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


/**
 * @file S3 (`fix-plan-web-high-2026-09-24.md` row 6) — `content_post_update` silently dropped an
 * agent-supplied `bodyJson` on a bespoke-HTML page instead of rejecting it. `updatePost` ignores
 * `bodyJson` for an html-format row by design (CIC-3 — see `post.body-format.test.ts` and
 * `metadata-edit-preserves-html.test.ts`), so the tool's own 200 response looked successful while
 * the caller's intended body edit silently never landed. `captureInverse` is the one place in this
 * handler that already reads the existing row before the write, so it is where the guard belongs.
 */

const WORKSPACE_ID = "ws-html-page-body";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-24T00:00:00.000Z";

function fakeRouteDeps<R extends InMemoryPostRepo | SqlitePostRepo = InMemoryPostRepo>(
  postRepo: R = new InMemoryPostRepo({}) as R
) {
  let counter = 0;
  const deps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse(NOW) },
    idGen: { newId: () => `id-${++counter}` },
    changeSets: new InMemoryChangeSetRepo(),
    outbox: new InMemoryOutbox(),
    bus: new InMemoryEventBus(),
    postRepo,
    authorize: async () => ({ allowed: true, reason: "matched" }),
  } as unknown as PostToolDeps;
  return { deps, postRepo };
}

function registrationsFor(deps: PostToolDeps): Map<string, ToolRegistration> {
  return new Map(
    buildPostRegistrations(deps, { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).map((r) => [r.descriptor.id, r])
  );
}

/** Checked registry lookup — mirrors `tool-registrations.optimistic-concurrency.test.ts`'s own. */
function tool(registrations: Map<string, ToolRegistration>, id: string): ToolRegistration {
  const found = registrations.get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

function call(registration: ToolRegistration, input: unknown) {
  const ctx: ToolExecutionContext = {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input,
    signal: new AbortController().signal,
  };
  return registration.handler(ctx);
}

/** Creates a Page and converts it to a bespoke-HTML one carrying `html`, the same technique
 *  `features/pages/__tests__/metadata-edit-preserves-html.test.ts`'s own `seedHtmlPage` uses. */
async function seedHtmlPage(deps: PostToolDeps, postRepo: InMemoryPostRepo | SqlitePostRepo, html: string) {
  await createPost({
    deps: { reservedSegments: RESERVED_SEGMENTS, repo: postRepo, clock: deps.clock },
    input: { workspaceId: WORKSPACE_ID, id: "page-1", title: "Pricing", kind: "page" },
  });
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId: WORKSPACE_ID, postId: "page-1" }, deps: { repo: postRepo, clock: deps.clock, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: (required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">) => restoredEntryRefs({ ...required, report: warnUnindexedEntryRef })} });
  await store.ensureHtmlFormat({ seedHtml: DEFAULT_PAGE_SKELETON });
  await store.read();
  await store.write({ html });
}

test("content_post_update: a different bodyJson on a bespoke-HTML page is REJECTED, not silently dropped", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  const generated = `<section data-agent-element="page-hero" data-agent-role="region"><h1>Pricing</h1></section>`;
  await seedHtmlPage(deps, postRepo, generated);
  const registrations = registrationsFor(deps);

  const before = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "page-1" });
  assert.ok(before);

  await assert.rejects(
    () =>
      call(tool(registrations, "content_post_update"), {
        id: "page-1",
        kind: "page",
        expectedVersion: before!.version,
        title: before!.title,
        slug: before!.slug,
        bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "new" }] }] },
        status: before!.status,
      }),
    (err: unknown) => err instanceof Error && err.message.startsWith("CONTENT_POST_HTML_BODY: page 'page-1'")
  );

  const after = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "page-1" });
  assert.ok(after);
  assert.equal(after!.version, before!.version, "a rejected edit must not advance the row's version");
  assert.equal(after!.bodyHtml, generated, "the generated body must survive verbatim");
});

test("content_post_update: sending bodyJson back exactly as content_post_get returned it still allows a metadata edit", async () => {
  const { deps, postRepo } = fakeRouteDeps();
  const generated = `<section data-agent-element="page-body" data-agent-role="region"><p>Real content</p></section>`;
  await seedHtmlPage(deps, postRepo, generated);
  const registrations = registrationsFor(deps);

  const got = (await call(tool(registrations, "content_post_get"), { id: "page-1", kind: "page" })) as {
    post: { bodyJson: unknown; slug: string; status: string; version: number };
  };

  const updated = (await call(tool(registrations, "content_post_update"), {
    id: "page-1",
    kind: "page",
    expectedVersion: got.post.version,
    title: "Pricing and plans",
    slug: got.post.slug,
    bodyJson: got.post.bodyJson,
    status: got.post.status,
  })) as { post: { title: string; version: number } };

  assert.equal(updated.post.title, "Pricing and plans");

  const after = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "page-1" });
  assert.ok(after);
  assert.equal(after!.title, "Pricing and plans");
  assert.equal(after!.bodyFormat, "html");
  assert.equal(after!.bodyHtml, generated, "the html body must survive the metadata edit");
});

test("content_post_update: the real sqlite placeholder bodyJson, JSON-serialized the way the model sees it, still allows a title edit", async () => {
  // The in-memory case above hands content_post_get's own object reference straight back, so it
  // can't prove the guard's deep-equal matches what an agent actually sends. This one reads through
  // `SqlitePostRepo` (whose `toRecord` fills an html row's NULL `body_json` with the placeholder)
  // and round-trips that bodyJson through JSON, as the tool transport does.
  const { deps, postRepo } = fakeRouteDeps(new SqlitePostRepo({ store: openContentDb({ filePath: ":memory:" }), mediaAccessEvidence: createMediaAccessEvidence() }));
  const generated = `<section data-agent-element="page-body" data-agent-role="region"><p>Real content</p></section>`;
  await seedHtmlPage(deps, postRepo, generated);
  const registrations = registrationsFor(deps);

  const got = JSON.parse(
    JSON.stringify(await call(tool(registrations, "content_post_get"), { id: "page-1", kind: "page" }))
  ) as { post: { bodyJson: unknown; slug: string; status: string; version: number } };
  assert.deepEqual(got.post.bodyJson, DEFAULT_BODY_JSON, "an html row's bodyJson is the shared placeholder");

  const updated = (await call(tool(registrations, "content_post_update"), {
    id: "page-1",
    kind: "page",
    expectedVersion: got.post.version,
    title: "Pricing and plans",
    slug: got.post.slug,
    bodyJson: got.post.bodyJson,
    status: got.post.status,
  })) as { post: { title: string } };
  assert.equal(updated.post.title, "Pricing and plans");

  const after = await postRepo.findById({ workspaceId: WORKSPACE_ID, id: "page-1" });
  assert.ok(after);
  assert.equal(after!.title, "Pricing and plans");
  assert.equal(after!.bodyHtml, generated, "the html body must survive the metadata edit");
});
