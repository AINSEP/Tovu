import type { ToolRegistration } from '@jini-ai/core';
import { TOOL_APPROVAL_POLICY, EXTENSION_TOOL_APPROVAL_POLICY } from '../contracts/headless/index.js';
import type { ToolApprovalClass } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";
import { nativeToolMetadata, type HostToolApprovalPolicy as ToolApprovalPolicy } from "../contracts/core/tool-metadata/index.js";

/** Owner rule (2026-09-24, restated 2026-10-08 after a site import asked once per page): no
 * per-item confirmation for anything the owner can undo. Permanent deletes, overwrites of current
 * data, secret replacement, permission escalation and actions that leave this site still ask when
 * the registration's policy calls for a card. Spending money, posting, sending and deleting require approval.
 * A call that spends money is classed 'publish'. */
const DIRECT_APPROVAL_CLASSES: ReadonlySet<string> = new Set<ToolApprovalClass>(['read', 'edit', 'trash']);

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

/** Gives a tool the fields this site declares for it, also when its package already ships metadata.
 * Jini's `withToolMetadata` only fills fields the package left out; here this site's own approval,
 * title and summary win over the package's, field by field. A field only the package has stays. @complexity O(1) per registration. */
export function withDeclaredToolMetadata({ registration }: { registration: ToolRegistration }, _optional = {}): ToolRegistration {
  const { descriptor } = registration;
  if (!Object.hasOwn(nativeToolMetadata.byId, descriptor.id)) return registration;
  return { ...registration, descriptor: { ...descriptor, metadata: { ...descriptor.metadata, ...nativeToolMetadata.byId[descriptor.id] } } };
}

function findToolApprovalPolicy({ registration }: { registration: ToolRegistration }, _optional = {}): ToolApprovalPolicy | undefined {
  return registration.descriptor.metadata?.approval as ToolApprovalPolicy | undefined
    ?? (Object.hasOwn(TOOL_APPROVAL_POLICY, registration.descriptor.id) ? TOOL_APPROVAL_POLICY[registration.descriptor.id] : undefined);
}

export function toolApprovalPolicyFor({ registration }: { registration: ToolRegistration }, _optional = {}): ToolApprovalPolicy {
  const policy = findToolApprovalPolicy({ registration });
  if (!policy) throw new Error(`${registration.descriptor.id} has no approval classification`);
  return policy;
}

/** Tools supplied by a dependency (a newer Jini) can arrive before this table classifies them; one
 * missing line once stopped the whole assistant (BUG-1, 2026-12-10). Only deletes can be told
 * from a descriptor. So an unclassified tool gets the default: it runs without asking, unless its
 * descriptor declares it deletes stored data, which asks as a delete. @complexity O(n). */
export function withDefaultApprovalForUnclassified(
  { registrations }: { registrations: readonly ToolRegistration[] },
  { report = console.info }: { report?: (message: string) => void } = {},
): ToolRegistration[] {
  return registrations.map(registration => {
    if (findToolApprovalPolicy({ registration })) return registration;
    const deletes = registration.descriptor.sideEffects === 'deletes-durable-state';
    const approval: ToolApprovalPolicy = deletes ? { class: 'delete', confirmation: 'policy' } : { class: 'edit', confirmation: 'direct' };
    report(`${registration.descriptor.id} has no approval classification, so it uses the default: ${deletes ? 'it asks first because it deletes data' : 'it runs without asking'}.`);
    return { ...registration, descriptor: { ...registration.descriptor, metadata: { ...registration.descriptor.metadata, approval } } };
  });
}
