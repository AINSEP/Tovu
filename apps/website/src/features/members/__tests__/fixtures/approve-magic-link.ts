import assert from "node:assert/strict";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";

/** Let model-facing and mail-service tests reach the same post-approval handler as a real operator. */
export function approvedMagicLinkFixture({ principalId }: { principalId: string }, _optional = {}) {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  return { approvalToolHandler, surfaces: { surfaceExchanges },
    async confirm(surface: unknown) {
      const card = surface as { payload: { resource: { resource: { text: string } } } };
      const exchangeId = card.payload.resource.resource.text.match(/__exchangeId"\s*:\s*"([^"]+)"/)?.[1];
      assert.ok(exchangeId, "the member approval contains its exchange id");
      surfaceExchanges.deliver({ exchangeId, principalId, params: { decision: "confirm" } }, { toolId: "members_request_magic_link" });
    },
  };
}
