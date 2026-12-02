import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import { resetAssistantDaemonConnectionForTests } from "../../../lifecycle/assistant-daemon-connection.js";
import { createRunDaemonOrigins } from "../run-daemon-origins.js";

beforeEach(() => { resetAssistantDaemonConnectionForTests(); });
afterEach(() => { resetAssistantDaemonConnectionForTests(); });

for (const { token, expected } of [
  { token: undefined, expected: "captured-before-replacement" },
  { token: "prior-record-token", expected: "prior-record-token" },
  { token: "", expected: "" },
]) {
  test(`a live prior origin uses ${token === undefined ? "the captured token" : JSON.stringify(token)} without mixing in the replacement capability`, async () => {
    const probes: { pid: number }[] = [];
    const origins = createRunDaemonOrigins({
      previous: Promise.resolve({ record: { url: "http://127.0.0.1:4100", pid: 812, token } }),
      initialToken: "captured-before-replacement",
    }, { isAlive: (required) => { probes.push(required); return true; } });

    assert.deepEqual(await origins.replayOrigin({ runId: "adopted", principalId: "owner" }), {
      url: "http://127.0.0.1:4100", token: expected, pid: 812,
    });
    assert.deepEqual(probes, [{ pid: 812 }]);
  });
}

test("the default process probe recognizes a prior daemon that is this live process", async () => {
  const origins = createRunDaemonOrigins({
    previous: Promise.resolve({ record: { url: "http://127.0.0.1:4100", pid: process.pid, token: "own-process-token" } }),
    initialToken: "different-fallback",
  });
  assert.deepEqual(await origins.origin(), { url: "http://127.0.0.1:4100", pid: process.pid, token: "own-process-token" });
});

test("a dead pinned process loses its retained endpoint and resolves the current host origin", async (t) => {
  const savedUrl = process.env.JINI_AGENT_DAEMON_URL;
  const savedToken = process.env.TOVU_AGENT_DAEMON_TOKEN;
  t.after(() => {
    if (savedUrl === undefined) delete process.env.JINI_AGENT_DAEMON_URL;
    else process.env.JINI_AGENT_DAEMON_URL = savedUrl;
    if (savedToken === undefined) delete process.env.TOVU_AGENT_DAEMON_TOKEN;
    else process.env.TOVU_AGENT_DAEMON_TOKEN = savedToken;
  });
  process.env.JINI_AGENT_DAEMON_URL = "http://127.0.0.1:4300";
  process.env.TOVU_AGENT_DAEMON_TOKEN = "replacement-token";
  let alive = true;
  const origins = createRunDaemonOrigins({
    previous: Promise.resolve({ record: { url: "http://127.0.0.1:4100", pid: 812, token: "prior-token" } }),
    initialToken: "unused-fallback",
  }, { isAlive: ({ pid }) => { assert.equal(pid, 812); return alive; } });
  const run = { runId: "pinned", principalId: "owner" };
  const address = await origins.replayOrigin(run);
  origins.retainLive({ run, address, status: 200 });
  assert.deepEqual(await origins.replayOrigin(run), { url: "http://127.0.0.1:4100", pid: 812, token: "prior-token" });

  alive = false;
  assert.deepEqual(await origins.replayOrigin(run), { url: "http://127.0.0.1:4300", token: "replacement-token" });
  assert.deepEqual(await origins.replayOrigin(run), { url: "http://127.0.0.1:4300", token: "replacement-token" });
});
