import { nativeToolMetadata, type HostToolApprovalPolicy as ToolApprovalPolicy } from '../core/tool-metadata/index.js';
import type { ToolRegistration } from '@jini-ai/core';
import { EXECUTION_PROVIDER_KEYS_KEY, EXECUTION_PROVIDER_KEYS_NAMESPACE } from '@tovu/contracts/execution-provider-keys';
import { adminControlApproval } from './admin-page-control-handles.js';

/** The assistant owns classification; composition supplies it to feature registration builders. */
export type ApplyExtensionApprovalPolicy = (
  required: { registration: ToolRegistration; family: keyof typeof EXTENSION_TOOL_APPROVAL_POLICY },
  optional?: Record<string, never>,
) => ToolRegistration;

import { EXECUTION_NAMESPACE, BYOK_HARNESS_KEY } from "./assistant-execution-engine.js";
/** Owner-approved escalation settings; ordinary preferences and instructions run directly.
 * These runtime and provider coordinates share the settings writer’s execution checks. */
export const ASSISTANT_EXECUTION_APPROVAL_SETTINGS = [
  { namespace: EXECUTION_NAMESPACE, key: "localCli.permissionLevel", reason: "Changes the assistant's permission level" },
  { namespace: EXECUTION_NAMESPACE, key: "mode", reason: "Changes which execution service receives assistant requests" },
  { namespace: EXECUTION_NAMESPACE, key: "localCli.agentId", reason: "Changes the assistant runtime and its access to requests" },
  { namespace: EXECUTION_NAMESPACE, key: BYOK_HARNESS_KEY, reason: "Changes the engine used for API chat turns" },
  { namespace: EXECUTION_NAMESPACE, key: "byok.protocol", reason: "Changes the protocol used to send assistant requests" },
  { namespace: EXECUTION_NAMESPACE, key: "byok.providerId", reason: "Changes which provider receives assistant requests" },
  { namespace: EXECUTION_NAMESPACE, key: "byok.baseUrl", reason: "Changes the endpoint receiving assistant requests" },
  { namespace: EXECUTION_PROVIDER_KEYS_NAMESPACE, key: EXECUTION_PROVIDER_KEYS_KEY, reason: "Changes how saved provider keys are selected" },
] as const;
export const TOOL_APPROVAL_POLICY: Readonly<Record<string, ToolApprovalPolicy>> = nativeToolMetadata.approvals;

/** Data-generated ids are classified by the host factory's behavior, never their names or prose.
 * Memory refresh is a plain text edit; guidance and computed capability results save nothing.
 * These host-specific families use core's descriptor metadata, the same contract as native tools. */
export const EXTENSION_TOOL_APPROVAL_POLICY = {
  'installed-guidance': { class: 'read', confirmation: 'direct' },
  'plugin-capability-result': { class: 'read', confirmation: 'direct' },
  'plugin-executable': { class: 'publish', confirmation: 'direct' },
  'plugin-executable-delete': { class: 'delete', confirmation: 'policy' },
  'plugin-executable-payment': { class: 'publish', confirmation: 'policy' },
  'plugin-memory-read': { class: 'read', confirmation: 'direct' },
  'plugin-memory-write': { class: 'edit', confirmation: 'direct' },
  // Executable Agent Plugin tools act on an external account. The plugin's declared effect may only
  // add friction: a read runs directly, a write leaves this site and is classified per call, a
  // destructive change asks as a delete (danger styling). The host adds the affected-resource
  // disclosure to the card, and binds the affected accounts before executing an external write.
  'agent-plugin-read': { class: 'read', confirmation: 'direct' },
  'agent-plugin-write': { class: 'publish', confirmation: 'policy', rule: 'agent-plugin-write' },
  'agent-plugin-destructive': { class: 'delete', confirmation: 'policy' },
} as const satisfies Readonly<Record<string, ToolApprovalPolicy>>;

export function directPageAction({ capabilityId, input }: { capabilityId: string; input: unknown }, _optional = {}): boolean {
  if (!Object.hasOwn(TOOL_APPROVAL_POLICY, capabilityId)) throw new Error(`${capabilityId} has no approval classification`);
  if (capabilityId !== 'page.click' && capabilityId !== 'page.drag') {
    return TOOL_APPROVAL_POLICY[capabilityId]!.confirmation === 'direct';
  }
  if (!input || typeof input !== 'object') return false;
  const args = input as Record<string, unknown>;
  if (adminControlApproval({ handle: args.handle }) !== 'direct') return false;
  return capabilityId === 'page.click' || directDragDestination({ args });
}

/** A drop may execute the destination's handler. With a list index the browser resolves the actual
 * row later, so the policy cannot classify that target from the supplied handles. */
function directDragDestination({ args }: { args: Record<string, unknown> }): boolean {
  return args.listHandle === undefined && args.index === undefined
    && adminControlApproval({ handle: args.targetHandle }) === 'direct';
}
