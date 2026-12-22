import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { createRouteIncidentReporter } from "../../../../../__tests__/helpers/route-incident-reporter.js";
import { startTestServer } from "../../../../../__tests__/helpers/http-test-server.js";
import { registerAdminAssistantLiveChatsRoute } from "../assistant-live-chats.js";

test("reports the host's live chat lock", async (t) => {
  const before = process.env.TOVU_WARM_CLAUDE;
  t.after(() => { if (before === undefined) delete process.env.TOVU_WARM_CLAUDE; else process.env.TOVU_WARM_CLAUDE = before; });
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminAssistantLiveChatsRoute({ errors: createRouteIncidentReporter().errors, app,
    deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }) } });
  const origin = await startTestServer(app, t);
  const read = async () => (await fetch(`${origin}/api/admin/v1/workspaces/ws/system/assistant-live-chats`)).json();
  process.env.TOVU_WARM_CLAUDE = "0";
  assert.deepEqual(await read(), { locked: true });
});
