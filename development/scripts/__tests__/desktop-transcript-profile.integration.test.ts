import "../../../apps/website/src/platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createRouteDeps } from "../../../apps/website/src/server/runtime/composition/app.js";
import { createAssistantChatsModule } from "../../../apps/website/src/server/runtime/composition/modules/assistant-chats.js";
import { registerAuthRoutes } from "../../../apps/website/src/server/inbound/admin-http/dev-auth.js";
import { bootAuthenticated } from "../../../apps/website/src/server/__tests__/helpers/http-test-server.js";
import { createRouteIncidentReporter } from "../../../apps/website/src/server/__tests__/helpers/route-incident-reporter.js";
import { makeTovuProfileTranscript } from "../../e2e/desktop/fixtures/long-transcript.js";
import { seedTovuProfileTranscript, type TovuTranscriptApi } from "../../e2e/desktop/_transcript-profile.js";

test("profile fixture round trips through Tovu's authenticated chat routes and real SQLite history", async t => {
  const deps = createRouteDeps();
  const app = express();
  app.use(express.json());
  const errors = createRouteIncidentReporter().errors;
  registerAuthRoutes({ app, deps, errors });
  createAssistantChatsModule(deps).registerRoutes?.({ app, errors });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const request: TovuTranscriptApi = async ({ path, method, body }) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method, headers: { cookie, origin: baseUrl, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as unknown };
  };
  const fixture = makeTovuProfileTranscript({ profile: "smoke" });
  const conversationId = await seedTovuProfileTranscript({ fixture, request });
  assert.ok(conversationId.length > 0);
  const response = await request({ path: `/api/assistant/chats/${encodeURIComponent(conversationId)}/messages`, method: "GET" });
  assert.equal(response.status, 200);
  assert.deepEqual((response.body as { messages: unknown[] }).messages, fixture.messages);
});
