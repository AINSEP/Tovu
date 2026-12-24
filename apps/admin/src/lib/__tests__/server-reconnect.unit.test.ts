import { afterEach, describe, expect, it, vi } from "vitest";

import { API_UNREACHABLE_CODE, ApiError, requestOnce, requestRidingOutRestart } from "../admin-http/request";
import { browserServerReconnectDeps, serverReconnect, serverReconnectForMode } from "../server-reconnect";
import { createServerReconnect, probeReadyz, shouldRetryAfterReconnect, type ServerReconnect } from "@jini-ai/admin/browser/server-reconnect";

/**
 * @file Riding out a server restart (2026-10-05, S3): the `/readyz` poll, which failures are retried,
 * and the retry wrapper `request()` uses. Fakes only — no real server, no module mocks.
 */

/** Jini's default wait between the slow probes that go on after a reconnect has given up. */
const SLOW_POLL_MS = 5_000;

/** Short waits end at once. The slow wait never ends: ending it at once would make the slow probe loop spin forever. */
function fakeClock() {
  let now = 0;
  const sleep = async ({ ms }: { ms: number }) => {
    if (ms >= SLOW_POLL_MS) return new Promise<void>(() => {});
    now += ms;
  };
  return { now: () => now, sleep };
}

function fakeReconnect(back: boolean): ServerReconnect & { waits: number; reached: number } {
  const fake = {
    waits: 0,
    reached: 0,
    getStatus: () => "online" as const,
    subscribe: () => () => {},
    waitUntilReachable: async () => (fake.waits++, back),
    markReachable: () => void fake.reached++,
  };
  return fake;
}

const unreachable = () => new ApiError({ message: "unreachable", status: 0 }, { code: API_UNREACHABLE_CODE, body: {} });

afterEach(() => vi.unstubAllGlobals());

describe("createServerReconnect", () => {
  it("polls until /readyz answers, reporting reconnecting then online", async () => {
    const clock = fakeClock();
    const answers = [false, false, true];
    const reconnect = createServerReconnect({ probe: async () => answers.shift()!, ...clock });
    const seen: string[] = [];
    reconnect.subscribe(() => seen.push(reconnect.getStatus()));
    expect(await reconnect.waitUntilReachable()).toBe(true);
    expect(seen).toEqual(["reconnecting", "online"]);
  });

  it("gives up after the timeout and reports unreachable", async () => {
    const clock = fakeClock();
    const reconnect = createServerReconnect({ probe: async () => false, ...clock }, { pollMs: 500, timeoutMs: 2_000 });
    expect(await reconnect.waitUntilReachable()).toBe(false);
    expect(reconnect.getStatus()).toBe("unreachable");
  });

  it("shares one poll between concurrent waiters", async () => {
    let probes = 0;
    const reconnect = createServerReconnect({ probe: async () => (probes++, true), ...fakeClock() });
    await Promise.all([reconnect.waitUntilReachable(), reconnect.waitUntilReachable()]);
    expect(probes).toBe(1);
  });

  it("a subscriber that waits on 'reconnecting' joins the running poll instead of re-entering it", async () => {
    let probes = 0;
    const reconnect = createServerReconnect({ probe: async () => (probes++, true), ...fakeClock() });
    const seen: string[] = [];
    const joined: Promise<boolean>[] = [];
    reconnect.subscribe(() => {
      seen.push(reconnect.getStatus());
      if (reconnect.getStatus() === "reconnecting") joined.push(reconnect.waitUntilReachable());
    });
    const first = reconnect.waitUntilReachable();
    expect(joined).toHaveLength(1);
    expect(joined[0]).toBe(first);
    expect(await first).toBe(true);
    expect(probes).toBe(1);
    expect(seen).toEqual(["reconnecting", "online"]);
  });

  it("does not re-announce 'reconnecting' when a poll whose probe threw is retried", async () => {
    const answers: Array<() => Promise<boolean>> = [async () => { throw new Error("probe crashed"); }, async () => true];
    const reconnect = createServerReconnect({ probe: () => answers.shift()!(), ...fakeClock() });
    const seen: string[] = [];
    reconnect.subscribe(() => seen.push(reconnect.getStatus()));
    await expect(reconnect.waitUntilReachable()).rejects.toThrow("probe crashed");
    expect(reconnect.getStatus()).toBe("reconnecting");
    expect(await reconnect.waitUntilReachable()).toBe(true);
    expect(seen).toEqual(["reconnecting", "online"]);
  });
});

