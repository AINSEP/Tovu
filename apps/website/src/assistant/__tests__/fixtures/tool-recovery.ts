/** Test-only bindings for focused daemon decorators; live host wiring stays covered by stack tests. */
import type { ToolExecutor } from "@jini-ai/daemon";
import type { ToolRegistry } from "@jini-ai/core";
import { redactUserText } from "@jini-ai/chat/core";
import { buildFormSurface, type SurfaceField } from "@jini-ai/ui/mcp-ui/surfaces";
import type { UIResource, UIResourceUri } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { SURFACE_DISMISSED_PARAM, SURFACE_EXCHANGE_ID_PARAM, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { withToolFailureRecovery as withDaemonRecovery, withRedactedToolFailures as withDaemonRedaction,
  describeDelegatedInternalError as describeDaemonError,
  type RedactedToolFailuresDeps as DaemonFailureDeps, type ToolFailureReporter,
  type DelegatedInternalErrorContext, type DelegatedToolErrorDisclosureResult } from "@jini-ai/daemon/tool-recovery";
import { assertCredentialFreeField } from "../../../contracts/core/credential-token.js";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { readOnlyRemedyRefusalMessage, tovuReadOnlyToolMessages } from "../../read-only-tool-constraint.js";
import { TOOL_FAILURE_RECOVERY_TOOL_ID, mintToolErrorId, type RedactedToolFailuresDeps } from "../../tool-recovery-preset.js";

function recoverySurfaceUri({ exchangeId }: { exchangeId: string }, _options = {}): UIResourceUri {
  return `ui://tovu/tool-failure-recovery/${exchangeId}` as UIResourceUri;
}

function buildRecoveryFormResource(input: { exchangeId: string; hint: string; remedyToolId: string; askFor?: { key: string; prompt: string } }, _optional = {}): UIResource {
  const { exchangeId, hint, remedyToolId, askFor } = input;
  const fields: SurfaceField[] = askFor ? [{ kind: "string", name: askFor.key, label: askFor.prompt, required: true }] : [];

  return buildFormSurface({
    uri: recoverySurfaceUri({ exchangeId: exchangeId }),
    title: "A tool call failed — try the suggested fix?",
    description: hint,
    details: [{ label: "Suggested fix", value: remedyToolId }],
    submitLabel: askFor ? "Save and retry" : "Retry",
    toolName: TOOL_FAILURE_RECOVERY_TOOL_ID,
    baseParams: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId },
    fields,
    cancel: {
      label: "Skip",
      toolName: TOOL_FAILURE_RECOVERY_TOOL_ID,
      params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, [SURFACE_DISMISSED_PARAM]: true },
    },
    app: { appName: "tovu-tool-failure-recovery", appVersion: "1" },
    preferredFrameSize: ["100%", askFor ? "340px" : "260px"],
  });
}


function failurePorts(options: RedactedToolFailuresDeps, _optional = {}): DaemonFailureDeps {
  return { redactSecretShapes, mintErrorId: options.mintErrorId ?? (() => mintToolErrorId({}, {})) };
}
const recoveryPorts = {
  recoveryToolId: TOOL_FAILURE_RECOVERY_TOOL_ID,
  containsSecret: ({ text }: { text: string }) => redactUserText({ text }).secretRedacted,
  assertCredentialFreeField, readOnlyMessages: tovuReadOnlyToolMessages,
  formatReadOnlyRemedyRefusal: ({ refusal }: { refusal: string }) => readOnlyRemedyRefusalMessage({ refusal: refusal }),
  buildRecoveryForm: buildRecoveryFormResource,
};
export function withToolFailureRecovery(required: { inner: ToolExecutor; surfaceExchanges: SurfaceExchangeStore; registry: Pick<ToolRegistry, "list"> }, optional = {}): ToolExecutor {
  return withDaemonRecovery({ ...required, ...recoveryPorts }, optional);
}
/** Standalone redact-and-stamp adapter: no reporter, so it never records on its own. */
export function withRedactedToolFailures(required: { inner: ToolExecutor }, options: RedactedToolFailuresDeps = {}): ToolExecutor {
  return withDaemonRedaction({ ...required, ...failurePorts(options) }, {});
}
/** Same reporter as the site's tool stack, so a failure the stack already recorded is not recorded
 * again: daemon reuses a stamped id or dedupes the thrown object inside that one reporter. */
export function describeDelegatedInternalError({ context, reporter }: { context: DelegatedInternalErrorContext; reporter: ToolFailureReporter }, _optional: Record<string, never> = {}): DelegatedToolErrorDisclosureResult {
  return describeDaemonError({ context, reporter, redactSecretShapes }, {});
}
