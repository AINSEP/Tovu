import assert from "node:assert/strict";
import test from "node:test";

import {
  createRateLimiter,
  LOGIN_STRICT,
  MAGIC_LINK_COMPLETE_ATTEMPT,
  MAGIC_LINK_PER_EMAIL,
  MAGIC_LINK_PER_IP,
  resolveClientIp,
  SITE_ASSISTANT_PER_IP,
  OUTBOUND_CALL_PER_IP,
  EXTERNAL_MCP_OAUTH_PER_IP,
  EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP,
  ADMIN_SURFACE_FILES_PER_IP,
  ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL,
} from "../rate-limit.js";
import { createMemoryCounterStore } from "@jini-ai/http-kit/rate-limit";
import type { RateLimitProfile } from "@jini-ai/core/contracts/site/http-kit-rate-limit";

/**
 * @file Unit coverage for the REQ-14/AC-18 `LOGIN_STRICT` rate-limit
 * primitive: the fixed-window counter (`createRateLimiter`) and the
 * client-IP resolution rule (`resolveClientIp`), tested in isolation from
 * Express/HTTP. Route-level wiring (429 shape, real request flow) is covered
 * separately in `server/__tests__/login-rate-limit.test.ts`.
 */

/** Fake `ClockPort` so window-boundary tests move time forward without sleeping. */
function fakeClock(startIso: string) {
  let currentIso = startIso;
  return {
    clock: { nowMs: () => new Date(currentIso).getTime() },
    advanceMs(ms: number) {
      currentIso = new Date(new Date(currentIso).getTime() + ms).toISOString();
    },
  };
}

test("createRateLimiter: requests under the max all pass", async () => {
  assert.deepEqual(LOGIN_STRICT, { max: 10, windowSeconds: 60, burst: 0 });
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: LOGIN_STRICT, clock });

  for (let i = 0; i < 10; i++) {
    const result = await limiter.check({ key: "1.2.3.4" });
    assert.equal(result.allowed, true, `request ${i + 1} should pass`);
  }
});

test("createRateLimiter: the (max+1)th request in the window is rejected with a positive integer retryAfterSeconds", async () => {
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: LOGIN_STRICT, clock });

  for (let i = 0; i < 10; i++) {
    assert.equal((await limiter.check({ key: "1.2.3.4" })).allowed, true);
  }

  const eleventh = await limiter.check({ key: "1.2.3.4" });
  assert.equal(eleventh.allowed, false);
  if (eleventh.allowed) throw new Error("unreachable");
  assert.ok(Number.isInteger(eleventh.retryAfterSeconds), "retryAfterSeconds must be an integer");
  assert.ok(eleventh.retryAfterSeconds > 0, "retryAfterSeconds must be positive");
  assert.ok(
    eleventh.retryAfterSeconds <= LOGIN_STRICT.windowSeconds,
    "retryAfterSeconds must not exceed the window length"
  );
  advanceMs(30_000);
  assert.deepEqual((await limiter.check({ key: "1.2.3.4" })), { allowed: false, retryAfterSeconds: 30 });
  advanceMs(1);
  assert.deepEqual((await limiter.check({ key: "1.2.3.4" })), { allowed: false, retryAfterSeconds: 30 }, "fractional seconds round up");
});

test("createRateLimiter: different IPs have independent counters", async () => {
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: LOGIN_STRICT, clock });

  for (let i = 0; i < LOGIN_STRICT.max; i++) {
    assert.equal((await limiter.check({ key: "1.1.1.1" })).allowed, true);
  }
  // 1.1.1.1 is now exhausted...
  assert.equal((await limiter.check({ key: "1.1.1.1" })).allowed, false);
  // ...but a different key starts with a fresh window.
  assert.equal((await limiter.check({ key: "2.2.2.2" })).allowed, true);
});

