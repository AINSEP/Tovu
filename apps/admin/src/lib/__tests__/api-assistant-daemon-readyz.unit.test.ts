import { afterEach, expect, test, vi } from "vitest";

import { aiAssistantApi } from "../../features/ai-assistant/api/ai-assistant-api";
import { ApiError, REQUEST_TIMEOUT_CODE } from "../admin-http/request";

/**
 * @file `getAssistantDaemonReadyz()` — regression coverage for the 2026-08-17 source-control-ui
 * live-verified finding: under `npm run dev`, `apps/admin/vite.config.ts` did not proxy `/readyz`
 * (fixed alongside this test), so the plain-text 404 Vite's own dev server answers reached
 * `res.json()` unconditionally and threw a raw `Unexpected token 'T', "The server"... is not
 * valid JSON` straight into the "Restart assistant" UI. This file pins the fixture to the REAL
 * text Vite answers for that gap (reproduced live, not invented), same discipline
 * `api-request-unreachable.unit.test.ts` uses for its own proxy-failure fixture.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function stubFetch(impl: () => Promise<Response>): void {
  vi.stubGlobal("fetch", vi.fn(impl));
}

test("a non-JSON response (the dev-proxy-gap fixture) rejects with a clean, operator-facing message — never a raw parse error", async () => {
  stubFetch(
    async () =>
      new Response(
        'The server is configured with a public base URL of /admin/ - did you mean to visit /admin/readyz instead?',
        { status: 404, headers: { "Content-Type": "text/plain" } }
      )
  );

  const error = await aiAssistantApi.getAssistantDaemonReadyz().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe("Could not check the assistant's status (unexpected response, HTTP 404). Reload this page; if it keeps happening, restart the site.");
  expect((error as Error).message).not.toMatch(/Unexpected token|JSON/i);
});

test("a real 200 JSON response resolves with the parsed body", async () => {
  stubFetch(async () => new Response(JSON.stringify({ ready: true }), { status: 200, headers: { "Content-Type": "application/json" } }));

  await expect(aiAssistantApi.getAssistantDaemonReadyz()).resolves.toEqual({ ready: true });
});

test("a real 503 JSON response (a latched failure) still resolves — 503 is an ordinary, meaningful body here, not an error to throw on", async () => {
  stubFetch(
    async () =>
      new Response(JSON.stringify({ ready: false, assistantDaemonKnownFailed: true }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      })
  );

  await expect(aiAssistantApi.getAssistantDaemonReadyz()).resolves.toEqual({ ready: false, assistantDaemonKnownFailed: true });
});

test("a JSON content-type with an unparsable body also rejects cleanly, not with a raw parse error", async () => {
  stubFetch(async () => new Response("{not valid json", { status: 200, headers: { "Content-Type": "application/json" } }));

  const error = await aiAssistantApi.getAssistantDaemonReadyz().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe("Could not check the assistant's status (malformed response, HTTP 200). Reload this page; if it keeps happening, restart the site.");
});

test("a response with no Content-Type header at all rejects the same clean way as a wrong one — the `?? \"\"` fallback side", async () => {
  stubFetch(async () => new Response(undefined, { status: 404 }));

  const error = await aiAssistantApi.getAssistantDaemonReadyz().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe("Could not check the assistant's status (unexpected response, HTTP 404). Reload this page; if it keeps happening, restart the site.");
});

// The status check read `/readyz` with a bare `fetch` and no signal, so when long-lived SSE
// connections had exhausted the browser's per-origin connection budget the request queued forever
// and the "checking" state never ended. It now goes through the same bounded fetch as every
// `request()` call, so it gets the same timeout and the same REQUEST_TIMEOUT error.
test("the request is bounded by an abort signal, not left to queue forever", async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify({ ready: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetchMock);

  await aiAssistantApi.getAssistantDaemonReadyz();

  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe("/readyz");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  expect(init?.credentials).toBe("same-origin");
});

test("a request that times out rejects with the shared REQUEST_TIMEOUT ApiError, not a raw DOMException", async () => {
  stubFetch(async () => {
    throw new DOMException("signal timed out", "TimeoutError");
  });

  const error = await aiAssistantApi.getAssistantDaemonReadyz().catch((e: unknown) => e);

  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(REQUEST_TIMEOUT_CODE);
});

test("the configured deadline aborts a pending fetch and translates its signal reason", async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("signal timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  let signal: AbortSignal | undefined;
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    signal = init?.signal ?? undefined;
    signal?.addEventListener("abort", () => reject(signal!.reason), { once: true });
  })));
  let settled = false;
  const pending = aiAssistantApi.getAssistantDaemonReadyz().catch((error: unknown) => { settled = true; return error; });
  expect(timeout).toHaveBeenCalledWith(60_000);
  expect(signal).toBeInstanceOf(AbortSignal);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(signal!.aborted).toBe(false);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal!.aborted).toBe(true);
  const error = await pending;
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(REQUEST_TIMEOUT_CODE);
});
