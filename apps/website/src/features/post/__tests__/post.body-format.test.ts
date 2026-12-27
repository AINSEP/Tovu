import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import assert from "node:assert/strict";
import test from "node:test";

import type { OutboxPort } from "@jini-ai/core/contracts/events";
import { createPost, type CreatePostInput } from "@jini-ai/cms/posts/post-create";
import { PostValidationError } from "@jini-ai/cms/posts/post";
import { updatePost, type UpdatePostInput } from "@jini-ai/cms/posts/post-update";
import { InMemoryPostRepo } from "../repo.memory.js";

/**
 * @file SPEC-047/ADR-056 Decision 3 / CIC-3 — the `kind` -> `bodyFormat` write-chokepoint gate in
 * `resolveCreateFields`/`createPost`/`updatePost`.
 *
 * AC-1: "a Post can never carry body_format: 'html'" is a security/data-integrity property (the
 * whole reason D-1/D-2 exist — Tiptap must never be offered HTML-shaped content), not a validation
 * nicety a caller could work around by supplying the field directly. `createPost`/`updatePost` are
 * the general Post/Page CRUD chokepoint every admin route and the `content_post_*` tools go through;
 * REQ-5's Pages-vibecoding write path (`PagesHtmlDocumentStore`, `features/pages/html-document-store.sqlite.ts`)
 * is a SEPARATE, narrower adapter that never calls through here at all — so this chokepoint's job in
 * v1 is exactly "this path can never be tricked into producing an html-format row," proven below by
 * smuggling a `bodyFormat`/`bodyHtml` past `CreatePostInput`/`UpdatePostInput`'s own type (a
 * same-shape stand-in for an untyped/JS caller, or a caller trusting client input) and asserting a
 * create is refused with nothing saved and an update still writes `bodyFormat: "doc"`.
 */

const clock = { nowMs: () => Date.parse("2026-08-04T00:00:00.000Z") };

const noopOutbox: OutboxPort = {
  enqueue: async () => {},
  claimPending: async () => [],
  markDelivered: async () => {},
  markFailed: async () => {},
};

test("createPost: a new post always carries bodyFormat 'doc' and bodyHtml null, with no caller input accepted for either", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });

  const { post } = await createPost({
    deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock },
    input: { workspaceId: "ws-1", id: "post-1", title: "Hello", kind: "post" },
  });

  assert.equal(post.bodyFormat, "doc");
  assert.equal(post.bodyHtml ?? null, null);
});

test("createPost: a Post can never carry body_format 'html', even if a caller-supplied input smuggles it in — the create is refused and nothing is saved", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });

  // `as unknown as CreatePostInput` stands in for an untyped caller (a raw JS route handler, or one
  // trusting `req.body` past the type system) — the property below is not part of `CreatePostInput`
  // on purpose, so this only compiles via the cast, exactly the smuggling path AC-1 must defeat.
  // Jini now refuses the create instead of quietly dropping the HTML, so the caller learns its body was not saved.
  const refusal = (error: unknown): boolean => error instanceof PostValidationError
    && error.message === "HTML bodies cannot be saved on create. Send a document body, or add HTML to a page after creating it.";
  for (const smuggled of [{ bodyFormat: "html", bodyHtml: "<p>not tiptap</p>" }, { bodyFormat: "html" }, { bodyHtml: "<p>not tiptap</p>" }]) {
    const smuggledInput = { workspaceId: "ws-1", id: "post-1", title: "Hello", kind: "post", ...smuggled } as unknown as CreatePostInput;
    await assert.rejects(createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock }, input: smuggledInput }), refusal, JSON.stringify(smuggled));
    assert.equal(await repo.findById({ workspaceId: "ws-1", id: "post-1" }), null, `a refused create must not leave a row behind: ${JSON.stringify(smuggled)}`);
  }
});

test("createPost: a kind:'page' input also gets bodyFormat 'doc' in v1 through this chokepoint — html Pages are written only through PagesHtmlDocumentStore, never here", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [] });

  const { post } = await createPost({
    deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock },
    input: { workspaceId: "ws-1", id: "page-1", title: "About", kind: "page" },
  });

  assert.equal(post.bodyFormat, "doc");
  assert.equal(post.bodyHtml ?? null, null);
});

test("updatePost: an existing row's bodyFormat stays 'doc' after an update, even if a caller-supplied input smuggles bodyFormat:'html'", async () => {
  const repo = new InMemoryPostRepo({}, { initialRows: [
    {
      id: "post-1",
      workspaceId: "ws-1",
      title: "Hello",
      slug: "hello",
      bodyJson: { type: "doc", content: [] },
      bodyFormat: "doc",
      bodyHtml: null,
      status: "draft",
      kind: "post",
      updatedAt: "2026-08-03T00:00:00.000Z",
      version: 1,
    },
  ] });

  const smuggledInput = {
    workspaceId: "ws-1",
    id: "post-1",
    title: "Hello Updated",
    slug: "hello",
    bodyJson: { type: "doc", content: [] },
    status: "draft",
    bodyFormat: "html",
    bodyHtml: "<p>not tiptap</p>",
  } as unknown as UpdatePostInput;

  const { post } = await updatePost({ deps: {reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual,  repo, clock, outbox: noopOutbox }, input: smuggledInput });

  assert.equal(post.bodyFormat, "doc");
  assert.equal(post.bodyHtml ?? null, null);

  const saved = await repo.findById({ workspaceId: "ws-1", id: "post-1" });
  assert.equal(saved!.bodyFormat, "doc");
});
