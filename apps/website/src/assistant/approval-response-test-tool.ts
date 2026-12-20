import { ToolInputError, requireInputRecord, type ToolRegistration, type ToolRegistry } from "@jini-ai/core";
import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";

export const APPROVAL_RESPONSE_TEST_TOOL_ID = "approval_respond";

/** Register the test responder on the same exchange store that owns the waiting card. */
export function registerApprovalResponseTestTool(
  { registry, surfaceExchanges }: { registry: ToolRegistry; surfaceExchanges: SurfaceExchangeStore },
  { setting = process.env.TOVU_TEST_AGENT_APPROVAL_RESPONSE, toolId: responderId = APPROVAL_RESPONSE_TEST_TOOL_ID }: { setting?: string; toolId?: string } = {},
): void {
  if (setting !== "1") return;
  registry.register({
    descriptor: {
      id: responderId,
      // The responder only delivers the answer. The parked call owns the actual write.
      readOnly: true,
      description: "Answer a pending test approval card by tool ID and exchange ID.",
      inputExample: { toolId: "example_post", exchangeId: "example-exchange", decision: "confirm" },
      inputSchema: {
        type: "object",
        required: ["toolId", "exchangeId", "decision"],
        additionalProperties: false,
        properties: {
          toolId: { type: "string" },
          exchangeId: { type: "string" },
          decision: { type: "string", enum: ["confirm", "cancel"] },
        },
      },
    },
    policy: { authorize: () => "allow" },
    handler: async ({ input, principal }) => {
      const { toolId, exchangeId, decision } = requireInputRecord({ input });
      if (typeof toolId !== "string" || typeof exchangeId !== "string" || (decision !== "confirm" && decision !== "cancel")) {
        throw new ToolInputError({ message: "Supply a tool ID, exchange ID and confirm or cancel decision." });
      }
      return surfaceExchanges.deliver({ exchangeId, principalId: principal.id, params: { decision } }, { toolId });
    },
  } satisfies ToolRegistration);
}