test("createRateLimiter: the window resets once windowSeconds elapses", async () => {
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: LOGIN_STRICT, clock });

  for (let i = 0; i < LOGIN_STRICT.max; i++) {
    assert.equal((await limiter.check({ key: "1.2.3.4" })).allowed, true);
  }
  assert.equal((await limiter.check({ key: "1.2.3.4" })).allowed, false);

  // Just under the window boundary: still blocked.
  advanceMs(60_000 - 1);
  assert.equal((await limiter.check({ key: "1.2.3.4" })).allowed, false);

  // At/after the window boundary: a fresh window starts.
  advanceMs(1);
  assert.equal((await limiter.check({ key: "1.2.3.4" })).allowed, true);
});

test("createRateLimiter: a profile's burst allowance extends the effective ceiling (forward-compat shape for WRITE_STANDARD/READ_STANDARD)", async () => {
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const profileWithBurst: RateLimitProfile = { windowSeconds: 60, max: 2, burst: 1 };
  const limiter = createRateLimiter({ profile: profileWithBurst, clock });

  assert.equal((await limiter.check({ key: "k" })).allowed, true);
  assert.equal((await limiter.check({ key: "k" })).allowed, true);
  assert.equal((await limiter.check({ key: "k" })).allowed, true, "3rd request consumes the burst allowance");
  assert.equal((await limiter.check({ key: "k" })).allowed, false, "4th request exceeds max+burst");
});

test("resolveClientIp: without Express req.ip or a trusted-proxy list, uses the socket peer address", () => {
  const req = {
    socket: { remoteAddress: "203.0.113.9" },
    headers: { "x-forwarded-for": "9.9.9.9" },
  };
  assert.equal(resolveClientIp(req), "203.0.113.9");
});

test("resolveClientIp: uses Express's resolved client IP when no explicit proxy matches", () => {
  assert.equal(resolveClientIp({
    ip: "203.0.113.9", socket: { remoteAddress: "10.0.0.1" }, headers: { "x-forwarded-for": "6.6.6.6" },
  }), "203.0.113.9");
});

test("resolveClientIp: handles array forwarded headers, exact mapped-IPv6 peers, and missing addresses", () => {
  const req = {
    socket: { remoteAddress: "::ffff:10.0.0.1" },
    headers: { "x-forwarded-for": [" 9.9.9.9, 10.0.0.1", "8.8.8.8"] },
  };
  assert.equal(resolveClientIp(req, ["::ffff:10.0.0.1"]), "9.9.9.9");
  assert.equal(resolveClientIp(req, ["10.0.0.1"]), "::ffff:10.0.0.1", "explicit trust is an exact address match");
  assert.equal(resolveClientIp({ socket: {}, headers: {} }), "unknown");
});

test("resolveClientIp: an untrusted peer's X-Forwarded-For header is never honored", () => {
  const req = {
    socket: { remoteAddress: "203.0.113.9" },
    headers: { "x-forwarded-for": "9.9.9.9" },
  };
  assert.equal(resolveClientIp(req, ["10.0.0.1"]), "203.0.113.9");
});

test("resolveClientIp: a trusted peer's X-Forwarded-For header is honored (first hop)", () => {
  const req = {
    socket: { remoteAddress: "10.0.0.1" },
    headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1" },
  };
  assert.equal(resolveClientIp(req, ["10.0.0.1"]), "9.9.9.9");
});

test("resolveClientIp: a trusted peer with no forwarded-for header falls back to the socket peer address", () => {
  const req = {
    socket: { remoteAddress: "10.0.0.1" },
    headers: {},
  };
  assert.equal(resolveClientIp(req, ["10.0.0.1"]), "10.0.0.1");
});

/**
 * @file FEAT-013 Phase 2 (ADR-PIPE-013 Decision §2-3, ADR-030 OQ-8) — the
 * three new magic-link rate-limit profiles. Boundary behavior only
 * (Nth request denied, window reset); the profiles are plain
 * `RateLimitProfile` data constants, so `createRateLimiter` itself (already
 * covered above) does all the real work.
 */

