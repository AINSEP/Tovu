import { buildPublishContentImportHooks, type BuildPublishContentImportHooksInput } from "@jini-ai/cms/publish/content/gated-hooks";
import { endOnce, startOperation } from "@jini-ai/core/errors/reporter";
import type { ObservabilityPort, OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";

/** Tovu's assistant import binding; Jini retains the verified report and restore/apply lifecycle.
 * Only an admitted mutation is an import: planning, approval and gateway refusals stay outside it.
 * The tool executor owns incidents, so this adapter must preserve the original thrown value.
 * @complexity O(1) beyond the shared import hooks. */
export function buildSiteContentImportHooks<P>(
  required: BuildPublishContentImportHooksInput<P>,
  { observability }: { observability?: Pick<ObservabilityPort, "trackOperation"> } = {},
) {
  const hooks = buildPublishContentImportHooks(required);
  if (observability === undefined) return hooks;
  return { ...hooks, executeMutation: async (verified: Parameters<typeof hooks.executeMutation>[0]) => {
    const tracker = startOperation({ observability, name: "site.import" });
    let verdict: OperationTrackingOutcome = { outcome: "failed", failed: true };
    try {
      const result = await tracker.run(() => hooks.executeMutation(verified));
      // Abandoned imports may omit their apply report; the gateway-verified refusal still counts.
      verdict = { outcome: verified.details.refused || result.report?.refused ? "refused" : "completed", failed: false };
      return result;
    } finally {
      endOnce({ tracker, verdict });
    }
  } };
}
