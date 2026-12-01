import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRouteDeps } from "../../app.js";
import { createSiteAssistantModule } from "../site-assistant.js";
test("site assistant boot tells the operator that its legacy CLI request was refused", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const deps = createRouteDeps();
  const reporter = createRouteIncidentReporter().reporter;
  const cli = createSiteAssistantModule({ deps, reporter }, { env: {
    NODE_ENV: "development", TOVU_SITE_ASSISTANT_MODE: "cli", TOVU_SITE_ASSISTANT_ALLOW_CLI: "1",
  } });
  cli.start!();
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    ["[site-assistant] Visitor CLI execution is disabled locally and in production, regardless of TOVU_SITE_ASSISTANT_ALLOW_CLI; native access is owner-only."],
  ]);
  const byok = createSiteAssistantModule({ deps, reporter }, { env: { TOVU_SITE_ASSISTANT_MODE: "byok" } });
  byok.start!();
  assert.equal(warn.mock.callCount(), 1);
});