test("T010: MAGIC_LINK_PER_EMAIL — the 6th request within the window for the same email is denied with retryAfterSeconds", async () => {
  assert.deepEqual(MAGIC_LINK_PER_EMAIL, { max: 5, windowSeconds: 3600, burst: 0 });
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: MAGIC_LINK_PER_EMAIL, clock });

  for (let i = 0; i < 5; i++) {
    assert.equal((await limiter.check({ key: "jane@example.com" })).allowed, true, `request ${i + 1} should pass`);
  }

  const sixth = await limiter.check({ key: "jane@example.com" });
  assert.equal(sixth.allowed, false);
  if (sixth.allowed) throw new Error("unreachable");
  assert.ok(Number.isInteger(sixth.retryAfterSeconds));
  assert.ok(sixth.retryAfterSeconds > 0);
});

test("T010: MAGIC_LINK_PER_EMAIL — the window resets correctly", async () => {
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: MAGIC_LINK_PER_EMAIL, clock });

  for (let i = 0; i < MAGIC_LINK_PER_EMAIL.max; i++) {
    assert.equal((await limiter.check({ key: "jane@example.com" })).allowed, true);
  }
  assert.equal((await limiter.check({ key: "jane@example.com" })).allowed, false);

  advanceMs(3_600_000 - 1);
  assert.equal((await limiter.check({ key: "jane@example.com" })).allowed, false);

  advanceMs(1);
  assert.equal((await limiter.check({ key: "jane@example.com" })).allowed, true);
});

test("T011: MAGIC_LINK_PER_IP — the 21st request within the window for the same IP is denied", async () => {
  assert.deepEqual(MAGIC_LINK_PER_IP, { max: 20, windowSeconds: 3600, burst: 0 });
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: MAGIC_LINK_PER_IP, clock });

  for (let i = 0; i < 20; i++) {
    assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true, `request ${i + 1} should pass`);
  }

  const twentyFirst = await limiter.check({ key: "203.0.113.9" });
  assert.equal(twentyFirst.allowed, false);
  advanceMs(3_600_000 - 1);
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, false);
  advanceMs(1);
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true);
});

test("T012: MAGIC_LINK_COMPLETE_ATTEMPT — the 26th attempt within 60s from one IP is denied", async () => {
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: MAGIC_LINK_COMPLETE_ATTEMPT, clock });

  const effectiveMax = MAGIC_LINK_COMPLETE_ATTEMPT.max + MAGIC_LINK_COMPLETE_ATTEMPT.burst;
  assert.equal(effectiveMax, 25, "sanity: max+burst should be 25 so the 26th attempt is the first denial");

  for (let i = 0; i < effectiveMax; i++) {
    assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true, `attempt ${i + 1} should pass`);
  }

  const twentySixth = await limiter.check({ key: "203.0.113.9" });
  assert.equal(twentySixth.allowed, false);
});

/**
 * @file SPEC-046 REQ-7 — `SITE_ASSISTANT_PER_IP`, the public site assistant's own profile. Boundary
 * behavior only, same shape as the `MAGIC_LINK_PER_IP`/`MAGIC_LINK_PER_EMAIL` coverage above:
 * `createRateLimiter` already does all the real work, so these tests exist to pin the profile's own
 * numbers (10 / 5 minutes / IP) rather than re-prove the algorithm.
 */

test("SPEC-046 REQ-7: SITE_ASSISTANT_PER_IP — the 11th request within the window for the same IP is denied with retryAfterSeconds", async () => {
  assert.deepEqual(SITE_ASSISTANT_PER_IP, { max: 10, windowSeconds: 300, burst: 0 });
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: SITE_ASSISTANT_PER_IP, clock });

  for (let i = 0; i < 10; i++) {
    assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true, `request ${i + 1} should pass`);
  }

  const eleventh = await limiter.check({ key: "203.0.113.9" });
  assert.equal(eleventh.allowed, false);
  if (eleventh.allowed) throw new Error("unreachable");
  assert.ok(Number.isInteger(eleventh.retryAfterSeconds));
  assert.ok(eleventh.retryAfterSeconds > 0);
  assert.ok(eleventh.retryAfterSeconds <= SITE_ASSISTANT_PER_IP.windowSeconds);
});