describe("shouldRetryAfterReconnect", () => {
  const base = { code: API_UNREACHABLE_CODE, unreachableCode: API_UNREACHABLE_CODE, upstreamRefused: false, retryWrites: false };
  it("retries reads, never other error codes", () => {
    expect(shouldRetryAfterReconnect({ ...base, method: undefined })).toBe(true);
    expect(shouldRetryAfterReconnect({ ...base, method: "HEAD" })).toBe(true);
    expect(shouldRetryAfterReconnect({ ...base, code: "VALIDATION_ERROR", method: "GET" })).toBe(false);
  });
  it("retries a write only when it never reached the server or the caller allows it", () => {
    expect(shouldRetryAfterReconnect({ ...base, method: "POST" })).toBe(false);
    expect(shouldRetryAfterReconnect({ ...base, method: "POST", upstreamRefused: true })).toBe(true);
    expect(shouldRetryAfterReconnect({ ...base, method: "post", retryWrites: true })).toBe(true);
  });
});

describe("requestRidingOutRestart", () => {
  it("waits for the server and sends a read once more", async () => {
    const reconnect = fakeReconnect(true);
    let sends = 0;
    const result = await requestRidingOutRestart(
      { send: async () => (++sends === 1 ? Promise.reject(unreachable()) : "ok"), method: "GET" },
      { reconnect },
    );
    expect([result, sends, reconnect.waits]).toEqual(["ok", 2, 1]);
  });

  it("does not repeat a write that may have run", async () => {
    const reconnect = fakeReconnect(true);
    await expect(requestRidingOutRestart({ send: async () => Promise.reject(unreachable()), method: "POST" }, { reconnect })).rejects.toThrow("unreachable");
    expect(reconnect.waits).toBe(0);
  });

  it("repeats a login (retryWrites) once the server is back", async () => {
    const reconnect = fakeReconnect(true);
    let sends = 0;
    const result = await requestRidingOutRestart(
      { send: async () => (++sends === 1 ? Promise.reject(unreachable()) : "signed in"), method: "POST" },
      { retryWrites: true, reconnect },
    );
    expect(result).toBe("signed in");
  });

  it("rethrows the original error when the server never comes back", async () => {
    const error = unreachable();
    await expect(requestRidingOutRestart({ send: async () => Promise.reject(error), method: "GET" }, { reconnect: fakeReconnect(false) })).rejects.toBe(error);
  });

  it("repeats a write the dev proxy marked upstream-refused", async () => {
    const responses = [
      new Response("The Tovu server is restarting.", { status: 503, headers: { "x-tovu-upstream-status": "upstream-refused" } }),
      new Response(JSON.stringify({ id: "p1" }), { status: 201, headers: { "content-type": "application/json" } }),
    ];
    vi.stubGlobal("fetch", vi.fn(async () => responses.shift()!));
    const reconnect = fakeReconnect(true);
    const result = await requestRidingOutRestart({ send: () => requestOnce<{ id: string }>({ path: "/posts", init: { method: "POST", body: "{}" } }), method: "POST" }, { reconnect });
    expect(result).toEqual({ id: "p1" });
    expect(reconnect.waits).toBe(1);
  });
});

