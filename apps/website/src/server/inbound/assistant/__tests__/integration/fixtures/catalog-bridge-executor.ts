import assert from "node:assert/strict";
import { mock } from "node:test";
import type { createAgentExecutor } from "@jini-ai/daemon";

// Replace only the agent process. The daemon still starts the accepted site attempt and
// issues its real per-run bridge credential. Use the test IPC channel, never logs or disk.
const daemon = await import("@jini-ai/daemon");
mock.module("@jini-ai/daemon", { namedExports: {
  ...daemon,
  createAgentExecutor: (required: Parameters<typeof createAgentExecutor>[0], options: Parameters<typeof createAgentExecutor>[1]) => ({
    ...daemon.createAgentExecutor(required, options),
    async run({ runId }: { runId: string }) {
      const credential = await options?.mcpJsonInjection?.credential?.({ runId });
      assert.ok(credential, "the live catalog test needs the daemon's real bridge credential");
      assert.ok(process.send, "the live catalog test needs its private IPC channel");
      process.send({ runId, credential });
    },
  }),
} });
