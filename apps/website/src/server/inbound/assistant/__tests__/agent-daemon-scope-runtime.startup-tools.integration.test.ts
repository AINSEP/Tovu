import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FRONTEND_SESSION_HEADERS } from "@jini-ai/daemon/http";
import { createScopeBridge } from "../agent-daemon-scope-runtime.js";
import { serveFrontendRoutes } from "./frontend-reload.fixture.js";

async function attachTab({ origin, tabId, capabilities, signal }: {
  origin: string; tabId: string; capabilities: readonly string[]; signal: AbortSignal;
}, { previousToken }: { previousToken?: string } = {}) {
  const url = new URL("/api/frontend-sessions/stream", origin);
  for (const capability of capabilities) url.searchParams.append("capability", capability);
  const headers = { "x-frontend-tab-id": tabId, ...(previousToken ? { [FRONTEND_SESSION_HEADERS.bindToken]: previousToken } : {}) };
  const response = await fetch(url, { headers, signal });
  assert.equal(response.status, 200, "the daemon accepts the frontend stream");
  assert.ok(response.body, "the attachment has a stream body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n\n")) {
    const next = await reader.read();
    if (next.done) throw new Error("The frontend stream closed before attachment");
    text += decoder.decode(next.value, { stream: true });
  }
  const event = JSON.parse(text.slice("data: ".length, text.indexOf("\n\n"))) as { type: string; bindToken: string };
  assert.equal(event.type, "attached", "the daemon sends a binding before using the page");
  return event.bindToken;
}

test("MCP startup only offers page tools advertised by the run's current tab", async t => {
  const owner = { principalId: "fixture-owner", workspaceId: "fixture-site", tabId: "fixture-tab" };
  const { frontend, origin, registry, close } = await serveFrontendRoutes(owner);
  t.after(close);
  const signal = AbortSignal.timeout(10_000);
  const inspector = "page.find_elements";
  const screenshots = ["page.screenshot", "admin.capture_screenshot"];
  const bindToken = await attachTab({ origin, tabId: owner.tabId, capabilities: [inspector], signal });
  const runId = randomUUID();
  const release = frontend.bindRequest({ runId, bindToken, owner, signal });
  t.after(release);
  const ports = { daemonUrl: origin, env: {}, registry, visibleRegistry: registry, frontendControl: frontend, mintRunCredential: () => randomUUID() };
  const bridge = createScopeBridge(ports);
  const offered = () => bridge.startupToolIds({ runId });
  assert.ok(offered().includes(inspector), "a supported page tool remains in the startup list");
  for (const id of screenshots) {
    assert.equal(frontend.advertisesTool({ runId, toolId: id }), false, `the first tab does not advertise ${id}`);
  }
  assert.deepEqual(offered().filter(id => screenshots.includes(id)), [], "startup never offers screenshots the attached tab cannot answer");

  await attachTab({ origin, tabId: owner.tabId, capabilities: [inspector, ...screenshots], signal }, { previousToken: bindToken });
  for (const id of screenshots) {
    assert.ok(offered().includes(id), `startup offers ${id} once the supporting tab attaches`);
  }
});
