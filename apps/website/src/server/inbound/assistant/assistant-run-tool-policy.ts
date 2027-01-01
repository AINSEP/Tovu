import { planRun, resolveNativeToolPolicy } from '@jini-ai/agent-runtime/native-tool-policy';
import { type RunConsentKey, type RunPlan } from '@jini-ai/core/contracts/agents';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { requiresPersonalMcp } from '@tovu/contracts/assistant-run-personal-mcp';
import { PERSONAL_MCP_CAPABILITY, type AssistantCliPermissions } from '@tovu/contracts/assistant-subagents-policy';
import { resolveAssistantCliPermissions, resolveFullCliAccess, fullCliEnvLock, isHostedAssistantRuntime, assistantCliPermissions } from '@tovu/contracts/assistant-native-fallbacks';
import { resolveHostSignals } from '#src/features/agent-plugins/host-signals';
import { readAssistantCliPermissions } from '#src/assistant/subagent-settings';
import type { AssistantOwnerGrantDeps as Deps } from '#src/server/runtime/composition/modules/system-assistant';

export interface AssistantRunToolPolicyInput {
  deps: Pick<Deps, "settingsRepo" | "getEffective" | "settingsUiTabsReady" | "workspaceId" | "ownerPrincipalId">; principalId: string; agentId: string; env: NodeJS.ProcessEnv;
  getDef: (required: { id: string }) => RuntimeAgentDef | null;
}

/** Read selected-agent permissions after the structural host gate. */
export async function readAssistantRunToolPolicy(required: AssistantRunToolPolicyInput, _optional = {}) {
  const { deps, env, principalId, agentId } = required;
  const isOwner = principalId === await deps.ownerPrincipalId;
  const hostSignals = resolveHostSignals({ env });
  const unlocked = resolveFullCliAccess({ isOwner, env }, { hostSignals });
  let settingsSource: "site" | "default" = "default";
  const settings = unlocked ? await readAssistantCliPermissions({ ...deps, principalId, settingsReady: deps.settingsUiTabsReady }, { onSource: ({ source }, _optional = {}) => { settingsSource = source; } }) : assistantCliPermissions({ enabled: false });
  const def = required.getDef({ id: agentId });
  const effective = resolveRunPermissions({ isOwner, env, settings, def, agentId });
  const policy = resolveNativeToolPolicy({ def: def ?? {}, policy: { nativeToolAccess: effective.enabled, nativeCapabilities: effective.capabilities } });
  const lock = runHostLock({ isOwner, env });
  return { isOwner, def, settings, effective, policy, nativeCapabilities: effective.capabilities, lock, settingsSource: settingsSource as "site" | "default" };
}

/** Owner 2026-10-29: everybody gets Gemini. A full-access-only CLI has no smaller mode to switch on,
 * and the switches are the owner's alone, so another admin's run of such a CLI gets every capability.
 * Hosted and env locks still apply, and every other CLI stays behind the owner gate. */
export function resolveRunPermissions(required: {
  isOwner: boolean; env: NodeJS.ProcessEnv; settings: AssistantCliPermissions; agentId: string;
  def: RuntimeAgentDef | null;
}, _optional = {}): AssistantCliPermissions {
  const { isOwner, env, settings, agentId, def } = required;
  // Only authenticated admin chat reaches the non-owner full-access-only exception.
  const effective = !isOwner && def?.fullCliAccessOnly && runHostLock({ isOwner: true, env }) === undefined
    ? assistantCliPermissions({ enabled: true })
    : resolveAssistantCliPermissions({ isOwner, env, settings, agentId }, { hostSignals: resolveHostSignals({ env }) });
  if (!effective.enabled || !def || !requiresPersonalMcp({ def })) return effective;
  return { ...effective, capabilities: { ...effective.capabilities, userMcp: true } };
}

/** Lock reason comes from the same local host inputs used by the launch projection. */
function runHostLock({ isOwner, env }: { isOwner: boolean; env: NodeJS.ProcessEnv }): string | undefined {
  if (!isOwner) return 'not_owner';
  if (isHostedAssistantRuntime({ env }, { hostSignals: resolveHostSignals({ env }) })) return 'hosted';
  return fullCliEnvLock({ env });
}

