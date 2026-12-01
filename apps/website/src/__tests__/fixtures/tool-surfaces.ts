import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";

/** Fresh exchanges for direct builder tests; composition supplies the shared runtime store. */
export function testToolSurfaces(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  return { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}),
    clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) };
}