test("SPEC-046 REQ-7: SITE_ASSISTANT_PER_IP — the 5-minute window resets correctly", async () => {
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: SITE_ASSISTANT_PER_IP, clock });

  for (let i = 0; i < SITE_ASSISTANT_PER_IP.max; i++) {
    assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true);
  }
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, false);

  advanceMs(300_000 - 1);
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, false);

  advanceMs(1);
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true);
});

test("SPEC-046 REQ-7: SITE_ASSISTANT_PER_IP — different IPs have independent counters", async () => {
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: SITE_ASSISTANT_PER_IP, clock });

  for (let i = 0; i < SITE_ASSISTANT_PER_IP.max; i++) {
    assert.equal((await limiter.check({ key: "1.1.1.1" })).allowed, true);
  }
  assert.equal((await limiter.check({ key: "1.1.1.1" })).allowed, false);
  assert.equal((await limiter.check({ key: "2.2.2.2" })).allowed, true, "a different key starts with a fresh window");
});

/**
 * @file SPEC-046 REQ-8 — bounding the map. The property under test is eviction actually removing
 * stale entries, not merely "the limiter still works" (that would pass even if eviction were a
 * no-op) — so every assertion here is on `.size()`, the count of distinct keys currently tracked.
 */

test("SPEC-046 REQ-8: expired windows are evicted once the sweep interval elapses, shrinking the store", async () => {
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: SITE_ASSISTANT_PER_IP, clock });
  if (!limiter.size) throw new Error("expected the real createRateLimiter() to implement size()");

  // 50 distinct attacker-controlled IPs, all seen inside the same window.
  for (let i = 0; i < 50; i++) {
    await limiter.check({ key: `203.0.113.${i}` });
  }
  assert.equal(await limiter.size({}), 50, "every distinct key seen so far is tracked");

  advanceMs(150_000);
  for (let i = 0; i < 10; i++) assert.equal((await limiter.check({ key: "active" })).allowed, true);
  assert.equal((await limiter.check({ key: "active" })).allowed, false);
  assert.equal(await limiter.size({}), 51);

  // Advance past the window boundary. Eviction is sweep-on-write (amortized, not a background
  // timer — see `createRateLimiter`'s doc), so nothing is swept until the next `check()` call.
  advanceMs(150_000);
  assert.equal(await limiter.size({}), 51, "no sweep has run yet — no check() call has happened since the advance");

  await limiter.check({ key: "203.0.113.new" });

  // The 50 stale entries are gone; the newer exhausted key and the sweep trigger survive.
  assert.equal(await limiter.size({}), 2, "the sweep evicted only entries whose windows had fully expired");
  assert.deepEqual((await limiter.check({ key: "active" })), { allowed: false, retryAfterSeconds: 150 });
});

test("SPEC-046 REQ-8: eviction does not change the outcome for a key whose own window just expired", async () => {
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: SITE_ASSISTANT_PER_IP, clock });

  for (let i = 0; i < SITE_ASSISTANT_PER_IP.max; i++) {
    assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true);
  }
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, false, "exhausted before the sweep boundary");

  // Past the sweep interval: this call both triggers the sweep (evicting "203.0.113.9"'s now-stale
  // entry) AND is itself the request for that same key — the eviction must not double-count or
  // otherwise change what the caller experiences versus the pre-eviction behavior asserted in the
  // "window resets correctly" test above.
  advanceMs(SITE_ASSISTANT_PER_IP.windowSeconds * 1000);
  assert.equal((await limiter.check({ key: "203.0.113.9" })).allowed, true, "a fresh window starts exactly as before eviction existed");
});

