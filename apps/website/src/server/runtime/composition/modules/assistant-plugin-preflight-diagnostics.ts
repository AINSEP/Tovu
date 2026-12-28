import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

export async function reportAutomaticPreflightFailure({ reporter, error, runId, emit }: {
  reporter: Pick<ErrorReporter, "record">; error: unknown; runId: string;
  emit: (payload: Record<string, unknown>) => void | Promise<void>;
}, _optional = {}): Promise<void> {
  const { errorId } = reporter.record({ error, operation: "assistant.plugin-preflight", step: "Prepare automatic plugin guidance" }, { attributes: { runId } });
  try {
    await emit({ type: "status", label: `Automatic plugin guidance was skipped. Reference ${errorId}.`, errorId });
  } catch (deliveryError) {
    // This optional notice can race disconnect. The recorded fault and pinned prefix already survive.
    console.debug("Could not send the plugin guidance notice", describeErrorForLog({ err: deliveryError }));
  }
}
