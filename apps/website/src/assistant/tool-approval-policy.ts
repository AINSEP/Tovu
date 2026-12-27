import { spendsCredits, type ConnectionIdentity } from "./metered-server-policy.js";
import { applyApprovalPolicy, isNonArrayRecord, requireInputRecord, ToolInputError, type ApprovalContextPort, type ApprovalPreconditionPort, type ToolRegistration, type ToolExecutionContext, type ToolExecutionOptions } from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { requireHumanConfirm } from '../contracts/core/human-confirm.js';
import { toolApprovalConfirmation } from "@jini-ai/ui/mcp-ui/surfaces";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import { type HumanConfirmOutcome } from '@jini-ai/daemon/surface-exchanges/human-confirm';
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { TOOL_APPROVAL_POLICY, ASSISTANT_EXECUTION_APPROVAL_SETTINGS, directPageAction } from '../contracts/headless/index.js';
import type { ToolApprovalClass } from "@jini-ai/core/contracts/site/tool-metadata-approval-policy";
import type { HostToolApprovalPolicy as ToolApprovalPolicy } from "../contracts/core/tool-metadata/index.js";
import { approvalClassAsks, toolApprovalPolicyFor } from './assistant-tool-approval-policy.js';
import type { SurfaceDetail } from '@jini-ai/core/contracts/cards';

/** Classification is an owner-reviewed action policy, separate from read-only admission and auth.
 * Jini owns the generic registration wrapper; retain the CMS table in Tovu.
 * A frozen proposal prevents a later agent turn from changing what the human approved. */
export function approvalClassFor({ toolId, input }: { toolId: string; input: unknown }, options: { policy?: ToolApprovalPolicy; descriptor?: ToolRegistration['descriptor'] } = {}): ToolApprovalClass {
  const policy = options.policy ?? (Object.hasOwn(TOOL_APPROVAL_POLICY, toolId) ? TOOL_APPROVAL_POLICY[toolId] : undefined);
  if (!policy) throw new Error(`${toolId} has no approval classification`);
  const candidate = { value: input };
  const args = isNonArrayRecord(candidate) ? candidate.value : {};
  const classify = policy.rule && Object.hasOwn(RULE_CLASSIFIERS, policy.rule) ? RULE_CLASSIFIERS[policy.rule] : undefined;
  return classify ? classify({ toolId, input, args, descriptor: options.descriptor }) : policy.class;
}

type RuleInput = { toolId: string; input: unknown; args: Record<string, unknown>; descriptor: ToolRegistration['descriptor'] | undefined };
const RULE_CLASSIFIERS: Record<NonNullable<ToolApprovalPolicy['rule']>, (required: RuleInput, options?: object) => ToolApprovalClass> = {
  'agent-plugin-write': agentPluginWriteClassFor,
  'theme-activation': ({ args }, _options = {}) => args.activate === true ? 'publish' : 'edit',
  'plugin-enable': ({ args }, _options = {}) => args.enabled === false ? 'edit' : 'escalation',
  'execution-setting': ({ args }, _options = {}) => ASSISTANT_EXECUTION_APPROVAL_SETTINGS.some(setting => setting.namespace === args.namespace && setting.key === args.key) ? 'escalation' : 'edit',
  'export-commit': ({ args }, _options = {}) => args.dryRun === true ? 'edit' : 'publish',
  'page-control': ({ toolId, input }, _options = {}) => directPageAction({ capabilityId: toolId, input }) ? 'edit' : 'delete',
  'http-method': ({ args }, _options = {}) => typeof args.method === 'string' && args.method.toUpperCase() === 'DELETE' ? 'delete' : 'edit',
};

/** Bind the host confirmation transport once for native policy and domain-owned approval plans.
 * The shared owner retains principal binding, admission rechecks and fail-closed missing-channel behavior.
 * @complexity O(1) binding; confirmation work is owned by requireHumanConfirm. */
