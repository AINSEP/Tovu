import { EventSource as NodeEventSource } from "eventsource";
import { createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { FRONTEND_SESSION_HEADERS } from "@jini-ai/daemon/http";
import { adminFrontendTabId } from "@jini-ai/admin/shell/lib/admin-frontend-session";
import { act, renderHook } from "@/__tests__/fetch-query-render";
import { expect, it, onTestFinished, vi } from "vitest";
import { serveFrontendRoutes } from "../../../../website/src/server/inbound/assistant/__tests__/frontend-reload.fixture";
import { useAgentPageBridge } from "../../App.hooks";

const principalId = "fixture-owner";
const workspaceId = "fixture-site";
const toolId = "page.find_elements";
const streamPath = `/api/frontend-sessions/stream?capability=${toolId}`;

function installLoopbackTransport({ origin }: { origin: string }) {
  const send = globalThis.fetch;
  // Node's fetch accepts any receiver. A browser's does not, so refuse the same calls it refuses.
  vi.stubGlobal("fetch", async function (this: unknown, input: string | URL, init?: RequestInit) {
    if (this !== undefined && this !== globalThis && this !== window) throw new TypeError("Illegal invocation");
    return send(new URL(input, origin), init);
  });
  // jsdom lacks the native EventSource used when the admin bridge drops request headers.
  vi.stubGlobal("EventSource", class extends NodeEventSource {
    constructor(url: string | URL) { super(new URL(url, origin)); }
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
}

async function attachPage({ handle }: { handle: string }) {
  const hook = renderHook(() => useAgentPageBridge());
  onTestFinished(() => hook.unmount());
  const root = document.createElement("main");
  const button = document.createElement("button");
  button.dataset.agentElement = handle;
  button.textContent = handle;
  root.append(button);
  document.body.append(root);
  onTestFinished(() => root.remove());
  act(() => hook.result.current.setContentEl(root));
  const bridge = hook.result.current.agentBridge!;
  const attachment = await bridge.rebind({ signal: AbortSignal.timeout(5_000) });
  return { hook, attachment };
}

async function refuseOtherOwners({ origin, bindToken, isAttached }: {
  origin: string; bindToken: string; isAttached: () => boolean;
}) {
  const cases: Record<string, string>[] = [
    { "x-frontend-tab-id": "another-tab" },
    { "x-frontend-tab-id": adminFrontendTabId, "x-fixture-person": "another-person" },
    { "x-frontend-tab-id": adminFrontendTabId, "x-fixture-site": "another-site" },
  ];
  for (const ownership of cases) {
    const headers = { ...ownership, [FRONTEND_SESSION_HEADERS.bindToken]: bindToken };
    const response = await fetch(new URL(streamPath, origin), { headers, signal: AbortSignal.timeout(5_000) });
    try {
      expect(response.status, "the other owner opens a separate stream").toBe(200);
      expect(isAttached(), "another owner cannot resume the existing run even with its proof").toBe(false);
    } finally {
      await response.body?.cancel();
    }
  }
}

it("answers a page tool in the same admin run after reload and refuses other owners", async () => {
  const { frontend, executor, origin, streamOwners, close } = await serveFrontendRoutes({ principalId, workspaceId });
  onTestFinished(close);
  installLoopbackTransport({ origin });
  let navigationType = "navigate";
  Object.defineProperty(window.performance, "getEntriesByType", {
    configurable: true, value: () => [{ type: navigationType }],
  });
  onTestFinished(() => { Reflect.deleteProperty(window.performance, "getEntriesByType"); });
  const first = await attachPage({ handle: "before-reload" });
  const owner = { principalId, workspaceId, tabId: adminFrontendTabId };
  const contextRef = JSON.stringify({ principalId, frontendTabId: owner.tabId, frontendBindToken: first.attachment.bindToken });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef });
  onTestFinished(async () => { await lifecycle.finish({ runId: run.id, status: "cancelled", code: null, signal: null, resumable: false }); });
  frontend.bindOnStarted({ request: { contextRef }, lifecycle, run });
  const inspect = () => executor.execute({ principal: { id: principalId }, run: { id: run.id }, toolId, input: {} });
  expect(await inspect(), "the first document answers before the reload").toMatchObject({
    status: "completed", output: { elements: [{ handle: "before-reload" }] },
  });

  window.dispatchEvent(new Event("pagehide"));
  first.hook.unmount();
  const isAttached = () => frontend.hasAttachedSession({ runId: run.id });
  await vi.waitFor(() => expect(isAttached(), "the old attachment has detached").toBe(false));
  await refuseOtherOwners({ origin, bindToken: first.attachment.bindToken, isAttached });

  navigationType = "reload";
  await attachPage({ handle: "after-reload" });
  expect(streamOwners.at(0), "the initial stream resolves the intended tab").toEqual(owner);
  expect(streamOwners.at(-1), "the reloaded stream resolves the same tab").toEqual(owner);
  const result = await inspect();
  expect(result, "the existing run reaches the new document").toMatchObject({
    status: "completed", output: { elements: [{ handle: "after-reload" }] },
  });
});
