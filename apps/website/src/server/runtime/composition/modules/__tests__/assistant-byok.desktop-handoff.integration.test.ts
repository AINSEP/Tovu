import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createRouteDeps } from "../../app.js";
import { createAdminCommandSurface } from "#src/assistant/admin-command-surface";
import { resetExternalMcpRosterChangeListenersForTests } from "#src/assistant/external-mcp-roster-change";
import { resetAssistantDaemonSingletonForTests } from "#src/server/runtime/lifecycle/daemon-supervisor";
import { createAssistantByokModule } from "../assistant-byok.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/**
 * @file The desktop MCP handoff that `activateServerFederation` mounts: an authenticated capability
 * delivery reloads the server federation and answers whether the desktop connection was admitted.
 * Its own file because the process-wide desktop runtime captures the handoff token from the
 * environment once, on first use.
 */

const handoffToken = "a".repeat(64);
process.env.TOVU_DESKTOP_MCP_HANDOFF_TOKEN = handoffToken;

test("a delivered desktop capability whose endpoint never answers reloads federation and reports it unadmitted", { timeout: 30_000 }, async t => {
  resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests();
  t.after(() => { resetExternalMcpRosterChangeListenersForTests(); resetAssistantDaemonSingletonForTests(); });
  // A port that was bound and released: nothing serves MCP there.
  const probe = createServer().listen(0, "127.0.0.1"); await once(probe, "listening");
  const deadPort = (probe.address() as AddressInfo).port; probe.close(); await once(probe, "close");
  const deps = createRouteDeps();
  const surface = createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false });
  const module = createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: surface });
  const app = express();
  module.activateServerFederation?.({ router: app });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/desktop-mcp-capability`;
  const deliver = (token: string) => fetch(url, { method: "POST", headers: { authorization: `Bearer ${handoffToken}`, "content-type": "application/json" },
    body: JSON.stringify({ url: `http://127.0.0.1:${deadPort}/mcp`, token }) });
  const response = await deliver("b".repeat(64));
  assert.equal(response.status, 503, "the reload ran and the desktop connection is not among the admitted ones");
  // The first delivery pinned the endpoint: a different capability is refused before any reload.
  assert.equal((await deliver("c".repeat(64))).status, 409);
});
