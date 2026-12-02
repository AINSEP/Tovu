import type { TestContext } from "node:test";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";

/** Deadline checks and timer callbacks must see the same elapsed time under parallel load. */
export function createTimedExchangeStore(
  { context }: { context: TestContext },
  optional: { idleTtlMs?: number; maxLifetimeMs?: number } = {},
) {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  return createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui",
  }, optional);
}
