/**
 * The reconnect link Tovu hands out for an external MCP server must pass the same query-name check
 * the assistant's navigate tool applies to the Integrations screen, or the link is shown but cannot
 * be followed. `admin-screens.generated.ts` is that screen's published contract (kept equal to the
 * admin panels by the admin app's drift test), so checking against it covers both ends.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { validatePageLink } from "@jini-ai/agentic";

import { ADMIN_SCREENS } from "../../site-inspection/admin-screens.generated.js";
import { externalMcpSettingsDeepLink } from "../external-mcp-oauth.js";

test("the reconnect link's path and query names are accepted by the Integrations screen's navigation contract", () => {
  const link = new URL(externalMcpSettingsDeepLink({ serverId: "srv-reauth-1" }), "http://localhost");
  const query = Object.fromEntries(link.searchParams);
  assert.deepEqual(Object.keys(query).sort(), ["server", "tab"]);

  const accepted = new URL(validatePageLink({ screens: ADMIN_SCREENS, path: link.pathname, query }), "http://localhost");

  assert.equal(accepted.pathname, "/addons/integrations");
  assert.equal(accepted.searchParams.get("tab"), "external-mcp");
  assert.equal(accepted.searchParams.get("server"), "srv-reauth-1");
});