describe("a request that reaches the server (A-2, 2026-10-22)", () => {
  /** A reconnect whose first outage already timed out: status "unreachable". */
  async function gaveUp() {
    const reconnect = createServerReconnect({ probe: async () => false, ...fakeClock() }, { pollMs: 500, timeoutMs: 400 });
    expect(await reconnect.waitUntilReachable()).toBe(false);
    return reconnect;
  }

  it("brings an unreachable server back online and tells listeners once", async () => {
    const reconnect = await gaveUp();
    const seen: string[] = [];
    reconnect.subscribe(() => seen.push(reconnect.getStatus()));
    reconnect.markReachable();
    reconnect.markReachable();
    expect(reconnect.getStatus()).toBe("online");
    expect(seen).toEqual(["online"]);
  });

  it("leaves a running poll's 'reconnecting' to the poll, and an online server untouched", async () => {
    const answers = [false, true];
    let reconnect!: ServerReconnect;
    const during: string[] = [];
    reconnect = createServerReconnect({ probe: async () => { reconnect.markReachable(); during.push(reconnect.getStatus()); return answers.shift()!; }, ...fakeClock() });
    const seen: string[] = [];
    reconnect.subscribe(() => seen.push(reconnect.getStatus()));
    reconnect.markReachable();
    expect(await reconnect.waitUntilReachable()).toBe(true);
    expect(during).toEqual(["reconnecting", "reconnecting"]);
    expect(seen).toEqual(["reconnecting", "online"]);
  });

  it("a successful request through requestRidingOutRestart clears the unreachable banner", async () => {
    const reconnect = await gaveUp();
    expect(await requestRidingOutRestart({ send: async () => "ok", method: "GET" }, { reconnect })).toBe("ok");
    expect(reconnect.getStatus()).toBe("online");
  });

  it("marks only a request that succeeded, never a failed one", async () => {
    const reconnect = fakeReconnect(false);
    await requestRidingOutRestart({ send: async () => "ok", method: "POST" }, { reconnect });
    await expect(requestRidingOutRestart({ send: async () => Promise.reject(unreachable()), method: "GET" }, { reconnect })).rejects.toThrow("unreachable");
    expect([reconnect.reached, reconnect.waits]).toEqual([1, 1]);
  });
});

describe("createServerReconnect listeners", () => {
  it("stops notifying a listener once it unsubscribes", async () => {
    const answers = [false, true, false, true];
    const reconnect = createServerReconnect({ probe: async () => answers.shift()!, ...fakeClock() });
    const seen: string[] = [];
    const unsubscribe = reconnect.subscribe(() => seen.push(reconnect.getStatus()));
    await reconnect.waitUntilReachable();
    unsubscribe();
    await reconnect.waitUntilReachable();
    expect(seen).toEqual(["reconnecting", "online"]);
    expect(answers).toEqual([]);
  });

  it("starts a fresh poll for a later outage, moving from unreachable back to reconnecting", async () => {
    const answers = [false, false, true];
    const reconnect = createServerReconnect({ probe: async () => answers.shift()!, ...fakeClock() }, { pollMs: 500, timeoutMs: 400 });
    const seen: string[] = [];
    reconnect.subscribe(() => seen.push(reconnect.getStatus()));
    expect(await reconnect.waitUntilReachable()).toBe(false);
    expect(await reconnect.waitUntilReachable()).toBe(true);
    expect(seen).toEqual(["reconnecting", "unreachable", "reconnecting", "online"]);
  });
});

