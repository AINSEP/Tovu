import type { FederatedPolicyConfirmationRequest } from "./registrations.js";
import { defaultFederationMessages, type FederationMessages } from "@jini-ai/mcp/federation";
import type { FederatedMcpPresetRegistry } from "@jini-ai/mcp/federation";
import { DESKTOP_MCP_ID, type DesktopMcpRuntime } from "../desktop-mcp-runtime.js";
import { EXTERNAL_MCP_SCREEN } from "#src/contracts/core/external-mcp-screen";

/** Register only the spawning main's runtime endpoint; no stored row or launch rewrite.
 * Resolution is live so a late successful bind is available on the next admission pass.
 * @complexity O(1), no I/O. */
export function registerDesktopMcpPreset({ registry, runtime }: { registry: FederatedMcpPresetRegistry; runtime: DesktopMcpRuntime }, _options = {}): void {
  registry.register({ preset: { presetId: DESKTOP_MCP_ID, resolve: () => runtime.connection({}, {}) } });
}

/**
 * @file Host-owned federation identity and operator-facing messages. Ordered per-host preset
 * registration, replacement and null/throw resolution contracts live in
 * `Jini packages/mcp/src/federation/presets.ts`: vendors register there so bootstrap never imports them by name.
 */

/** The desktop/website wire identity stays host-owned; the transport advertises no capabilities. */
export const TOVU_MCP_CLIENT_INFO = { name: "tovu-assistant", version: "0.1.0" } as const;

/** Persisted approval hash domain: keep these bytes stable for existing stored grants. */
export const TOVU_MCP_APPROVAL_FINGERPRINT_DOMAIN = "g3-approval-v2";

function spendWarning({ remoteName, connectionLabel }: FederatedPolicyConfirmationRequest): string {
  const cost = remoteName === "confirm_billing_purchase"
    ? `charges the payment card saved in your ${connectionLabel} account` : `spends credits from your ${connectionLabel} account`;
  return `This action ${cost}. Approval applies to this call only.`;
}

// Mandatory per-call approval also sets destructive for actions that do not delete data.
function actionWarning(request: FederatedPolicyConfirmationRequest): string | undefined {
  if (request.approvalClass === "spend") return spendWarning(request);
  const action = request.approvalClass === "publish" ? "publishes, unpublishes or deploys content"
    : request.approvalClass === "trash" ? "moves data to Trash"
    : request.approvalClass === "restore-over-existing" ? "restores over existing data" : undefined;
  return action && `This action ${action} in ${request.connectionLabel}. Approval applies to this call only.`;
}

/** Tovu owns settings vocabulary and model-facing refusal copy; protocol behavior lives in Jini.
 * The two quoted field labels (Allowed tools, Allowed to make changes) are the literal labels
 * the settings screen renders. Naming them exactly is the value of this text: "authorize the
 * write" is advice nobody can act on, and the second list is the one operators do not know exists.
 * Routine default-deny is excluded from boot enumeration, but an attempted missing tool still
 * needs its specific refusal and remediation explained.
 */
export const tovuFederationMessages: FederationMessages = {
  ...defaultFederationMessages,
  refusalExplanations: {
    "not-in-operator-allowlist": `the administrator has not allowed this tool for this connection. Fix: in ${EXTERNAL_MCP_SCREEN}, add it to "Allowed tools", then restart the assistant.`,
    "remote-declares-not-read-only":
      "the server says this tool makes changes, and it is not in this connection's \"Allowed to make changes\" list. " +
      `Fix: in ${EXTERNAL_MCP_SCREEN}, add it to BOTH "Allowed tools" and "Allowed to make changes", then restart the assistant.`,
    "remote-declares-destructive":
      "the server marks this tool as destructive. Tovu does not enable destructive external tools at all, and there is no " +
      "setting that turns this one on. Fix: there is none — the administrator would have to use this server's own interface directly.",
    "missing-or-invalid-input-schema":
      "the server published no usable input schema for it, so there is no contract to give you and the arguments would be guesswork. " +
      "Fix: this is the external server's bug, not a Tovu setting — the administrator should report it to that vendor.",
    "invalid-remote-tool-name":
      "the server advertised it under a name Tovu will not register (it must be letters, digits, '.', '-' or '_', at most 64 characters). " +
      "Fix: this is the external server's bug, not a Tovu setting.",
    "duplicate-remote-tool-name":
      "the server advertised the same tool name twice, and Tovu refuses the repeat rather than letting a second definition overwrite the first. " +
      "Fix: this is the external server's bug, not a Tovu setting.",
  },
  unprintableName: "(a tool name this server sent that Tovu could not accept)",
  absentExplanation: 'the administrator allowed this tool, but the server does not offer a tool by that name — most likely a typo in "Allowed tools", or the server was started without the feature that provides it.',
  inertWriteGrantExplanation: 'the administrator put this tool in "Allowed to make changes" but not in "Allowed tools", so the grant does nothing at all. Fix: add the same name to "Allowed tools" too, then restart the assistant.',
  prefixHeading: "EXTERNAL TOOL AVAILABILITY — read this before telling anyone that a capability is missing or that you do not know why something failed.",
  prefixInstruction: "These external tools were withheld from your catalog when this assistant started. They are NOT in `search_tools`, `describe_tool` " +
    "cannot describe them, and calling them is impossible — their absence is a configuration decision that was already made, not a " +
    "missing feature and not a fault of yours. If a user asks for something one of these would do, say exactly which tool was withheld " +
    "and repeat the fix below verbatim. Never guess at, or invent, a different reason for the capability being unavailable. This list " +
    "is fixed for the lifetime of this assistant process: a setting changed now takes effect only after the assistant is restarted.",
  omittedRefusals: ({ omitted, total }) => `- …and ${omitted} more, for ${total} withheld in total. The administrator can see the complete list in ${EXTERNAL_MCP_SCREEN}.`,
  authenticationRefused: ({ method }) => `mcp-federation: the server refused '${method}' with 401 — its authorization has expired or been revoked, reconnect it in ${EXTERNAL_MCP_SCREEN}`,
  closedByHost: "closed by Tovu",
  nativeCollision: ({ toolId }) => `mcp-federation: federated tool id '${toolId}' collides with a natively-registered tool — an external server must never be able to shadow Tovu's own catalog`,
  confirmationWarning: ({ request }) => {
    const base = actionWarning(request) ?? (request.destructive
      ? `${request.connectionLabel} marks this tool as destructive: it can delete or overwrite data, and that may not be undoable.`
      : `This can change things in ${request.connectionLabel}.`);
    return request.writeShapedInputs.length
      ? `${base} Its protected action requires approval each time; input fields: ${request.writeShapedInputs.join(", ")}.` : base;
  },
  // Command basenames, including Windows suffixes, select the original installed-toolchain advice.
  launchUnavailable: ({ command, searchedDirs }) => {
    const name = command.replace(/\.(cmd|exe)$/i, "").split(/[\\/]/).pop();
    if (name === "uvx" || name === "uv") return 'This server needs "uvx" (from uv), which isn\'t installed on this computer. Tovu includes ' +
      "Node.js (node, npm, npx) but not uv. Install uv from https://docs.astral.sh/uv/ and restart Tovu.";
    if (name === "docker") return 'This server needs "docker", which isn\'t installed or isn\'t on this computer\'s standard ' +
      "paths. Install Docker Desktop, start it, then restart Tovu.";
    return `This server's command "${command}" wasn't found on this computer. Tovu searched: ${searchedDirs.join(", ")}.`;
  },
};