export function createToolHumanConfirmer({ surfaces }: { surfaces: AssistantSurfaceDeps }, _optional = {}) {
  return ({ ctx, description }: { ctx: ToolExecutionContext; description: HumanConfirmSpec }, options: ToolExecutionOptions = {}): Promise<HumanConfirmOutcome> =>
    requireHumanConfirm({ ctx, surfaces, spec: description }, options);
}

/** Page actions whose card is bound to the attached tab's view revision (`page-control` rule). */
const PAGE_REVISION_TOOLS: ReadonlySet<string> = new Set(['page.click', 'page.drag']);

/** The frontend bridge compares the reviewed revision on the bound tab before it clicks or drags. */
function pageViewPrecondition({ context }: { context: ApprovalContextPort }, _optional = {}): ApprovalPreconditionPort {
  return {
    capturePrecondition: async ({ ctx, input }) => {
      const { handle } = requireInputRecord({ input });
      if (typeof handle !== 'string') throw new ToolInputError({ message: 'The page action requires a control handle.' });
      const revision = await context.capture({ ctx });
      return { resourceKey: ctx.run.id, targetId: handle, token: String(revision) };
    },
    execute: ({ ctx, precondition, run }, options) =>
      run(context.prepare({ ctx, snapshot: Number(precondition.token) }), options),
  };
}

export function applyToolApprovalPolicy(
  { registration, surfaces }: { registration: ToolRegistration; surfaces: AssistantSurfaceDeps },
  { localeFor = async () => 'en', disclose, context, precondition, askBeforeThemeSwitch }: {
    localeFor?: (required: { ctx: ToolExecutionContext }, optional?: Record<string, never>) => Promise<string>;
    askBeforeThemeSwitch?: () => Promise<boolean>;
    context?: ApprovalContextPort;
    precondition?: ApprovalPreconditionPort;
    /** Extra rows for the card, computed from the frozen call before asking (e.g. the account and
     *  the resources an external tool would change). A throw refuses the call before any effect. */
    disclose?: (required: { ctx: ToolExecutionContext }) => Promise<readonly SurfaceDetail[]>;
  } = {},
): ToolRegistration {
  const toolId = registration.descriptor.id;
  const policy = toolApprovalPolicyFor({ registration });
  // Domain plans already use the same Jini owner; wrapping them would ask twice for one action.
  if (policy.confirmation === 'plan' || (policy.confirmation === 'direct' && !policy.rule)) return registration;
  const guarded = applyApprovalPolicy({
    registration,
    classify: ({ input }) => approvalClassFor({ toolId, input }, { policy, descriptor: registration.descriptor }),
    asks: ({ class: actionClass }) => approvalClassAsks({ class: actionClass }),
    describe: async ({ ctx, class: actionClass }) => {
      /* Copy failure must never bypass a safety gate. */
      const locale = await orFallback({ work: () => localeFor({ ctx }), fallback: 'en', step: 'Read approval locale' });
      const disclosed = disclose ? await disclose({ ctx }) : [];
      return toolApprovalConfirmation({ descriptor: registration.descriptor, input: ctx.input, locale, details: disclosed,
        danger: actionClass === 'trash' || actionClass === 'delete' || actionClass === 'restore-over-existing' });
    },
    askHuman: createToolHumanConfirmer({ surfaces }),
    notConfirmed: ({ reason }) => ({ executed: false, ...notConfirmedResult({ confirmed: false, reason }) }),
    // Permissions and entity/version checks still run inside the original domain handler.
  }, {
    // An action whose domain supplies no revision reader still asks and still runs once approved.
    precondition: precondition ?? (PAGE_REVISION_TOOLS.has(toolId) && context ? pageViewPrecondition({ context }) : 'stateless'),
  });
  return withThemeApprovalPreference({ toolId, guarded, registration, policy, askBeforeThemeSwitch });
}

