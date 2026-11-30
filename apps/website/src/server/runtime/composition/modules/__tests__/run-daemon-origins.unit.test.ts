import assert from "node:assert/strict";
import test from "node:test";
import { createRunDaemonOrigins } from "../run-daemon-origins.js";

for (const token of [undefined, "registry-capability"]) {
  test(`a prior daemon uses ${token === undefined ? "the boot token fallback" : "its registry token"} until its process dies`, async () => {
    let alive = true;
    const probes: number[] = [];
    const origins = createRunDaemonOrigins({ initialToken: "boot-capability", previous: Promise.resolve({
      record: { url: "http://127.0.0.1:4100", pid: 711, ...(token === undefined ? {} : { token }) },
    }) }, { currentUrl: () => "http://127.0.0.1:4200", isAlive: ({ pid }) => { probes.push(pid); return alive; } });
    const run = { runId: "run-3", principalId: "owner-2" };
    const address = await origins.replayOrigin(run);
    assert.deepEqual(address, { url: "http://127.0.0.1:4100", pid: 711, token: token ?? "boot-capability" });
    origins.retainLive({ run, address, status: 200 });
    alive = false;
    assert.equal((await origins.replayOrigin(run)).url, "http://127.0.0.1:4200");
    assert.deepEqual(probes, [711, 711, 711]);
  });
}

for (const scenario of [
  { name: "a live answer", status: 200, aborted: false, pinned: true },
  { name: "an absent answer", status: null, aborted: false, pinned: false },
  { name: "a non-live HTTP status", status: 201, aborted: false, pinned: false },
  { name: "a live answer after abort", status: 200, aborted: true, pinned: false },
]) {
  test(`daemon retention accepts only fresh live proof: ${scenario.name}`, async () => {
    const origins = createRunDaemonOrigins({ initialToken: "boot-capability", previous: Promise.resolve({
      record: { url: "http://127.0.0.1:4100", pid: 711, token: "prior-capability" },
    }) }, { isAlive: ({ pid }) => pid === 711 });
    const run = { runId: "shared-run", principalId: "owner-2" };
    const replacement = { url: "http://127.0.0.1:4200", token: "replacement-capability" };
    const abort = new AbortController();
    if (scenario.aborted) abort.abort();
    origins.retainLive({ run, address: replacement, status: scenario.status }, { signal: abort.signal });
    assert.deepEqual(await origins.replayOrigin(run), scenario.pinned ? replacement : {
      url: "http://127.0.0.1:4100", pid: 711, token: "prior-capability",
    });
    assert.deepEqual(await origins.replayOrigin({ ...run, principalId: "other-owner" }), {
      url: "http://127.0.0.1:4100", pid: 711, token: "prior-capability",
    });
    origins.release(run);
    assert.deepEqual(await origins.replayOrigin(run), {
      url: "http://127.0.0.1:4100", pid: 711, token: "prior-capability",
    });
  });
}
