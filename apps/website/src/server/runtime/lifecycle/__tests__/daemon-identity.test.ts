import assert from "node:assert/strict";
import test from "node:test";

import { buildDaemonSpawnArgs, restartAssistantDaemon } from "../daemon-supervisor.js";

test("buildDaemonSpawnArgs appends a --workspace token naming the daemon's own workspace", () => {
  const args = buildDaemonSpawnArgs({ daemonPath: "/repo/agent-daemon-server.ts", workspaceId: "workspace-7" });
  assert.deepEqual(args, ["--optimize-for-size", "/repo/agent-daemon-server.ts", "--workspace", "workspace-7"]);
});

test("restartAssistantDaemon() refuses with a named reason when no daemon was started this process boot", () => {
  assert.deepEqual(restartAssistantDaemon(), { ok: false, reason: "the assistant daemon was never started this process boot" });
});
