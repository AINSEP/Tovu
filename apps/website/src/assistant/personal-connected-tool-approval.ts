import { defaultFederationMessages, writeShapedInputNames } from "@jini-ai/mcp/federation";
import { createAgentPermissionApprovals, createFederatedCallConfirmer, type AgentPermissionApprovalsRequired, type FederatedConfirmationContext } from "@jini-ai/mcp/federation/approvals";
import type { PersonalToolCall, PersonalToolDecision } from "@jini-ai/core";
import { additionalConnectedToolApproval } from "./connected-tool-approval.js";

function additionalApproval(call: PersonalToolCall) {
  const browser = call.browserAction;
  return additionalConnectedToolApproval({
    toolName: call.toolName, args: call.input, annotations: call.annotations, connectedTool: true,
    effect: browser?.readOnly ? "read" : undefined,
    ...(browser || call.browserOrigin !== undefined ? { browser: browser ?? {} } : { priorUnknownApproval: "executor-depth" }),
  });
}

/** The site and desktop use the same policy and the existing confirmation channel for CLI calls. */
export function createSiteAgentPermissionApprovals<Context extends FederatedConfirmationContext, Exchanges>(
  required: AgentPermissionApprovalsRequired<Context, Exchanges>,
  _options = {},
) {
  const approvals = createAgentPermissionApprovals(required);
  const base = approvals.personalToolApproval;
  const confirm = createFederatedCallConfirmer({
    ...required, messages: defaultFederationMessages, fingerprintDomain: "jini-agent-permissions", errorCode: "AGENT_PERMISSION",
  });
  return {
    ...approvals,
    personalToolApproval: {
      ...base,
      async approve(call, context): Promise<PersonalToolDecision> {
        const risk = additionalApproval(call);
        if (!risk) return base.approve(call, context);
        if (!call.browserAction && call.browserOrigin === undefined && context.preapproved?.()) return { approved: true };
        const { serverName, toolName, input, browserOrigin } = call;
        const outcome = await confirm({
          context: await required.contextFor({ runId: context.turnId, signal: context.signal }),
          request: {
            toolId: `mcp__${serverName}__${toolName}`, remoteName: toolName, connectionId: `personal:${serverName}`,
            connectionLabel: browserOrigin ? `${serverName} (${browserOrigin})` : serverName,
            arguments: input, declaredAnnotations: call.annotations, origin: undefined,
            destructive: risk.confirmation === "confirm-destructive",
            description: call.description ?? "", inputSchema: call.inputSchema ?? {},
            writeShapedInputs: writeShapedInputNames({ args: input }),
          },
        });
        return outcome.confirmed ? { approved: true } : { approved: false, reason: "Refused: the call was not approved." };
      },
      async approveUnattended(call): Promise<PersonalToolDecision> {
        if (additionalApproval(call) || !base.approveUnattended) {
          return { approved: false, reason: "Nobody is watching this run. Use this tool from a chat where someone can approve the action." };
        }
        return base.approveUnattended(call);
      },
    },
  } satisfies typeof approvals;
}
