import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
/** @file t02: mechanical list-schema union and id dispatch retain the new list inputs. */
import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { InMemoryPostRepo } from "../../features/post/index.js";
import { installFirstPartyToolContributors } from "../../server/runtime/composition/tool-catalog-manifest.js";

import { createRouteDeps } from "../../server/runtime/composition/app.js";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import { deriveContentReadRegistrations } from "../content-read-tool.js";
import { KEYWORD_MARKER } from "../tool-search-keywords.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

function fixture() {
  installFirstPartyToolContributors({ contributions });
  const contributor = contributions.contributors.list({}).find((entry) => entry.domain === "post");
  assert.ok(contributor);
  const postRepo = new InMemoryPostRepo({});
  const source = contributor.build(
    toAssistantRegistryDeps({
      routeDeps: {
        ...createRouteDeps(),
        workspaceId: "ws",
        postRepo,
        authorize: async () => ({ allowed: true, reason: "matched" }),
      },
    }),
    { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) },
  );
  const dispatched: Array<{ id: string; input: unknown }> = [];
  const wrapped = source.map((r) => ({
    ...r,
    handler: async (ctx: ToolExecutionContext) => {
      dispatched.push({ id: r.descriptor.id, input: ctx.input });
      return r.handler(ctx);
    },
  }));
  const card = deriveContentReadRegistrations({ sourceRegistrations: wrapped }).find(
    (r) => r.descriptor.id === "content_read.content_post",
  );
  assert.ok(card);
  return { card, dispatched, postRepo };
}

function context(input: unknown): ToolExecutionContext {
  return {
    executionId: "exec",
    principal: { id: "owner" },
    run: { id: "run" },
    input,
    signal: new AbortController().signal,
  };
}

test("t02: content_read.content_post accepts optional query/status/fields from the list schema", () => {
  const { card } = fixture();
  const schema = card.descriptor.inputSchema as {
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: boolean;
  };
  assert.equal(schema.properties.query?.type, "string");
  assert.deepEqual(schema.properties.status?.enum, ["draft", "published"]);
  assert.deepEqual((schema.properties.fields?.anyOf as Array<{ type: string }>).map(branch => branch.type), ["array", "string"]);
  assert.deepEqual(schema.required, []);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.id.type, "string");
});

test("t02: content_read.content_post forwards query/fields/status unchanged to list when id is absent", async () => {
  const { card, dispatched } = fixture();
  const input = { kind: "page", query: "Guide", fields: ["slug"], status: "draft", limit: 200 };
  assert.deepEqual(await card.handler(context(input)), { posts: [], total: 0, hasMore: false });
  assert.deepEqual(dispatched, [
    {
      id: "content_post_list",
      input: { kind: "page", query: "Guide", fields: ["slug"], status: "draft", limit: 200 },
    },
  ]);
});

test("t02: present id still selects get rather than list with the new optional fields", async () => {
  const { card, dispatched } = fixture();
  const input = { kind: "page", id: "missing", query: "Guide", fields: ["slug"] };
  await assert.rejects(card.handler(context(input)), /page|post.*missing/);
  assert.deepEqual(dispatched, [
    { id: "content_post_get", input: { kind: "page", id: "missing", query: "Guide", fields: ["slug"] } },
  ]);
});

test("a large post read preserves metadata and only returns the full document on request", async () => {
  const { card, postRepo } = fixture();
  const bodyJson = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Excerpt text. ".repeat(12_000) }] }] };
  await postRepo.save({
    id: "large-post", workspaceId: "ws", kind: "post", slug: "long", title: "Long entry",
    status: "draft", version: 3, bodyJson, bodyFormat: "doc", bodyHtml: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  });
  const input = { id: "large-post" };
  const compact = await card.handler(context(input)) as { post: { version: number; bodyJson?: unknown; bodyOmitted?: boolean; excerpt?: string } };
  assert.equal(compact.post.version, 3);
  assert.equal(compact.post.bodyJson, undefined);
  assert.equal(compact.post.bodyOmitted, true);
  assert.match(compact.post.excerpt ?? "", /^Excerpt text/);
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 10_000, "The compact post response fits its byte budget");
  const full = await card.handler(context({ ...input, includeBody: true })) as { post: { bodyJson: unknown } };
  assert.deepEqual(full.post.bodyJson, bodyJson);
});

test("the generic content reader directs saved HTML reads to the page reader", () => {
  const { card } = fixture();
  const [description] = (card.descriptor.description ?? "").split(KEYWORD_MARKER);
  assert.match(description, /saved HTML page content, call pages_read_html with the page ID, including for drafts/);
});

test("a generic read of a saved HTML draft points to the page reader in the result", async () => {
  const { card, postRepo } = fixture();
  await postRepo.save({
    id: "saved-page", workspaceId: "ws", kind: "page", slug: "saved", title: "Saved page",
    status: "draft", version: 3, bodyJson: { type: "doc", content: [] }, bodyFormat: "html",
    bodyHtml: "<p>Saved source</p>", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  });
  const result = await card.handler(context({ id: "saved-page", includeBody: true })) as { bodyReadHint?: string };
  assert.match(result.bodyReadHint ?? "", /pages_read_html.*saved-page/);
});
