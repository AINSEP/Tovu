import type { ToolRegistration } from '@jini-ai/core';
import { TOOL_APPROVAL_POLICY, EXTENSION_TOOL_APPROVAL_POLICY } from '../contracts/headless/index.js';
import type { ToolApprovalClass } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";
import type { HostToolApprovalPolicy as ToolApprovalPolicy } from "../contracts/core/tool-metadata/index.js";

/** owner decision 2026-11-30: only permanent deletes require confirmation.
 * Classification and authorization remain mandatory for every catalog operation. */
const DIRECT_APPROVAL_CLASSES: ReadonlySet<string> = new Set<ToolApprovalClass>([
  'read', 'edit', 'trash', 'restore-over-existing', 'publish', 'replace-secret', 'escalation',
]);

/** Whether an action of this class must wait for a human click. Fails closed: a class this table
 * does not know asks. @complexity O(1). */
export function approvalClassAsks({ class: actionClass }: { class: string }, _optional = {}): boolean {
  return !DIRECT_APPROVAL_CLASSES.has(actionClass);
}

export function withExtensionApprovalPolicy(
  { registration, family }: { registration: ToolRegistration; family: keyof typeof EXTENSION_TOOL_APPROVAL_POLICY }, _optional = {},
): ToolRegistration {
  if (!Object.hasOwn(EXTENSION_TOOL_APPROVAL_POLICY, family)) throw new Error(`${registration.descriptor.id} has no approval classification`);
  return { ...registration, descriptor: { ...registration.descriptor, metadata: { ...registration.descriptor.metadata, approval: EXTENSION_TOOL_APPROVAL_POLICY[family] } } };
}

export function toolApprovalPolicyFor({ registration }: { registration: ToolRegistration }, _optional = {}): ToolApprovalPolicy {
  const policy = registration.descriptor.metadata?.approval as ToolApprovalPolicy | undefined
    ?? (Object.hasOwn(TOOL_APPROVAL_POLICY, registration.descriptor.id) ? TOOL_APPROVAL_POLICY[registration.descriptor.id] : undefined);
  if (!policy) throw new Error(`${registration.descriptor.id} has no approval classification`);
  return policy;
}