// L11 Stryker: the four newer profiles' values survived mutation — every profile is pinned by
// value so loosening a security limit is a deliberate edit here too.
test("every rate-limit profile is pinned by value", () => {
  assert.deepEqual({ LOGIN_STRICT, MAGIC_LINK_PER_EMAIL, MAGIC_LINK_PER_IP, MAGIC_LINK_COMPLETE_ATTEMPT, SITE_ASSISTANT_PER_IP,
    OUTBOUND_CALL_PER_IP, EXTERNAL_MCP_OAUTH_PER_IP, EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP, ADMIN_SURFACE_FILES_PER_IP }, {
    LOGIN_STRICT: { windowSeconds: 60, max: 10, burst: 0 },
    MAGIC_LINK_PER_EMAIL: { windowSeconds: 3600, max: 5, burst: 0 },
    MAGIC_LINK_PER_IP: { windowSeconds: 3600, max: 20, burst: 0 },
    MAGIC_LINK_COMPLETE_ATTEMPT: { windowSeconds: 60, max: 20, burst: 5 },
    SITE_ASSISTANT_PER_IP: { windowSeconds: 300, max: 10, burst: 0 },
    OUTBOUND_CALL_PER_IP: { windowSeconds: 60, max: 10, burst: 2 },
    EXTERNAL_MCP_OAUTH_PER_IP: { windowSeconds: 60, max: 40, burst: 10 },
    EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP: { windowSeconds: 60, max: 20, burst: 5 },
    ADMIN_SURFACE_FILES_PER_IP: { windowSeconds: 60, max: 240, burst: 60 },
  });
});

for (const [name, profile] of [["OUTBOUND_CALL_PER_IP", OUTBOUND_CALL_PER_IP], ["EXTERNAL_MCP_OAUTH_PER_IP", EXTERNAL_MCP_OAUTH_PER_IP],
  ["EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP", EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP], ["ADMIN_SURFACE_FILES_PER_IP", ADMIN_SURFACE_FILES_PER_IP]] as const) {
  test(`${name}: max+burst requests pass and the next one is refused`, async () => {
    const { clock } = fakeClock("2026-10-25T00:00:00.000Z");
    const limiter = createRateLimiter({ profile, clock });
    for (let i = 0; i < profile.max + profile.burst; i++) assert.equal((await limiter.check({ key: "ip-1" })).allowed, true, `request ${i + 1}`);
    const refused = await limiter.check({ key: "ip-1" });
    assert.equal(refused.allowed, false);
    assert.equal((await limiter.check({ key: "ip-2" })).allowed, true, "another IP has its own budget");
  });
}

test("createRateLimiter: a live max changes the budget without resetting the injected store", async () => {
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const store = createMemoryCounterStore({});
  const calls: unknown[] = [];
  let max = 1;
  const limiter = createRateLimiter({ profile: { windowSeconds: 60, max: 9, burst: 1 }, clock }, {
    store,
    getMax: (required, optional) => { calls.push([required, optional]); return max; },
  });

  assert.deepEqual(await limiter.check({ key: "principal" }), { allowed: true });
  assert.deepEqual(await limiter.check({ key: "principal" }), { allowed: true });
  assert.deepEqual(await limiter.check({ key: "principal" }), { allowed: false, retryAfterSeconds: 60 });
  max = 2;
  assert.deepEqual(await limiter.check({ key: "principal" }), { allowed: true });
  assert.deepEqual(await limiter.check({ key: "principal" }), { allowed: false, retryAfterSeconds: 60 });
  max = 0;
  assert.deepEqual(await limiter.check({ key: "principal" }), { allowed: false, retryAfterSeconds: 60 });
  assert.deepEqual(await store.get({ key: "principal" }), { windowStartMs: 1767225600000, count: 3 });
  assert.deepEqual(calls, [
    [{ key: "principal" }, {}], [{ key: "principal" }, {}], [{ key: "principal" }, {}],
    [{ key: "principal" }, {}], [{ key: "principal" }, {}], [{ key: "principal" }, {}],
  ]);
});

