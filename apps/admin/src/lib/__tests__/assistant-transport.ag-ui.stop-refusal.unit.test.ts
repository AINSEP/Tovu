import { afterEach, expect, test, vi } from "vitest";
import { cancelAcceptedRunOverHttp, cancelPendingRunOverHttp } from "../assistant-transport-ag-ui";

afterEach(() => { vi.unstubAllGlobals(); });

const accepted = { runId: "run-1", messageId: "msg-1", conversationId: "conv-1" };

test.each([
  ["accepted", () => cancelAcceptedRunOverHttp(accepted)],
  ["pending", () => cancelPendingRunOverHttp(accepted)],
])("a refused Stop (%s run) shows the server's own sentence", async (_name, stop) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "CONFLICT", message: "This run belongs to another chat." } }), { status: 409 })));
  await expect(stop()).rejects.toThrow("This run belongs to another chat.");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 502 })));
  await expect(stop()).rejects.toThrow("Stopping the assistant failed (HTTP 502).");
});