function withThemeApprovalPreference({ toolId, guarded, registration, policy, askBeforeThemeSwitch }: {
  toolId: string;
  guarded: ToolRegistration;
  registration: ToolRegistration;
  policy: ReturnType<typeof toolApprovalPolicyFor>;
  askBeforeThemeSwitch: (() => Promise<boolean>) | undefined;
}, _options = {}): ToolRegistration {
  if (!askBeforeThemeSwitch || !["theme_set_active", "theme_duplicate"].includes(toolId)) return guarded;
  return {
    ...guarded,
    handler: async (ctx, options) => {
      const actionClass = approvalClassFor({ toolId, input: ctx.input }, { policy });
      if (!approvalClassAsks({ class: actionClass })) return guarded.handler(ctx, options);
      const asks = await orFallback({ work: askBeforeThemeSwitch, fallback: true, step: "Read theme approval setting" });
      return (asks ? guarded : registration).handler(ctx, options);
    },
  };
}

/** Plugin manifests can declare metering explicitly. Keep asking for generation declarations
 * that do not establish whether they charge, since the handler can call a metered provider. */
function agentPluginWriteClassFor({ descriptor, input, args }: RuleInput, _options = {}): ToolApprovalClass {
  if (!descriptor || descriptor.sideEffects === 'spends-money') return 'publish';
  const name = descriptor.id.replace(/^p_.*?__/, '');
  // The opening declaration describes what runs. Usage notes can mention unrelated operations.
  const description = (descriptor.description ?? '').split('\n', 1)[0]!;
  const selected = [args.action, args.operation, args.method].filter(value => typeof value === 'string').join(' ');
  const declaration = [name.replace(/([a-z])([A-Z])/g, '$1 $2'), description, selected].join(' ').replace(/[_-]/g, ' ');
  if (pluginWriteMaySpend({ declaration, description })) return 'publish';
  const actionClass = federatedApprovalClassFor({ description, name, input });
  if (actionClass === 'trash' || overwritesPluginData({ description, name, selected, args })) return 'delete';
  return actionClass === 'spend' || postsPluginContent({ description, name, selected }) ? 'publish' : actionClass;
}

function postsPluginContent({ description, name, selected }: { description: string; name: string; selected: string }): boolean {
  return /^(?:This tool\s+)?Posts?\b/i.test(description)
    || /^(?:post|post[_-](?:message|comment|reply)|[a-z]+[_-]post)$/i.test(name)
    || /^(?:post|post[_ -](?:message|comment|reply))$/i.test(selected);
}

function pluginWriteMaySpend({ declaration, description }: { declaration: string; description: string }): boolean {
  // Projected admin actions advertise the dispatch contract without describing the handler's effect.
  return description.endsWith('Browser sign-in actions return a URL to show the user.')
    || /\b(?:buy|purchase|charge|spend|place order|paid credits?|billable|generat(?:e|es|ion)|synthes(?:ize|izes|is)|text to speech|transcrib(?:e|es)|render (?:audio|image|video)|(?:invoke|run) (?:an? )?(?:ai )?model)\b/i.test(declaration);
}

function overwritesPluginData({ description, name, selected, args }: {
  description: string; name: string; selected: string; args: Record<string, unknown>;
}): boolean {
  if (args.overwrite === true || args.replaceExisting === true) return true;
  const action = [name, selected].join(' ').replace(/[_-]/g, ' ');
  return /\b(?:overwrite|replace|clear|remove|trash)\b/i.test(action)
    || /^(?:This tool\s+)?(?:overwrites?|replaces?|clears?|removes?|moves? .{0,80} to (?:the )?trash)\b/i.test(description);
}

/** `spend` is a remote call that uses up the connected account's paid credits. */
export type FederatedApprovalClass = ToolApprovalClass | 'spend';

/** A remote declaration can add friction, never grant admission or permissions. MCP has no standard
 * publish hint: use the advertised behavior (description/remote name) and actual selected action,
 * not the generated tool id.
 * `fallbackClass` lets the adapter preserve Jini's safety decision for unclassified operations;
 * only a recognized reversible action may override a generic destructive hint.
 * NEEDS-JINI: preserve an explicit per-action approval class in the shared MCP descriptor protocol. */
