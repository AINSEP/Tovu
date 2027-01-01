import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, authenticatedAdminRequest } from "../admin-http/request";
import { adminFailureChannel } from "../admin-failure-channel";
import { setAdminDraftIdentity } from "@jini-ai/admin/shell/lib/admin-draft-identity";

// A fresh dev server registers the agent daemon without spawning it, and an idle daemon parks. A page
// read answered "not running yet" put a red notice on screen although nothing was wrong; the
// caller already shows its own calm state and asks again. A real outage stays loud.
beforeEach(() => { adminFailureChannel.reset(); setAdminDraftIdentity({ id: "owner" }); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); adminFailureChannel.reset(); setAdminDraftIdentity({ id: null }); });

function respondWith({ body, status }: { body: unknown; status: number }): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
}

it.each([
  ["AGENT_DAEMON_PARKED", "the agent daemon is parked"],
  ["AGENT_DAEMON_UNAVAILABLE", "the server's external MCP admissions are unavailable — try again shortly"],
])("publishes no page notice for a read answered 503 %s, and still rejects to the caller", async (code, error) => {
  respondWith({ status: 503, body: { error, code } });
  const rejection = await authenticatedAdminRequest({ path: "", method: "GET" }, { basePath: "/api/agents" }).catch((caught: unknown) => caught);
  expect(rejection).toBeInstanceOf(ApiError);
  expect((rejection as ApiError).code).toBe(code);
  expect(adminFailureChannel.getSnapshot()).toBeNull();
});

it("still publishes a plain-words notice when the daemon is known to have failed", async () => {
  respondWith({ status: 503, body: { error: "the agent daemon is currently unavailable", code: "AGENT_DAEMON_KNOWN_FAILED" } });
  await authenticatedAdminRequest({ path: "", method: "GET" }, { basePath: "/api/agents" }).catch(() => undefined);
  const failure = adminFailureChannel.getSnapshot();
  expect(failure?.step).toBe("GET /api/agents (HTTP 503)");
  expect(failure?.cause).toContain("AGENT_DAEMON_KNOWN_FAILED");
});

it("still publishes a notice when a write is refused because the assistant is unavailable", async () => {
  respondWith({ status: 503, body: { error: "daemon readiness timed out", code: "AGENT_DAEMON_UNAVAILABLE" } });
  await authenticatedAdminRequest({ path: "/rescan", method: "POST" }, { basePath: "/api/agents" }).catch(() => undefined);
  expect(adminFailureChannel.getSnapshot()?.step).toBe("POST /api/agents/rescan (HTTP 503)");
});

// A failed assistant start is latched until a restart, so "try loading them again" was wrong advice
// and the route and code meant nothing to an owner. The server's approved words are what shows.
it("shows the server's plain words and next step for a failed assistant start", async () => {
  const words = { errorId: "ERR-0000-0000-0000-0000", message: "The assistant keeps stopping while it starts.", action: "Copy the error ID and report the problem.", step: "Start the assistant", cause: "The error ID identifies the server report." };
  respondWith({ status: 503, body: { error: words.message, action: words.action, code: "AGENT_DAEMON_KNOWN_FAILED", errorId: "ERR-0000-0000-0000-0000", details: { failure: words } } });
  await authenticatedAdminRequest({ path: "", method: "GET" }, { basePath: "/api/agents" }).catch(() => undefined);
  const failure = adminFailureChannel.getSnapshot();
  expect(failure).toMatchObject({ message: words.message, action: words.action, step: words.step });
  expect(failure?.copyText).not.toMatch(/AGENT_DAEMON|\/api\/agents/);
});

it("reports one failed start incident across repeated polls without suggesting a restart", async () => {
  const words = { errorId: "ERR-0000-0000-0000-0000", message: "The assistant keeps stopping while it starts.", action: "Copy the error ID and report the problem.", step: "Start the assistant", cause: "The error ID identifies the server report." };
  const notify = vi.fn();
  const unsubscribe = adminFailureChannel.subscribe(notify);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      respondWith({ status: 503, body: { error: words.message, action: words.action, code: "AGENT_DAEMON_KNOWN_FAILED", errorId: "ERR-0000-0000-0000-0000", details: { failure: words } } });
      await expect(authenticatedAdminRequest({ path: "", method: "GET" }, { basePath: "/api/agents" })).rejects.toBeInstanceOf(ApiError);
    }
    expect(adminFailureChannel.getSnapshot()).toMatchObject({ message: words.message, action: words.action });
    expect(adminFailureChannel.getSnapshot()?.copyText).not.toMatch(/restart/i);
    expect(notify).toHaveBeenCalledTimes(1);
  } finally { unsubscribe(); }
});