/** Owner 2026-12-10: a local owner's chat may read, write and act anywhere on the machine (Jini still
 * blocks credential stores and the agent's own settings). Hosted and non-owner runs keep the site-only
 * box. Reads the launch snapshot's own lock and effective grant, so host switches and Full CLI OFF
 * cannot leave the filesystem projection broader than the tool switches.
 * Owner 2026-12-15: Jini can only guard credentials for the Claude CLI and refuses local-full for every
 * other agent, which broke all OpenCode/Codex owner chats. Those agents get Jini's default level, which
 * for them runs without a folder limit (the owner chose "full access, unprotected"). */
export function runFilesystemAccess(required: { snapshot: Pick<Awaited<ReturnType<typeof readAssistantRunToolPolicy>>, 'isOwner' | 'lock' | 'effective' | 'def'> }, _optional = {}): 'local-full' | 'restricted' {
  return ownerHasFullMachine({ snapshot: required.snapshot }, {}) && required.snapshot.def?.id === 'claude' ? 'local-full' : 'restricted';
}

/** The agent-independent half: a local owner with Full CLI on. Tovu's own file tools use this alone,
 * because the Claude-only limit above is about what Jini can guard in a native CLI, not about them. */
function ownerHasFullMachine(required: { snapshot: Pick<Awaited<ReturnType<typeof readAssistantRunToolPolicy>>, 'isOwner' | 'lock' | 'effective'> }, _optional = {}): boolean {
  const { snapshot } = required;
  return snapshot.isOwner && snapshot.lock === undefined && snapshot.effective.enabled;
}

/** The level for Tovu's own file tools (any agent), resolved at a daemon tool call from the run owner's
 * snapshot rather than a second flag. O(one policy read). */
export async function resolveRunFilesystemAccess(required: AssistantRunToolPolicyInput, _optional = {}): Promise<'local-full' | 'restricted'> {
  return ownerHasFullMachine({ snapshot: await readAssistantRunToolPolicy(required, {}) }, {}) ? 'local-full' : 'restricted';
}

/** The runtime plan, with a setup refusal where the host cannot grant access to the CLI's own servers. */
export type AssistantRunPlan = RunPlan | { verdict: 'SETUP'; reason: 'personal_mcp'; keys: readonly RunConsentKey[] };

/** Keep the existing Full CLI approval. A fresh plan after that approval derives MCP access
 * from the newly enabled grant, so the card only lists switches the owner can change. */
export function assistantRunPlan(required: {
  snapshot: Awaited<ReturnType<typeof readAssistantRunToolPolicy>>; installed: boolean; auth?: 'ok' | 'missing' | 'unknown';
}, _optional = {}): AssistantRunPlan {
  const { snapshot } = required;
  if (!snapshot.def) return { verdict: 'SETUP', reason: 'not_installed' };
  const plan = planRun({ def: snapshot.def, policy: snapshot.policy, host: { installed: required.installed,
    ...(required.auth ? { auth: required.auth } : {}), ...(snapshot.lock ? { locked: snapshot.lock } : {}) } });
  const keys = plan.verdict === 'RUN' ? [] : plan.keys ?? [];
  if (!keys.includes(PERSONAL_MCP_CAPABILITY)) return plan;
  const otherKeys = keys.filter(key => key !== PERSONAL_MCP_CAPABILITY);
  if (plan.verdict === 'ASK' && otherKeys.includes('enabled')) return { ...plan, keys: otherKeys };
  return { verdict: 'SETUP', reason: 'personal_mcp', keys: otherKeys };
}

function describeToolLock(lock: string | undefined): string {
  if (lock === 'not_owner') return 'only the owner can turn them on';
  if (lock === 'hosted') return "they're off on hosted sites";
  return `${lock ?? 'the host policy'} turns them off here`;
}

/** Setup copy names the action/host reason while keeping application boot available. */
export function assistantToolSetupMessage(required: { name: string; reason: string; lock?: string; keys?: readonly RunConsentKey[] }, _optional = {}): string {
  if (required.reason === 'not_installed') return `${required.name} isn't installed. Install it or pick another agent.`;
  if (required.reason === 'not_signed_in') return `${required.name} isn't signed in. Open a terminal on the computer running the assistant and sign in with the CLI. Then send your message again.`;
  const reason = describeToolLock(required.lock);
  const access = `${required.name} needs ${(required.keys ?? []).join(', ')} on, and ${reason}.`;
  if (required.reason !== 'personal_mcp') return access;
  const blocked = `${required.name} can't run here because it always loads its own MCP servers.`;
  return `${blocked} ${required.keys?.length ? access + ' ' : ''}Choose another installed agent.`;
}