describe("probeReadyz", () => {
  it("is up only when /readyz answers with its own ready JSON, ready or not", async () => {
    const calls: [string, RequestInit][] = [];
    const reply = (response: Response | Error) => ({ request: async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push([String(url), init!]);
      if (response instanceof Error) throw response;
      return response;
    } });
    expect(await probeReadyz({ url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000), ...reply(new Response('{"ready":true}', { status: 200 })) })).toBe(true);
    expect(await probeReadyz({ url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000), ...reply(new Response('{"ready":false}', { status: 503 })) })).toBe(true);
    expect(await probeReadyz({ url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000), ...reply(new Response("Bad Gateway", { status: 502 })) })).toBe(false);
    expect(await probeReadyz({ url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000), ...reply(new Response("null", { status: 200 })) })).toBe(false);
    expect(await probeReadyz({ url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000), ...reply(new Response('{"ok":true}', { status: 200 })) })).toBe(false);
    expect(await probeReadyz({ url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000), ...reply(new TypeError("Failed to fetch")) })).toBe(false);
    expect(calls[0]![0]).toBe("/readyz");
    expect(calls[0]![1]).toMatchObject({ credentials: "same-origin", cache: "no-store" });
    expect(calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });

  it("defaults to the browser fetch", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { urls.push(url); return new Response('{"ready":true}'); });
    expect(await probeReadyz({ request: fetch, url: "/readyz", timeoutSignal: () => AbortSignal.timeout(2_000) })).toBe(true);
    expect(await browserServerReconnectDeps().probe()).toBe(true);
    expect(urls).toEqual(["/readyz", "/readyz"]);
  });
});

describe("browser reconnect wiring", () => {
  it("sleeps on a real timer and reads the wall clock", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000);
      const deps = browserServerReconnectDeps();
      expect(deps.now()).toBe(1_000);
      let slept = false;
      const sleeping = deps.sleep({ ms: 500 }).then(() => { slept = true; });
      await vi.advanceTimersByTimeAsync(499); expect(slept).toBe(false);
      await vi.advanceTimersByTimeAsync(1); await sleeping; expect(slept).toBe(true);
      expect(deps.now()).toBe(1_500);
    } finally { vi.useRealTimers(); }
  });

  it("never probes under the test build, and builds a real online reconnect for any other mode", async () => {
    const probes: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => { probes.push(url); return new Response('{"ready":true}'); });
    const inert = serverReconnectForMode({ mode: "test" });
    expect(serverReconnect.getStatus()).toBe("online");
    expect(await serverReconnect.waitUntilReachable()).toBe(false);
    let notified = 0;
    const unsubscribe = inert.subscribe(() => { notified++; });
    expect(await inert.waitUntilReachable()).toBe(false);
    inert.markReachable();
    unsubscribe();
    expect([inert.getStatus(), notified, probes]).toEqual(["online", 0, []]);

    const live = serverReconnectForMode({ mode: "development" });
    expect(live.getStatus()).toBe("online");
    expect(await live.waitUntilReachable()).toBe(true);
    expect(probes).toEqual(["/readyz"]);
  });

  describe("when the tab becomes visible", () => {
    function showTab(state: DocumentVisibilityState) {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    }
    afterEach(() => vi.restoreAllMocks());

    it("calls the listener only while visible, and stops after it is unsubscribed", () => {
      const listener = vi.fn();
      const stop = browserServerReconnectDeps().onVisible?.(listener);
      showTab("hidden");
      expect(listener).not.toHaveBeenCalled();
      showTab("visible");
      expect(listener).toHaveBeenCalledTimes(1);
      stop?.();
      showTab("visible");
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("clears the unreachable notice at once when the server is back, without waiting for the next slow probe", async () => {
      const clock = fakeClock();
      let serverUp = false;
      const reconnect = createServerReconnect({
        // The clock's slow wait never ends, so only the visible tab can trigger the next probe.
        ...browserServerReconnectDeps(), probe: async () => serverUp, ...clock,
      }, { timeoutMs: 100, pollMs: 50, slowPollMs: SLOW_POLL_MS });
      expect(await reconnect.waitUntilReachable()).toBe(false);
      expect(reconnect.getStatus()).toBe("unreachable");
      serverUp = true;
      showTab("visible");
      await vi.waitFor(() => expect(reconnect.getStatus()).toBe("online"));
    });
  });
});
