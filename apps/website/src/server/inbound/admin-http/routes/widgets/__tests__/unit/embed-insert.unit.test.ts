import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { InMemoryEntryRepo } from "@jini-ai/cms/entries";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminWidgetEmbedInsertRoute } from "#src/server/runtime/composition/modules/widgets";
import type { RouteDeps } from "#src/server/routes/types";
import { portFake } from "#src/server/__tests__/helpers/port-fake";

const path = "/api/admin/v1/workspaces/:workspaceId/entries/:hostEntryId/widget-embeds";
const host = {
  id: "host-7", workspaceId: "ws-7", type: "article", slug: "host-seven", title: "Host Seven",
  status: "draft" as const, version: 4, fieldsJson: {}, publishedAt: null,
  bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep this content" }] }] },
  createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-02T00:00:00Z",
};

async function harness(
  _required: Record<string, never> = {},
  { authorization = { allowed: true, reason: "matched" } }: {
    authorization?: Awaited<ReturnType<RouteDeps["authorize"]>>;
  } = {},
) {
  const app = express();
  const entryRepo = new InMemoryEntryRepo();
  await entryRepo.save(structuredClone(host));
  let authorizations = 0;
  const authorizationInputs: Array<Parameters<RouteDeps["authorize"]>[0]> = [];
  registerAdminWidgetEmbedInsertRoute({ app, deps: portFake<RouteDeps>({
    workspaceId: "ws-7", entryRepo,
    authorize: async (input) => { authorizations++; authorizationInputs.push(input); return authorization; },
  }), errors: createRouteIncidentReporter().errors });
  return {
    entryRepo,
    authorizations: () => authorizations,
    authorizationInputs,
    invoke: async (body: unknown, workspaceId = "ws-7") => {
      const { res, capture } = createCapturingResponse();
      res.locals.principal = { id: "principal-7" };
      await extractRouteHandler(app, "post", path)({ params: { workspaceId, hostEntryId: "host-7" }, body }, res);
      return capture;
    },
  };
}

// F4.4/F6.3: deleting either type guard must fail; each fixture violates only that field.
test("embed insert rejects a missing or mistyped version or widget id before touching the host", async () => {
  const h = await harness();
  for (const body of [
    { widgetEntryId: "widget-9" },
    { baseVersion: "4", widgetEntryId: "widget-9" },
    { baseVersion: 4 },
    { baseVersion: 4, widgetEntryId: 9 },
    undefined, null,
  ]) {
    assert.deepEqual(await h.invoke(body), { statusCode: 400, jsonBody: {
      error: "baseVersion and widgetEntryId are required", code: "VALIDATION_ERROR",
    } });
    assert.deepEqual(await h.entryRepo.findById({ workspaceId: "ws-7", id: "host-7" }), host);
  }
  assert.equal(h.authorizations(), 0);
});

// F4.4: valid body ensures only the workspace guard can reject the request as 404.
test("embed insert rejects a foreign workspace before authorization or mutation", async () => {
  const h = await harness();
  assert.deepEqual(await h.invoke({ baseVersion: 4, widgetEntryId: "widget-9" }, "foreign-workspace"), {
    statusCode: 404, jsonBody: { error: "workspace was not found" },
  });
  assert.equal(h.authorizations(), 0);
  assert.deepEqual(await h.entryRepo.findById({ workspaceId: "ws-7", id: "host-7" }), host);
});

test("embed insert refuses a denied widgets.place grant and preserves the host", async () => {
  const h = await harness({}, { authorization: { allowed: false, reason: "no grant" } });
  assert.deepEqual(await h.invoke({ baseVersion: 4, widgetEntryId: "widget-9" }), {
    statusCode: 403,
    jsonBody: {
      error: "principal 'principal-7' lacks permission 'widgets.place' (no grant)",
      code: "WIDGETS_FORBIDDEN", details: { permission: "widgets.place", reason: "no grant" },
    },
  });
  assert.equal(h.authorizations(), 1);
  assert.deepEqual(h.authorizationInputs, [{ principalId: "principal-7", workspaceId: "ws-7", permission: "widgets.place" }]);
  assert.deepEqual(await h.entryRepo.findById({ workspaceId: "ws-7", id: "host-7" }), host);
});
