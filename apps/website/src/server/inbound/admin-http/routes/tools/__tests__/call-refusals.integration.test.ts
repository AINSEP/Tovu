import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminToolCallRoute } from "../call.js";

async function mount({ t }: { t: TestContext }, _options = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.principal = { id: "operator", kind: "user" };
    res.locals.authCredentialKind = req.get("authorization") ? "api_key" : "session";
    next();
  });
  const refuseExecution = async () => assert.fail("a refused tool must not execute");
  registerAdminToolCallRoute({ app, errors: createRouteIncidentReporter().errors, deps: {
    workspaceId: "local",
    authorize: async () => ({ allowed: true, reason: "test grant" }),
    execute: refuseExecution,
    operatorWrites: new Map([["plugins_uninstall", refuseExecution], ["theme_write_file", refuseExecution]]),
    describe: () => undefined,
    mintOperationId: () => "unused",
  } });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("shared admin tool refusals describe both plugin and theme requests", async t => {
  const origin = await mount({ t });
  for (const toolId of ["plugins_uninstall", "theme_write_file"]) {
    for (const refusal of [
      { workspace: "local", credential: "Bearer machine", status: 403, message: /Sign in with an operator session to use admin tools/ },
      { workspace: "foreign", credential: undefined, status: 404, message: /This admin session cannot use admin tools in that workspace/ },
    ] as const) {
      const headers = new Headers({ "content-type": "application/json", origin });
      if (refusal.credential) headers.set("authorization", refusal.credential);
      const response = await fetch(`${origin}/api/admin/v1/workspaces/${refusal.workspace}/tools/call`, {
        method: "POST",
        headers,
        body: JSON.stringify({ toolId, input: {} }),
      });
      assert.equal(response.status, refusal.status);
      assert.match(await response.text(), refusal.message);
    }
  }
});