for (const mode of ["throw Error", "throw string", "reject promise"] as const) {
  test(`createRateLimiter: a max resolver that can ${mode} fails closed and permits recovery`, async () => {
    const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
    const store = createMemoryCounterStore({});
    const failure = mode === "throw string" ? "budget unavailable" : new Error("budget unavailable");
    const calls: unknown[] = [];
    let failing = true;
    const limiter = createRateLimiter({ profile: { windowSeconds: 60, max: 9, burst: 0 }, clock }, {
      store,
      getMax: (required, optional) => {
        calls.push([required, optional]);
        if (!failing) return Promise.resolve(1);
        if (mode === "reject promise") return Promise.reject(failure);
        throw failure;
      },
    });

    await assert.rejects(limiter.check({ key: "client" }), error => error === failure);
    assert.equal(await store.size({}), 0, "a resolver failure must not consume or authorize an attempt");
    failing = false;
    assert.deepEqual(await limiter.check({ key: "client" }), { allowed: true });
    assert.deepEqual(await limiter.check({ key: "client" }), { allowed: false, retryAfterSeconds: 60 });
    assert.deepEqual(await store.get({ key: "client" }), { windowStartMs: 1767225600000, count: 1 });
    assert.deepEqual(calls, [[{ key: "client" }, {}], [{ key: "client" }, {}], [{ key: "client" }, {}]]);
  });
}

test("createRateLimiter: default stores isolate the same client across limiter instances", async () => {
  const { clock } = fakeClock("2026-01-01T00:00:00.000Z");
  const profile = { windowSeconds: 60, max: 1, burst: 0 };
  const first = createRateLimiter({ profile, clock });
  const second = createRateLimiter({ profile, clock }, {});
  assert.deepEqual(await first.check({ key: "same-client" }), { allowed: true });
  assert.deepEqual(await first.check({ key: "same-client" }), { allowed: false, retryAfterSeconds: 60 });
  assert.deepEqual(await second.check({ key: "same-client" }), { allowed: true });
  assert.deepEqual(await second.check({ key: "same-client" }), { allowed: false, retryAfterSeconds: 60 });
});

test("ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL: the 61st event is denied without spending another principal's budget", async () => {
  assert.deepEqual(ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL, { windowSeconds: 60, max: 60, burst: 0 });
  const { clock, advanceMs } = fakeClock("2026-01-01T00:00:00.000Z");
  const limiter = createRateLimiter({ profile: ADMIN_BROWSER_TELEMETRY_PER_PRINCIPAL, clock });
  for (let i = 0; i < 60; i++) assert.deepEqual(await limiter.check({ key: "owner" }), { allowed: true });
  assert.deepEqual(await limiter.check({ key: "owner" }), { allowed: false, retryAfterSeconds: 60 });
  assert.deepEqual(await limiter.check({ key: "editor" }), { allowed: true });
  advanceMs(59_999);
  assert.deepEqual(await limiter.check({ key: "owner" }), { allowed: false, retryAfterSeconds: 1 });
  advanceMs(1);
  assert.deepEqual(await limiter.check({ key: "owner" }), { allowed: true });
});

test("resolveClientIp: empty forwarded hops use Express's address and empty Express addresses use the socket peer", () => {
  for (const forwarded of ["", "   ", ", 198.51.100.7"]) {
    assert.equal(resolveClientIp({
      ip: "203.0.113.19", socket: { remoteAddress: "10.0.0.1" }, headers: { "x-forwarded-for": forwarded },
    }, ["10.0.0.1"]), "203.0.113.19");
    assert.equal(resolveClientIp({
      ip: "", socket: { remoteAddress: "10.0.0.1" }, headers: { "x-forwarded-for": forwarded },
    }, ["10.0.0.1"]), "10.0.0.1");
  }
});