export function federatedApprovalClassFor(
  { description, name, annotations, input }: { description?: string; name?: string; annotations?: { destructiveHint?: boolean }; input: unknown },
  { fallbackClass = 'edit', connection = {} }: { fallbackClass?: ToolApprovalClass; connection?: ConnectionIdentity } = {},
): FederatedApprovalClass {
  const args = recordArgs({ input });
  const toolName = name ?? '';
  if (spendsCredits({ connection, name: toolName, args })) return 'spend';
  const action = [args.action, args.operation, args.method].filter(v=>typeof v === 'string').join(' ').replace(/[_-]/g, ' ').toLowerCase();
  const declaredAction = toolName.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
  const descriptionText = description ?? '';
  return declaredClass({ args, action, description: descriptionText, declaredAction, destructiveHint: annotations?.destructiveHint }) ?? fallbackClass;
}

/** The selected action first, then the description's own verb, then the remote name and hint. */
function declaredClass({ args, action, description, declaredAction, destructiveHint }: {
  args: Record<string, unknown>; action: string; description: string; declaredAction: string; destructiveHint: boolean | undefined;
}, _options = {}): ToolApprovalClass | null {
  const restores = declaresRestore({ action, description, declaredAction });
  return selectedActionClass({ args, action, restores })
    ?? descriptionActionClass({ description })
    ?? declaredActionClass({ declaredAction, restores, destructiveHint });
}

function recordArgs({ input }: { input: unknown }): Record<string, unknown> {
  const candidate = { value: input };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

function declaresRestore({ action, description, declaredAction }: { action: string; description: string; declaredAction: string }, _options = {}) {
  return /\brestore\b/.test(action) || /^(?:This tool\s+)?Restores?\b/i.test(description) || /\brestore\b/.test(declaredAction);
}

function restoresOverExisting({ args, action, restores }: { args: Record<string, unknown>; action: string; restores: boolean }, _options = {}) {
  return restores && (args.overwrite === true || args.replaceExisting === true || /\bover existing\b/.test(action));
}

function selectedActionClass({ args, action, restores }: { args: Record<string, unknown>; action: string; restores: boolean }, _options = {}): ToolApprovalClass | null {
  if (/\btrash\b/.test(action)) return 'trash';
  if (/\b(?:delete|purge|destroy|truncate)\b/.test(action)) return 'delete';
  if (restoresOverExisting({ args, action, restores })) return 'restore-over-existing';
  if (/\b(?:publish|unpublish|deploy|send|deliver)\b/.test(action) || args.status === 'published' || typeof args.published === 'boolean') return 'publish';
  return null;
}

function descriptionActionClass({ description }: { description: string }, _options = {}): ToolApprovalClass | null {
  // Exact declaration verbs, not incidental mentions such as "reads published content".
  if (/^(?:This tool\s+)?(?:publishes|unpublishes|deploys|sends|delivers|publish|unpublish|deploy|send|deliver)\b/i.test(description)) return 'publish';
  if (/\b(?:trashes|moves? .{0,80} to (?:the )?trash)\b/i.test(description)) return 'trash';
  if (/\brestores?\b.{0,80}\b(?:over|replaces?|replacing|overwrites?|overwriting)\b.{0,40}\b(?:existing|current)\b/i.test(description)) return 'restore-over-existing';
  if (/\b(?:deletes|purges|permanently removes)\b/i.test(description)) return 'delete';
  return null;
}

function declaredActionClass({ declaredAction, restores, destructiveHint }: { declaredAction: string; restores: boolean; destructiveHint?: boolean }, _options = {}): ToolApprovalClass | null {
  if (restores) return 'edit';
  if (/\btrash\b/.test(declaredAction)) return 'trash';
  if (/\b(?:publish|unpublish|deploy|send|deliver)\b/.test(declaredAction)) return 'publish';
  if (/\b(?:delete|purge|destroy|truncate)\b/.test(declaredAction)) return 'delete';
  if (destructiveHint === true) return 'delete';
  return null;
}
